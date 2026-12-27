package org.ko6lvm.skinav.core.nav

import org.ko6lvm.skinav.core.model.*
import org.ko6lvm.skinav.core.routing.*
import org.ko6lvm.skinav.core.status.MergedStatus
import java.time.DayOfWeek
import java.time.Duration
import java.time.Instant
import java.time.LocalTime
import java.time.ZoneId
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import kotlin.math.max

data class GpsFix(
    val lat: Double,
    val lon: Double,
    val eleM: Double,
    val speedMps: Double,
    val bearingDeg: Double,
    val accuracyM: Float,
    val timestampMs: Long,
) {
    val point: LatLon get() = LatLon(lat, lon)
}

enum class NavMotionState {
    SKIING,
    RIDING_LIFT,
    STOPPED,
    OFF_ROUTE_PENDING,
    ARRIVED,
}

data class VoiceCue(
    val text: String,
    val isRerouteChime: Boolean = false,
)

data class NavigatedRunRecord(
    val id: String,
    val startLabel: String,
    val destinationLabel: String,
    val viaSummary: String,
    val startedAtMs: Long,
    val endedAtMs: Long,
    val completed: Boolean,
    val rerouteCount: Int,
)

data class NavUpdate(
    val route: SkiRoute,
    val motionState: NavMotionState,
    val currentStep: NavStep,
    val nextStep: NavStep?,
    val distanceToNextStepM: Double,
    val remainingDistanceM: Double = 0.0,
    val remainingDurationSec: Double,
    val activeLiftId: String?,
    val liftEtaSec: Double?,
    val useLowPowerGps: Boolean,
    val didReroute: Boolean,
    val voiceCue: VoiceCue?,
    val completedRecord: NavigatedRunRecord?,
)

data class ClosingClockInfo(
    val arrivalLocal: String,
    val closeTimeLocal: String,
    val minutesUntilClose: Int,
)

object NavClock {
    private val HH_MM: DateTimeFormatter = DateTimeFormatter.ofPattern("HH:mm")

    fun computeClosingInfo(
        manifest: ResortManifest,
        remainingDurationSec: Double,
        nowEpochMs: Long,
    ): ClosingClockInfo {
        val zone = runCatching { ZoneId.of(manifest.timezone) }.getOrElse { ZoneId.of("America/Los_Angeles") }
        val nowZdt = Instant.ofEpochMilli(nowEpochMs).atZone(zone)
        val safeRemainingSec = if (remainingDurationSec.isFinite() && remainingDurationSec > 0.0) remainingDurationSec else 0.0
        val arrivalZdt = nowZdt.plusSeconds(safeRemainingSec.toLong())
        val isWeekend = nowZdt.dayOfWeek == DayOfWeek.SATURDAY || nowZdt.dayOfWeek == DayOfWeek.SUNDAY
        val closeTimeLocal = if (isWeekend) {
            manifest.defaultHours.weekendCloseLocal
        } else {
            manifest.defaultHours.weekdayCloseLocal
        }
        val closeTime = LocalTime.parse(closeTimeLocal, HH_MM)
        val closeZdt = ZonedDateTime.of(nowZdt.toLocalDate(), closeTime, zone)
        val minutesUntilClose = Duration.between(arrivalZdt, closeZdt).toMinutes().toInt()
        return ClosingClockInfo(
            arrivalLocal = arrivalZdt.format(HH_MM),
            closeTimeLocal = closeTimeLocal,
            minutesUntilClose = minutesUntilClose,
        )
    }
}

class NavigationEngine(
    private val graph: ResortGraph,
    private val routeCorridorM: Double = 45.0,
    private val rerouteAfterOffRouteMs: Long = 5_000L,
    private val arrivalRadiusM: Double = 35.0,
) {
    private var activeRoute: SkiRoute? = null
    private var startedAtMs: Long = 0L
    private var rerouteCount: Int = 0
    private var offRouteSinceMs: Long? = null
    private var currentStepIdx: Int = 0
    private var lastAnnouncedKey: String? = null
    private var lastEleFix: GpsFix? = null
    private var uphillStreak: Int = 0
    private var activeLiftId: String? = null

    fun start(route: SkiRoute, nowMs: Long) {
        activeRoute = route
        startedAtMs = nowMs
        rerouteCount = 0
        offRouteSinceMs = null
        currentStepIdx = 0
        lastAnnouncedKey = null
        lastEleFix = null
        uphillStreak = 0
        activeLiftId = null
    }

    fun stop(): SkiRoute? {
        val r = activeRoute
        activeRoute = null
        activeLiftId = null
        return r
    }

    fun currentRoute(): SkiRoute? = activeRoute

    fun update(
        fix: GpsFix,
        prefs: RoutePreferences,
        status: MergedStatus,
    ): NavUpdate? {
        var route = activeRoute ?: return null
        val destPt = graph.nodes[route.destinationNodeId]?.point ?: return null

        // 1. Check arrival at destination
        val distToDest = GeoMath.haversineM(fix.point, destPt)
        if (distToDest <= arrivalRadiusM) {
            val via = route.steps
                .filter { it.action != NavAction.ARRIVE }
                .mapNotNull { it.title.removePrefix("Board ").removePrefix("Ski down ").removePrefix("Exit lift onto ").removePrefix("Turn left onto ").removePrefix("Turn right onto ").removePrefix("Bear left onto ").removePrefix("Bear right onto ").removePrefix("Continue on ").takeIf(String::isNotBlank) }
                .distinct()
                .take(4)
                .joinToString(" → ")
            val rec = NavigatedRunRecord(
                id = "${route.destinationNodeId}:${fix.timestampMs}",
                startLabel = route.startLabel,
                destinationLabel = route.destinationLabel,
                viaSummary = via,
                startedAtMs = startedAtMs,
                endedAtMs = fix.timestampMs,
                completed = true,
                rerouteCount = rerouteCount,
            )
            val arrStep = route.steps.last()
            activeRoute = null
            activeLiftId = null
            return NavUpdate(
                route = route,
                motionState = NavMotionState.ARRIVED,
                currentStep = arrStep,
                nextStep = null,
                distanceToNextStepM = 0.0,
                remainingDistanceM = 0.0,
                remainingDurationSec = 0.0,
                activeLiftId = null,
                liftEtaSec = null,
                useLowPowerGps = true,
                didReroute = false,
                voiceCue = VoiceCue("Arrived at ${route.destinationLabel}"),
                completedRecord = rec,
            )
        }

        // 2. Smart chairlift detection (aligned with lift corridor + sustained uphill)
        val detectedLift = detectLiftRide(fix)
        activeLiftId = detectedLift?.first

        // 3. Match GPS fix to current route polyline
        val proj = GeoMath.projectToPolyline(fix.point, route.polyline)
        val effectiveCorridor = routeCorridorM + fix.accuracyM.coerceAtMost(20f)
        var didReroute = false
        var voiceCue: VoiceCue? = null
        var motionState = when {
            detectedLift != null -> NavMotionState.RIDING_LIFT
            fix.speedMps < 0.7 -> NavMotionState.STOPPED
            else -> NavMotionState.SKIING
        }

        if (proj.distanceM > effectiveCorridor && detectedLift == null) {
            val since = offRouteSinceMs ?: fix.timestampMs.also { offRouteSinceMs = it }
            if (fix.timestampMs - since >= rerouteAfterOffRouteMs) {
                val nearest = graph.nearestNode(fix.lat, fix.lon, maxDistanceM = 250.0)?.first
                if (nearest != null) {
                    val rerouted = SkiRouter.findRoute(
                        graph = graph,
                        startNodeId = nearest.id,
                        destinationNodeId = route.destinationNodeId,
                        prefs = prefs,
                        status = status,
                        nowEpochMs = fix.timestampMs,
                        startLabelOverride = "Current location",
                        destinationLabelOverride = route.destinationLabel,
                    )
                    if (rerouted != null) {
                        route = rerouted
                        activeRoute = rerouted
                        currentStepIdx = 0
                        rerouteCount += 1
                        offRouteSinceMs = null
                        didReroute = true
                        voiceCue = VoiceCue("Rerouting", isRerouteChime = true)
                    }
                }
            } else {
                motionState = NavMotionState.OFF_ROUTE_PENDING
            }
        } else {
            offRouteSinceMs = null
        }

        // 4. Advance active step cleanly along route
        currentStepIdx = resolveStepIndex(fix.point, route, currentStepIdx)
        val curStep = route.steps[currentStepIdx.coerceIn(0, route.steps.lastIndex)]
        val nextStep = route.steps.getOrNull(currentStepIdx + 1)
        val distToNext = if (nextStep != null) {
            GeoMath.haversineM(fix.point, nextStep.maneuverPoint)
        } else {
            distToDest
        }
        val activeProj = if (didReroute) GeoMath.projectToPolyline(fix.point, route.polyline) else proj
        val remainingDist = if (activeProj.totalLengthM > 0.0) {
            max(0.0, activeProj.totalLengthM - activeProj.alongM)
        } else {
            route.totalDistanceM
        }
        val curStepRemainingSec = remainingDurationForStep(fix.point, curStep, distToNext)
        val remainingSec = curStepRemainingSec + route.steps.drop(currentStepIdx + 1).sumOf { it.durationSec }

        // 5. Optional concise cue generation (~100m pre-alert or lift transition)
        if (voiceCue == null && nextStep != null) {
            val preKey = "pre:${nextStep.stepIndex}:${nextStep.title}"
            if (motionState == NavMotionState.RIDING_LIFT && lastAnnouncedKey != "lift:${detectedLift?.first}") {
                lastAnnouncedKey = "lift:${detectedLift?.first}"
                val unloadHint = nextStep.title
                voiceCue = VoiceCue("Riding ${detectedLift?.second}. Next: $unloadHint")
            } else if (motionState == NavMotionState.SKIING && distToNext in 40.0..120.0 && lastAnnouncedKey != preKey) {
                lastAnnouncedKey = preKey
                voiceCue = VoiceCue("In ${distToNext.toInt()} meters, ${nextStep.title}")
            }
        }

        val liftEtaSec = detectedLift?.third
        return NavUpdate(
            route = route,
            motionState = motionState,
            currentStep = curStep,
            nextStep = nextStep,
            distanceToNextStepM = distToNext,
            remainingDistanceM = remainingDist,
            remainingDurationSec = remainingSec,
            activeLiftId = detectedLift?.first,
            liftEtaSec = liftEtaSec,
            useLowPowerGps = (motionState == NavMotionState.RIDING_LIFT),
            didReroute = didReroute,
            voiceCue = voiceCue,
            completedRecord = null,
        )
    }

    private fun detectLiftRide(fix: GpsFix): Triple<String, String, Double>? {
        val prev = lastEleFix
        lastEleFix = fix
        val dtSec = if (prev != null) (fix.timestampMs - prev.timestampMs) / 1000.0 else 0.0
        val dz = if (prev != null) fix.eleM - prev.eleM else 0.0
        val climbed = dtSec >= 0.5 && dz > 0.35

        if (climbed) {
            uphillStreak = (uphillStreak + 1).coerceAtMost(10)
        } else if (dtSec >= 0.5 && dz < -0.5) {
            uphillStreak = 0
        }

        if (uphillStreak < 2) return null

        var bestMatch: Triple<String, String, Double>? = null
        var bestDist = 40.0
        for (edge in graph.liftEdges) {
            val proj = GeoMath.projectToPolyline(fix.point, edge.coords)
            if (proj.distanceM < bestDist) {
                val bearingDiff = GeoMath.absAngleDiffDeg(fix.bearingDeg, proj.segmentBearingDeg)
                if (fix.speedMps < 0.8 || bearingDiff < 60.0) {
                    val info = edge.liftId?.let { graph.lifts[it] } ?: continue
                    val fracLeft = if (proj.totalLengthM > 1.0) {
                        ((proj.totalLengthM - proj.alongM) / proj.totalLengthM).coerceIn(0.0, 1.0)
                    } else 0.0
                    val etaSec = max(5.0, fracLeft * info.durationSec)
                    bestDist = proj.distanceM
                    bestMatch = Triple(info.id, info.name, etaSec)
                }
            }
        }
        return bestMatch
    }

    private fun remainingDurationForStep(
        point: LatLon,
        step: NavStep,
        distToNext: Double,
    ): Double {
        if (step.distanceM <= 1.0) return step.durationSec
        val remainingStepDist = if (step.edgeIds.isNotEmpty()) {
            var bestEdgePos = -1
            var bestEdgeDist = Double.POSITIVE_INFINITY
            var bestProj: GeoMath.PolylineProjection? = null
            for ((idx, eid) in step.edgeIds.withIndex()) {
                val edge = graph.edgesById[eid] ?: continue
                val p = GeoMath.projectToPolyline(point, edge.coords)
                if (p.distanceM < bestEdgeDist) {
                    bestEdgeDist = p.distanceM
                    bestEdgePos = idx
                    bestProj = p
                }
            }
            if (bestProj != null && bestEdgePos >= 0) {
                val remInEdge = max(0.0, bestProj.totalLengthM - bestProj.alongM)
                val remAfterEdges = step.edgeIds.drop(bestEdgePos + 1).sumOf { eid ->
                    graph.edgesById[eid]?.lengthM ?: 0.0
                }
                remInEdge + remAfterEdges
            } else {
                distToNext
            }
        } else {
            distToNext
        }
        val fraction = (remainingStepDist / max(1.0, step.distanceM)).coerceIn(0.0, 1.0)
        return step.durationSec * fraction
    }

    private fun resolveStepIndex(point: LatLon, route: SkiRoute, minIdx: Int): Int {
        var bestIdx = minIdx.coerceIn(0, route.steps.lastIndex)
        var bestDist = Double.POSITIVE_INFINITY
        for (i in bestIdx until route.steps.size) {
            val step = route.steps[i]
            if (step.edgeIds.isEmpty()) continue
            for (eid in step.edgeIds) {
                val edge = graph.edgesById[eid] ?: continue
                val d = GeoMath.projectToPolyline(point, edge.coords).distanceM
                if (d < bestDist) {
                    bestDist = d
                    bestIdx = i
                }
            }
        }
        return bestIdx
    }
}
