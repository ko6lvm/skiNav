package org.ko6lvm.skinav.core.routing

import org.ko6lvm.skinav.core.model.*
import org.ko6lvm.skinav.core.status.MergedStatus
import java.time.*
import java.util.PriorityQueue
import kotlin.math.max

enum class RoutePriority(val label: String) {
    FASTEST("Fastest"),
    FEWEST_LIFTS("Fewest Lifts"),
    EASIEST("Easiest"),
}

enum class CrowdLevel(val label: String, val waitSec: Double) {
    QUIET("Quiet (0m)", 0.0),
    MODERATE("Moderate (5m)", 300.0),
    BUSY("Busy (10m)", 600.0),
}

data class RoutePreferences(
    val maxDifficulty: Difficulty = Difficulty.DOUBLE_BLACK,
    val avoidMoguls: Boolean = false,
    val avoidGlades: Boolean = false,
    val avoidBowls: Boolean = false,
    val allowVillageSide: Boolean = false,
    val priority: RoutePriority = RoutePriority.FASTEST,
    val crowdLevel: CrowdLevel = CrowdLevel.QUIET,
)

enum class ClosingWarningLevel {
    NONE,
    TIGHT,
    MISSED,
}

data class ClosingWarning(
    val level: ClosingWarningLevel,
    val liftId: String?,
    val liftName: String?,
    val estimatedArrivalLocal: String?,
    val closeTimeLocal: String?,
    val minutesRemaining: Int?,
    val message: String,
)

enum class NavAction {
    DEPART,
    CONTINUE,
    BEAR_LEFT,
    TURN_LEFT,
    BEAR_RIGHT,
    TURN_RIGHT,
    BOARD_LIFT,
    EXIT_LIFT,
    WALK,
    ARRIVE,
}

data class NavStep(
    val stepIndex: Int,
    val action: NavAction,
    val title: String,
    val subtitle: String,
    val edgeIds: List<String>,
    val distanceM: Double,
    val durationSec: Double,
    val difficulty: Difficulty?,
    val liftId: String?,
    val maneuverPoint: LatLon,
)

data class SkiRoute(
    val startNodeId: String,
    val destinationNodeId: String,
    val startLabel: String,
    val destinationLabel: String,
    val edgeIds: List<String>,
    val polyline: List<LatLon>,
    val steps: List<NavStep>,
    val totalDistanceM: Double,
    val totalDurationSec: Double,
    val liftCount: Int,
    val maxDifficulty: Difficulty?,
    val usesVillageSide: Boolean,
    val closingWarning: ClosingWarning,
)

object SkiRouter {
    private const val LIFT_BOARDING_OVERHEAD_SEC = 60.0
    private const val TINY_LIFT_PASSTHROUGH_PENALTY_SEC = 300.0
    private const val TINY_LIFT_MIN_VERTICAL_M = 15.0

    private data class PQItem(val nodeId: String, val cost: Double, val realSec: Double)

    fun resolveDefaultStart(
        graph: ResortGraph,
        gpsPoint: LatLon?,
        activeLiftId: String? = null,
    ): String {
        if (activeLiftId != null) {
            graph.lifts[activeLiftId]?.let { return it.topNodeId }
        }
        if (gpsPoint != null && graph.manifest.bbox.contains(gpsPoint.lat, gpsPoint.lon, padDeg = 0.015)) {
            graph.nearestNode(gpsPoint.lat, gpsPoint.lon, maxDistanceM = 1500.0)?.let { return it.first.id }
        }
        return graph.manifest.primaryLodgePoiId
    }

    fun findRoute(
        graph: ResortGraph,
        startNodeId: String,
        destinationNodeId: String,
        prefs: RoutePreferences,
        status: MergedStatus,
        nowEpochMs: Long,
        startLabelOverride: String? = null,
        destinationLabelOverride: String? = null,
    ): SkiRoute? {
        if (startNodeId !in graph.nodes || destinationNodeId !in graph.nodes) return null
        val startLabel = startLabelOverride ?: graph.nodeLabel(startNodeId)
        val destLabel = destinationLabelOverride ?: graph.nodeLabel(destinationNodeId)

        if (startNodeId == destinationNodeId) {
            val pt = graph.nodes.getValue(startNodeId).point
            return SkiRoute(
                startNodeId = startNodeId,
                destinationNodeId = destinationNodeId,
                startLabel = startLabel,
                destinationLabel = destLabel,
                edgeIds = emptyList(),
                polyline = listOf(pt),
                steps = listOf(
                    NavStep(0, NavAction.ARRIVE, "Arrived at $destLabel", "", emptyList(), 0.0, 0.0, null, null, pt)
                ),
                totalDistanceM = 0.0,
                totalDurationSec = 0.0,
                liftCount = 0,
                maxDifficulty = null,
                usesVillageSide = false,
                closingWarning = ClosingWarning(ClosingWarningLevel.NONE, null, null, null, null, null, ""),
            )
        }

        val pq = PriorityQueue<PQItem>(compareBy { it.cost })
        val bestCost = HashMap<String, Double>()
        val bestTime = HashMap<String, Double>()
        val prev = HashMap<String, Pair<String, GraphEdge>>()

        bestCost[startNodeId] = 0.0
        bestTime[startNodeId] = 0.0
        pq.add(PQItem(startNodeId, 0.0, 0.0))

        var found = false
        while (pq.isNotEmpty()) {
            val cur = pq.poll()
            if (cur.nodeId == destinationNodeId) {
                found = true
                break
            }
            if (cur.cost > (bestCost[cur.nodeId] ?: Double.POSITIVE_INFINITY)) continue

            for (e in graph.outgoing[cur.nodeId].orEmpty()) {
                if (!isEdgeAllowed(e, prefs, status)) continue
                val realSec = estimateEdgeSec(e, prefs.crowdLevel)
                val weighted = edgeCost(graph, e, realSec, prefs.priority, destinationNodeId)
                val nextCost = cur.cost + weighted
                if (nextCost < (bestCost[e.to] ?: Double.POSITIVE_INFINITY)) {
                    bestCost[e.to] = nextCost
                    bestTime[e.to] = cur.realSec + realSec
                    prev[e.to] = cur.nodeId to e
                    pq.add(PQItem(e.to, nextCost, cur.realSec + realSec))
                }
            }
        }

        if (!found) return null

        val pathEdges = ArrayList<GraphEdge>()
        var walk = destinationNodeId
        while (walk != startNodeId) {
            val (p, e) = prev.getValue(walk)
            pathEdges.add(e)
            walk = p
        }
        pathEdges.reverse()

        val polyline = ArrayList<LatLon>()
        for (e in pathEdges) {
            for (pt in e.coords) {
                if (polyline.isEmpty() || polyline.last() != pt) {
                    polyline.add(pt)
                }
            }
        }

        val steps = buildNavSteps(graph, pathEdges, startLabel, destLabel, prefs.crowdLevel)
        val totalDist = pathEdges.sumOf { it.lengthM }
        val totalSec = pathEdges.sumOf { estimateEdgeSec(it, prefs.crowdLevel) }
        val liftCount = pathEdges.count { it.kind == EdgeKind.LIFT }
        val maxDiff = pathEdges.mapNotNull { it.difficulty }.maxByOrNull { it.rank }
        val usesVillageSide = pathEdges.any { it.isVillageSide }
        val closingWarning = evaluateClosingWarning(graph, pathEdges, prefs.crowdLevel, nowEpochMs)

        return SkiRoute(
            startNodeId = startNodeId,
            destinationNodeId = destinationNodeId,
            startLabel = startLabel,
            destinationLabel = destLabel,
            edgeIds = pathEdges.map { it.id },
            polyline = polyline,
            steps = steps,
            totalDistanceM = totalDist,
            totalDurationSec = totalSec,
            liftCount = liftCount,
            maxDifficulty = maxDiff,
            usesVillageSide = usesVillageSide,
            closingWarning = closingWarning,
        )
    }

    private fun isEdgeAllowed(edge: GraphEdge, prefs: RoutePreferences, status: MergedStatus): Boolean {
        if (!prefs.allowVillageSide && edge.isVillageSide) return false
        if (edge.kind == EdgeKind.LIFT) {
            val key = edge.statusKey ?: edge.liftId ?: return true
            if (!status.isLiftOpen(key)) return false
            return true
        }
        if (edge.kind == EdgeKind.TRAIL || edge.kind == EdgeKind.BOWL_CONNECTOR || edge.kind == EdgeKind.CONNECTOR) {
            val diff = edge.difficulty
            if (diff != null && diff.rank > prefs.maxDifficulty.rank) return false
            if (edge.kind == EdgeKind.TRAIL || edge.kind == EdgeKind.BOWL_CONNECTOR) {
                val key = edge.statusKey ?: edge.trailId
                if (key != null && !status.isTrailOpen(key)) return false
                if (prefs.avoidMoguls && edge.isMogul) return false
                if (prefs.avoidGlades && edge.isGlade) return false
                if (prefs.avoidBowls && edge.isBowl) return false
            }
        }
        return true
    }

    fun estimateEdgeSec(edge: GraphEdge, crowdLevel: CrowdLevel): Double = when (edge.kind) {
        EdgeKind.LIFT -> (edge.durationSec ?: (edge.lengthM / 2.2)) + crowdLevel.waitSec
        EdgeKind.WALK -> {
            val speed = when {
                edge.eleDeltaM <= -1.0 -> 2.0
                edge.eleDeltaM <= 0.5 -> 1.5
                else -> 1.1
            }
            max(5.0, edge.lengthM / speed)
        }
        EdgeKind.CONNECTOR -> {
            val speed = when {
                edge.eleDeltaM <= -1.0 -> 4.0
                edge.eleDeltaM <= 0.5 -> 2.2
                else -> 1.4
            }
            max(4.0, edge.lengthM / speed)
        }
        EdgeKind.TRAIL, EdgeKind.BOWL_CONNECTOR -> {
            val speed = when (edge.difficulty ?: Difficulty.BLUE) {
                Difficulty.GREEN -> 5.5
                Difficulty.BLUE -> 8.5
                Difficulty.BLACK -> 7.5
                Difficulty.DOUBLE_BLACK -> 6.0
            }
            max(4.0, edge.lengthM / speed)
        }
    }

    private fun edgeCost(
        graph: ResortGraph,
        edge: GraphEdge,
        realSec: Double,
        priority: RoutePriority,
        destinationNodeId: String,
    ): Double {
        var base = max(0.5, realSec)
        if (edge.kind == EdgeKind.LIFT) {
            base += LIFT_BOARDING_OVERHEAD_SEC
            val lift = edge.liftId?.let { graph.lifts[it] }
            if (lift != null &&
                (lift.type == LiftType.MAGIC_CARPET || lift.verticalM < TINY_LIFT_MIN_VERTICAL_M) &&
                destinationNodeId != lift.topNodeId
            ) {
                base += TINY_LIFT_PASSTHROUGH_PENALTY_SEC
            }
        }
        return when (priority) {
            RoutePriority.FASTEST -> base
            RoutePriority.FEWEST_LIFTS -> if (edge.kind == EdgeKind.LIFT) base + 900.0 else base
            RoutePriority.EASIEST -> when (edge.kind) {
                EdgeKind.LIFT, EdgeKind.WALK -> base
                else -> {
                    val mult = when (edge.difficulty ?: Difficulty.BLUE) {
                        Difficulty.GREEN -> 1.0
                        Difficulty.BLUE -> 1.9
                        Difficulty.BLACK -> 4.5
                        Difficulty.DOUBLE_BLACK -> 8.5
                    }
                    base * mult
                }
            }
        }
    }

    private fun evaluateClosingWarning(
        graph: ResortGraph,
        edges: List<GraphEdge>,
        crowdLevel: CrowdLevel,
        nowEpochMs: Long,
    ): ClosingWarning {
        val zone = runCatching { ZoneId.of(graph.manifest.timezone) }.getOrDefault(ZoneId.of("America/Los_Angeles"))
        val nowLocal = Instant.ofEpochMilli(nowEpochMs).atZone(zone)
        val isWeekend = nowLocal.dayOfWeek == DayOfWeek.SATURDAY || nowLocal.dayOfWeek == DayOfWeek.SUNDAY
        val closeStr = if (isWeekend) graph.manifest.defaultHours.weekendCloseLocal else graph.manifest.defaultHours.weekdayCloseLocal
        val closeParts = closeStr.split(":")
        val closeTime = LocalTime.of(closeParts[0].toInt(), closeParts[1].toInt())
        val closeInstant = ZonedDateTime.of(nowLocal.toLocalDate(), closeTime, zone)
        val bufferMin = graph.manifest.defaultHours.closingWarnBufferMin

        var elapsedSec = 0.0
        var worst: ClosingWarning? = null

        for (e in edges) {
            if (e.kind == EdgeKind.LIFT) {
                val boardAt = nowLocal.plusSeconds(elapsedSec.toLong())
                val minsRemaining = Duration.between(boardAt, closeInstant).toMinutes().toInt()
                val arrStr = String.format("%02d:%02d", boardAt.hour, boardAt.minute)
                val level = when {
                    minsRemaining < 0 -> ClosingWarningLevel.MISSED
                    minsRemaining <= bufferMin -> ClosingWarningLevel.TIGHT
                    else -> ClosingWarningLevel.NONE
                }
                if (level != ClosingWarningLevel.NONE) {
                    val msg = if (level == ClosingWarningLevel.MISSED) {
                        "${e.name} may be closed (est. $arrStr vs $closeStr close)"
                    } else {
                        "${e.name} closes in ~$minsRemaining min ($closeStr)"
                    }
                    val candidate = ClosingWarning(level, e.liftId, e.name, arrStr, closeStr, minsRemaining, msg)
                    if (worst == null || candidate.level.ordinal > worst.level.ordinal ||
                        (candidate.level == worst.level && (candidate.minutesRemaining ?: 0) < (worst.minutesRemaining ?: 0))
                    ) {
                        worst = candidate
                    }
                }
            }
            elapsedSec += estimateEdgeSec(e, crowdLevel)
        }

        return worst ?: ClosingWarning(ClosingWarningLevel.NONE, null, null, null, closeStr, null, "")
    }

    private fun buildNavSteps(
        graph: ResortGraph,
        edges: List<GraphEdge>,
        startLabel: String,
        destLabel: String,
        crowdLevel: CrowdLevel,
    ): List<NavStep> {
        val grouped = ArrayList<MutableList<GraphEdge>>()
        for (e in edges) {
            if (e.kind == EdgeKind.CONNECTOR && grouped.isNotEmpty()) {
                // Fold short micro-connectors into adjacent step when same travel phase
                val prevKind = grouped.last().last().kind
                if (prevKind == EdgeKind.TRAIL || prevKind == EdgeKind.BOWL_CONNECTOR) {
                    grouped.last().add(e)
                    continue
                }
            }
            if (e.kind == EdgeKind.CONNECTOR) continue
            val last = grouped.lastOrNull()?.lastOrNull()
            if (last != null && last.kind == e.kind && last.name == e.name) {
                grouped.last().add(e)
            } else {
                grouped.add(mutableListOf(e))
            }
        }

        val steps = ArrayList<NavStep>()
        var prevEndBearing: Double? = null
        var prevWasLift = false

        for ((idx, grp) in grouped.withIndex()) {
            val first = grp.first()
            val last = grp.last()
            val dist = grp.sumOf { it.lengthM }
            val dur = grp.sumOf { estimateEdgeSec(it, crowdLevel) }
            val maneuverPt = first.coords.firstOrNull() ?: graph.nodes.getValue(first.from).point
            val startBearing = if (first.coords.size >= 2) GeoMath.bearingDeg(first.coords[0], first.coords[1]) else null

            val action = when {
                first.kind == EdgeKind.LIFT -> NavAction.BOARD_LIFT
                first.kind == EdgeKind.WALK -> NavAction.WALK
                prevWasLift -> NavAction.EXIT_LIFT
                idx == 0 -> NavAction.DEPART
                prevEndBearing != null && startBearing != null -> classifyTurn(GeoMath.signedAngleDiffDeg(prevEndBearing, startBearing))
                else -> NavAction.CONTINUE
            }

            val title = when (action) {
                NavAction.BOARD_LIFT -> "Board ${first.name}"
                NavAction.EXIT_LIFT -> "Exit lift onto ${first.name}"
                NavAction.WALK -> first.name
                NavAction.DEPART -> "Ski down ${first.name}"
                NavAction.CONTINUE -> "Continue on ${first.name}"
                NavAction.BEAR_LEFT -> "Bear left onto ${first.name}"
                NavAction.TURN_LEFT -> "Turn left onto ${first.name}"
                NavAction.BEAR_RIGHT -> "Bear right onto ${first.name}"
                NavAction.TURN_RIGHT -> "Turn right onto ${first.name}"
                NavAction.ARRIVE -> "Arrived at $destLabel"
            }

            val subtitle = when (first.kind) {
                EdgeKind.LIFT -> {
                    val info = first.liftId?.let { graph.lifts[it] }
                    val minEst = max(1, (dur / 60.0).toInt())
                    "${info?.type?.label ?: "Lift"} · ~$minEst min"
                }
                EdgeKind.WALK -> "${dist.toInt()} m walk"
                else -> {
                    val tags = ArrayList<String>()
                    first.difficulty?.let { tags.add(it.label) }
                    if (first.isVillageSide) tags.add("Village Side")
                    if (first.isBowl) tags.add("Bowl")
                    if (first.isGlade) tags.add("Glade")
                    tags.add("${dist.toInt()} m")
                    tags.joinToString(" · ")
                }
            }

            steps.add(
                NavStep(
                    stepIndex = idx,
                    action = action,
                    title = title,
                    subtitle = subtitle,
                    edgeIds = grp.map { it.id },
                    distanceM = dist,
                    durationSec = dur,
                    difficulty = grp.mapNotNull { it.difficulty }.maxByOrNull { it.rank },
                    liftId = first.liftId,
                    maneuverPoint = maneuverPt,
                )
            )

            val lc = last.coords
            prevEndBearing = if (lc.size >= 2) GeoMath.bearingDeg(lc[lc.size - 2], lc[lc.size - 1]) else startBearing
            prevWasLift = first.kind == EdgeKind.LIFT
        }

        val endPt = graph.nodes.getValue(edges.last().to).point
        steps.add(
            NavStep(
                stepIndex = steps.size,
                action = NavAction.ARRIVE,
                title = "Arrive at $destLabel",
                subtitle = "From $startLabel",
                edgeIds = emptyList(),
                distanceM = 0.0,
                durationSec = 0.0,
                difficulty = null,
                liftId = null,
                maneuverPoint = endPt,
            )
        )
        return steps
    }

    private fun classifyTurn(signedDeg: Double): NavAction = when {
        signedDeg <= -55.0 -> NavAction.TURN_LEFT
        signedDeg <= -18.0 -> NavAction.BEAR_LEFT
        signedDeg >= 55.0 -> NavAction.TURN_RIGHT
        signedDeg >= 18.0 -> NavAction.BEAR_RIGHT
        else -> NavAction.CONTINUE
    }
}
