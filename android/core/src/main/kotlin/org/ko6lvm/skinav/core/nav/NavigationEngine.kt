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
import kotlin.math.min
import kotlin.math.roundToInt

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
    val alongRouteM: Double = 0.0,
    val viaPassed: Boolean = true,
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
    private var lastMatchedEdgePos: Int = 0
    private var viaPassed: Boolean = true
    private var routeEdgeStarts: List<Double> = emptyList()
    private var edgePosToStepIdx: IntArray = IntArray(0)
    private var viaGateEdgePos: Int = -1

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
        lastMatchedEdgePos = 0
        viaPassed = (route.viaStop == null)
        indexRouteEdges(route)
    }

    private fun indexRouteEdges(route: SkiRoute) {
        val starts = ArrayList<Double>(route.edgeIds.size)
        val edgeToStep = HashMap<String, Int>()
        for (s in route.steps) {
            for (eid in s.edgeIds) {
                edgeToStep.putIfAbsent(eid, s.stepIndex)
            }
        }
        val posSteps = IntArray(route.edgeIds.size)
        var cum = 0.0
        var curStep = 0
        for ((pos, eid) in route.edgeIds.withIndex()) {
            starts.add(cum)
            val mapped = edgeToStep[eid]
            if (mapped != null) curStep = mapped
            posSteps[pos] = curStep.coerceIn(0, (route.steps.size - 1).coerceAtLeast(0))
            cum += graph.edgesById[eid]?.lengthM ?: 0.0
        }
        routeEdgeStarts = starts
        edgePosToStepIdx = posSteps
        val via = route.viaStop
        viaGateEdgePos = when {
            via == null -> -1
            via.trailId != null -> route.edgeIds.indexOfLast { graph.edgesById[it]?.trailId == via.trailId }
            else -> route.edgeIds.indexOfFirst { graph.edgesById[it]?.to == via.nodeId }
        }
    }

    fun isViaPassed(): Boolean = viaPassed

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

        // 1. Smart chairlift detection (aligned with lift corridor + sustained uphill)
        val detectedLift = detectLiftRide(fix)
        activeLiftId = detectedLift?.first

        // 2. Windowed step/edge matching (prevents looping routes jumping to the end)
        val effectiveCorridor = routeCorridorM + fix.accuracyM.coerceAtMost(20f)
        val match = matchAlongRoute(fix.point, route, currentStepIdx, lastMatchedEdgePos, effectiveCorridor)
        val distToDest = GeoMath.haversineM(fix.point, destPt)

        // Update viaPassed tracking before arrival check
        val via = route.viaStop
        if (via != null && !viaPassed) {
            val matchedEdge = route.edgeIds.getOrNull(match.edgePos)?.let { graph.edgesById[it] }
            if (via.trailId != null) {
                val trailBottom = graph.trails[via.trailId]?.bottomNodeId
                val lastTrailEdgePos = route.edgeIds.indexOfLast { graph.edgesById[it]?.trailId == via.trailId }
                if ((lastTrailEdgePos >= 0 && match.edgePos > lastTrailEdgePos) ||
                    (matchedEdge != null && trailBottom != null && matchedEdge.to == trailBottom && match.edgeAlongM >= matchedEdge.lengthM - 25.0) ||
                    (trailBottom != null && graph.nodes[trailBottom]?.point?.let { GeoMath.haversineM(fix.point, it) <= arrivalRadiusM } == true && match.edgePos >= lastTrailEdgePos)
                ) {
                    viaPassed = true
                }
            } else {
                val viaEdgeIdx = route.edgeIds.indexOfFirst { graph.edgesById[it]?.to == via.nodeId }
                val viaNodePt = graph.nodes[via.nodeId]?.point
                if ((viaEdgeIdx >= 0 && match.edgePos > viaEdgeIdx) ||
                    (viaNodePt != null && GeoMath.haversineM(fix.point, viaNodePt) <= arrivalRadiusM && (viaEdgeIdx < 0 || match.edgePos >= viaEdgeIdx))
                ) {
                    viaPassed = true
                }
            }
        }

        // 3. Progress-gated arrival check (fixes immediate ARRIVED on looping / "Ski run" routes)
        val progressReady = (route.totalDistanceM <= 80.0) ||
            (match.alongRouteM >= route.totalDistanceM - 60.0) ||
            (match.stepIdx >= route.steps.lastIndex - 1 && route.steps.lastIndex >= 1)
        val viaReady = (via == null) || viaPassed || (route.totalDistanceM <= 80.0)
        if (distToDest <= arrivalRadiusM && progressReady && viaReady) {
            val viaSummary = route.steps
                .filter { it.action != NavAction.ARRIVE }
                .mapNotNull { it.title.removePrefix("Board ").removePrefix("Ski down ").removePrefix("Exit lift onto ").removePrefix("Turn left onto ").removePrefix("Turn right onto ").removePrefix("Bear left onto ").removePrefix("Bear right onto ").removePrefix("Continue on ").takeIf(String::isNotBlank) }
                .distinct()
                .take(4)
                .joinToString(" → ")
            val rec = NavigatedRunRecord(
                id = "${route.destinationNodeId}:${fix.timestampMs}",
                startLabel = route.startLabel,
                destinationLabel = route.destinationLabel,
                viaSummary = viaSummary,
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
                alongRouteM = route.totalDistanceM,
                viaPassed = true,
                remainingDurationSec = 0.0,
                activeLiftId = null,
                liftEtaSec = null,
                useLowPowerGps = true,
                didReroute = false,
                voiceCue = VoiceCue("Arrived at ${route.destinationLabel}"),
                completedRecord = rec,
            )
        }

        // 4. Off-route detection + via-aware reroute
        var didReroute = false
        var voiceCue: VoiceCue? = null
        var motionState = when {
            detectedLift != null -> NavMotionState.RIDING_LIFT
            fix.speedMps < 0.7 -> NavMotionState.STOPPED
            else -> NavMotionState.SKIING
        }

        var activeMatch = match
        if (match.distanceM > effectiveCorridor && detectedLift == null) {
            val since = offRouteSinceMs ?: fix.timestampMs.also { offRouteSinceMs = it }
            if (fix.timestampMs - since >= rerouteAfterOffRouteMs) {
                val nearest = graph.nearestNode(fix.lat, fix.lon, maxDistanceM = 250.0)?.first
                if (nearest != null) {
                    val rerouted = if (via != null && !viaPassed) {
                        val onForcedTrail = via.trailId != null &&
                            graph.outgoing[nearest.id].orEmpty().any { it.trailId == via.trailId }
                        SkiRouter.findRouteWithVia(
                            graph = graph,
                            startNodeId = nearest.id,
                            viaStop = via,
                            destinationNodeId = route.destinationNodeId,
                            prefs = prefs,
                            status = status,
                            nowEpochMs = fix.timestampMs,
                            startLabelOverride = "Current location",
                            destinationLabelOverride = route.destinationLabel,
                            startOnForcedTrail = onForcedTrail,
                        )
                    } else {
                        SkiRouter.findRoute(
                            graph = graph,
                            startNodeId = nearest.id,
                            destinationNodeId = route.destinationNodeId,
                            prefs = prefs,
                            status = status,
                            nowEpochMs = fix.timestampMs,
                            startLabelOverride = "Current location",
                            destinationLabelOverride = route.destinationLabel,
                        )
                    }
                    if (rerouted != null) {
                        route = rerouted
                        activeRoute = rerouted
                        currentStepIdx = 0
                        lastMatchedEdgePos = 0
                        indexRouteEdges(rerouted)
                        if (rerouted.viaStop == null) viaPassed = true
                        rerouteCount += 1
                        offRouteSinceMs = null
                        didReroute = true
                        voiceCue = VoiceCue("Rerouting", isRerouteChime = true)
                        activeMatch = matchAlongRoute(fix.point, rerouted, 0, 0, effectiveCorridor)
                    }
                }
            } else {
                motionState = NavMotionState.OFF_ROUTE_PENDING
            }
        } else {
            offRouteSinceMs = null
        }

        // 5. Advance active step & compute monotonic remaining distance/ETA
        currentStepIdx = activeMatch.stepIdx
        lastMatchedEdgePos = activeMatch.edgePos
        val curStep = route.steps[currentStepIdx.coerceIn(0, route.steps.lastIndex)]
        val nextStep = route.steps.getOrNull(currentStepIdx + 1)
        val distToNext = if (nextStep != null) {
            GeoMath.haversineM(fix.point, nextStep.maneuverPoint)
        } else {
            distToDest
        }
        val clampedAlong = activeMatch.alongRouteM.coerceIn(0.0, route.totalDistanceM)
        val remainingDist = max(0.0, route.totalDistanceM - clampedAlong)
        val curStepRemainingSec = remainingDurationForStep(fix.point, curStep, distToNext)
        val remainingSec = curStepRemainingSec + route.steps.drop(currentStepIdx + 1).sumOf { it.durationSec }

        // 6. Optional concise cue generation (~150-400 ft pre-alert or lift transition)
        if (voiceCue == null && nextStep != null) {
            val preKey = "pre:${nextStep.stepIndex}:${nextStep.title}"
            if (motionState == NavMotionState.RIDING_LIFT && lastAnnouncedKey != "lift:${detectedLift?.first}") {
                lastAnnouncedKey = "lift:${detectedLift?.first}"
                val unloadHint = nextStep.title
                voiceCue = VoiceCue("Riding ${detectedLift?.second}. Next: $unloadHint")
            } else if (motionState == NavMotionState.SKIING && distToNext in 40.0..120.0 && lastAnnouncedKey != preKey) {
                lastAnnouncedKey = preKey
                val feet50 = ((distToNext * 3.28084 / 50.0).roundToInt() * 50).coerceAtLeast(50)
                voiceCue = VoiceCue("In $feet50 feet, ${nextStep.title}")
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
            alongRouteM = clampedAlong,
            viaPassed = viaPassed,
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

    private data class RouteMatch(
        val stepIdx: Int,
        val edgePos: Int,
        val edgeAlongM: Double,
        val alongRouteM: Double,
        val distanceM: Double,
    )

    private fun matchAlongRoute(
        point: LatLon,
        route: SkiRoute,
        minStepIdx: Int,
        minEdgePos: Int,
        corridorM: Double,
    ): RouteMatch {
        if (route.edgeIds.isEmpty()) {
            return RouteMatch(minStepIdx.coerceIn(0, route.steps.lastIndex), 0, 0.0, 0.0, 0.0)
        }
        val startStep = minStepIdx.coerceIn(0, route.steps.lastIndex)
        val winEndStep = min(route.steps.lastIndex, startStep + 1)
        val safeMinPos = minEdgePos.coerceIn(0, route.edgeIds.lastIndex)
        val maxSearchPos = if (!viaPassed && viaGateEdgePos >= safeMinPos) {
            viaGateEdgePos.coerceAtMost(route.edgeIds.lastIndex)
        } else {
            route.edgeIds.lastIndex
        }

        var winEndPos = safeMinPos
        for (pos in safeMinPos..maxSearchPos) {
            val sIdx = edgePosToStepIdx.getOrElse(pos) { startStep }
            if (sIdx <= winEndStep) {
                winEndPos = pos
            } else {
                break
            }
        }

        fun scanPositions(fromPos: Int, toPos: Int): RouteMatch? {
            if (fromPos > toPos) return null
            var best: RouteMatch? = null
            for (pos in fromPos..toPos) {
                val eid = route.edgeIds[pos]
                val edge = graph.edgesById[eid] ?: continue
                val p = GeoMath.projectToPolyline(point, edge.coords)
                val alongEdge = p.alongM.coerceIn(0.0, edge.lengthM)
                val alongTotal = (routeEdgeStarts.getOrNull(pos) ?: 0.0) + alongEdge
                val sIdx = edgePosToStepIdx.getOrElse(pos) { startStep }
                if (best == null || p.distanceM < best.distanceM) {
                    best = RouteMatch(sIdx, pos, alongEdge, alongTotal, p.distanceM)
                }
            }
            return best
        }

        val winMatch = scanPositions(safeMinPos, winEndPos)
        if (winMatch != null && winMatch.distanceM <= corridorM) {
            return winMatch
        }
        if (winEndPos < maxSearchPos) {
            val restMatch = scanPositions(winEndPos + 1, maxSearchPos)
            if (restMatch != null && (winMatch == null || restMatch.distanceM + 5.0 < winMatch.distanceM)) {
                return restMatch
            }
        }
        return winMatch ?: RouteMatch(startStep, safeMinPos, 0.0, routeEdgeStarts.getOrNull(safeMinPos) ?: 0.0, Double.POSITIVE_INFINITY)
    }
}
