package org.ko6lvm.skinav.core.routing

import org.ko6lvm.skinav.core.model.*
import org.ko6lvm.skinav.core.status.MergedStatus
import org.ko6lvm.skinav.core.status.StatusFreshness
import java.time.*
import java.util.PriorityQueue
import kotlin.math.atan
import kotlin.math.atan2
import kotlin.math.exp
import kotlin.math.ln
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToInt

enum class RiderMode(val label: String) {
    SKI("Skier"),
    BOARD("Boarder"),
}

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
    val riderMode: RiderMode = RiderMode.SKI,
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

data class RouteViaStop(
    val nodeId: String,
    val label: String,
    val trailId: String? = null,
)

data class RouteTerrainStats(
    val verticalDropM: Double,
    val skiDistanceM: Double,
    val avgGradeDeg: Double,
    val steepestDeg: Double,
    val steepestName: String?,
    val flatM: Double,
    val flatPct: Int,
    val steepestEdgeId: String? = null,
)

data class RouteProfileLeg(
    val kind: String,
    val name: String,
    val stepIndex: Int,
    val startEleM: Double,
    val endEleM: Double,
    val distanceM: Double,
    val durationSec: Double,
    val stepM: Double,
    val elevationsM: List<Double>,
    val gradesDeg: List<Double>,
    val sampleDistM: List<Double> = emptyList(),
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
    val routeId: String = "",
    val terrainStats: RouteTerrainStats? = null,
    val profileLegs: List<RouteProfileLeg> = emptyList(),
    val viaStop: RouteViaStop? = null,
)

data class RouteAlternativeSummary(
    val id: String,
    val route: SkiRoute,
    val badges: List<String>,
    val via: String,
    val deltaSec: Int,
)

object SkiRouter {
    private const val LIFT_BOARDING_OVERHEAD_SEC = 60.0
    private const val TINY_LIFT_PASSTHROUGH_PENALTY_SEC = 300.0
    private const val TINY_LIFT_MIN_VERTICAL_M = 15.0
    private const val MOMENTUM_CARRY_M = 40.0
    private const val BOARD_UNSTRAP_SEC = 25.0
    private const val FORCED_TRAIL_BRIDGE_MULT = 25.0
    private const val METERS_TO_FEET = 3.28084
    private val LABEL_MULT_ANCHORS = doubleArrayOf(1.0, 1.9, 4.5, 8.5)

    fun formatFeetOrMiles(meters: Double): String {
        val ft = max(0.0, meters) * METERS_TO_FEET
        if (ft <= 0.0) return "0 ft"
        if (ft < 2640.0) {
            val rounded = max(10, ((ft / 10.0).roundToInt() * 10))
            return "$rounded ft"
        }
        return String.format("%.1f mi", ft / 5280.0)
    }

    private data class PQItem(val nodeId: String, val cost: Double, val realSec: Double)

    fun computeRouteId(edgeIds: List<String>): String {
        val joined = edgeIds.joinToString(",")
        var h = 0x811c9dc5.toInt()
        for (i in 0 until joined.length) {
            h = h xor joined[i].code
            h *= 0x01000193
        }
        return String.format("%08x", h)
    }

    private fun nominalPitchPct(diff: Difficulty?): Double = when (diff ?: Difficulty.BLUE) {
        Difficulty.GREEN -> 16.0
        Difficulty.BLUE -> 23.0
        Difficulty.BLACK -> 42.0
        Difficulty.DOUBLE_BLACK -> 57.0
    }

    private fun baseTrailSpeedMps(diff: Difficulty?): Double = when (diff ?: Difficulty.BLUE) {
        Difficulty.GREEN -> 5.5
        Difficulty.BLUE -> 8.5
        Difficulty.BLACK -> 7.5
        Difficulty.DOUBLE_BLACK -> 6.0
    }

    private fun pitchPct(edge: GraphEdge): Double {
        if (!edge.gradeReliable) return nominalPitchPct(edge.difficulty)
        val raw = max(edge.steep30Pct ?: 0.0, max(edge.avgGradePct, edge.maxGradePct))
        return if (raw > 0.0) raw else nominalPitchPct(edge.difficulty)
    }

    private fun downPct(edge: GraphEdge): Double =
        if (edge.eleDeltaM <= 0.0) edge.avgGradePct else -edge.avgGradePct

    private fun flatThresholdPct(riderMode: RiderMode): Double =
        if (riderMode == RiderMode.BOARD) 7.0 else 4.0

    private fun vFlatMps(riderMode: RiderMode): Double =
        if (riderMode == RiderMode.BOARD) 1.3 else 2.5

    private fun flatDistM(edge: GraphEdge, riderMode: RiderMode): Double {
        val pre = if (riderMode == RiderMode.BOARD) edge.flatBoardM else edge.flatSkiM
        if (pre != null) return pre
        return if (downPct(edge) < flatThresholdPct(riderMode)) edge.lengthM else 0.0
    }

    private fun labelMultiplier(skillRank: Double): Double {
        val clamped = skillRank.coerceIn(1.0, 4.0)
        val lo = clamped.toInt().coerceIn(1, 3)
        val frac = clamped - lo
        val a = ln(LABEL_MULT_ANCHORS[lo - 1])
        val b = ln(LABEL_MULT_ANCHORS[lo])
        return exp(a + (b - a) * frac)
    }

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
        viaStop: RouteViaStop? = null,
    ): SkiRoute? {
        if (viaStop != null) {
            return findRouteWithVia(
                graph = graph,
                startNodeId = startNodeId,
                viaStop = viaStop,
                destinationNodeId = destinationNodeId,
                prefs = prefs,
                status = status,
                nowEpochMs = nowEpochMs,
                startLabelOverride = startLabelOverride,
                destinationLabelOverride = destinationLabelOverride,
            )
        }
        if (prefs.priority == RoutePriority.EASIEST && startNodeId != destinationNodeId) {
            return findAlternatives(
                graph = graph,
                startNodeId = startNodeId,
                destinationNodeId = destinationNodeId,
                prefs = prefs,
                status = status,
                nowEpochMs = nowEpochMs,
                maxRoutes = 3,
                startLabelOverride = startLabelOverride,
                destinationLabelOverride = destinationLabelOverride,
            ).firstOrNull()?.route
        }
        return findRouteInternal(
            graph = graph,
            startNodeId = startNodeId,
            destinationNodeId = destinationNodeId,
            prefs = prefs,
            status = status,
            nowEpochMs = nowEpochMs,
            startLabelOverride = startLabelOverride,
            destinationLabelOverride = destinationLabelOverride,
            edgePenalties = emptyMap(),
            bannedLiftIds = emptySet(),
            bannedEdgeIds = emptySet(),
        )
    }

    fun findRouteWithVia(
        graph: ResortGraph,
        startNodeId: String,
        viaStop: RouteViaStop,
        destinationNodeId: String,
        prefs: RoutePreferences,
        status: MergedStatus,
        nowEpochMs: Long,
        startLabelOverride: String? = null,
        destinationLabelOverride: String? = null,
        startOnForcedTrail: Boolean = false,
    ): SkiRoute? {
        if (startNodeId !in graph.nodes || destinationNodeId !in graph.nodes) return null
        val startLabel = startLabelOverride ?: graph.nodeLabel(startNodeId)
        val destLabel = destinationLabelOverride ?: graph.nodeLabel(destinationNodeId)

        val trailId = viaStop.trailId
        val effPrefs = if (trailId != null && graph.trails[trailId]?.isVillageSide == true) {
            prefs.copy(allowVillageSide = true)
        } else {
            prefs
        }

        val combined = ArrayList<GraphEdge>()
        if (trailId != null) {
            val trail = graph.trails[trailId] ?: return null
            if (!status.isTrailOpen(trail.statusKey)) return null
            val legStart = if (startOnForcedTrail) startNodeId else trail.topNodeId
            if (!startOnForcedTrail && startNodeId != trail.topNodeId) {
                val leg1 = findEdgePath(
                    graph, startNodeId, trail.topNodeId, effPrefs, status,
                    emptyMap(), emptySet(), emptySet(), forcedTrailId = null,
                ) ?: return null
                combined.addAll(leg1)
            }
            if (legStart != trail.bottomNodeId) {
                val trailLeg = findEdgePath(
                    graph, legStart, trail.bottomNodeId, effPrefs, status,
                    emptyMap(), emptySet(), emptySet(), forcedTrailId = trailId,
                ) ?: return null
                combined.addAll(trailLeg)
            }
            if (trail.bottomNodeId != destinationNodeId) {
                val leg2 = findEdgePath(
                    graph, trail.bottomNodeId, destinationNodeId, effPrefs, status,
                    emptyMap(), emptySet(), emptySet(), forcedTrailId = null,
                ) ?: return null
                combined.addAll(leg2)
            }
        } else {
            if (viaStop.nodeId !in graph.nodes) return null
            if (startNodeId != viaStop.nodeId) {
                val leg1 = findEdgePath(
                    graph, startNodeId, viaStop.nodeId, effPrefs, status,
                    emptyMap(), emptySet(), emptySet(), forcedTrailId = null,
                ) ?: return null
                combined.addAll(leg1)
            }
            if (viaStop.nodeId != destinationNodeId) {
                val leg2 = findEdgePath(
                    graph, viaStop.nodeId, destinationNodeId, effPrefs, status,
                    emptyMap(), emptySet(), emptySet(), forcedTrailId = null,
                ) ?: return null
                combined.addAll(leg2)
            }
        }

        if (combined.isEmpty() && startNodeId != destinationNodeId) return null
        return materializeEdgePath(
            graph = graph,
            pathEdges = combined,
            startNodeId = startNodeId,
            destinationNodeId = destinationNodeId,
            startLabel = startLabel,
            destLabel = destLabel,
            prefs = effPrefs,
            nowEpochMs = nowEpochMs,
            viaStop = viaStop,
        )
    }

    fun findAlternatives(
        graph: ResortGraph,
        startNodeId: String,
        destinationNodeId: String,
        prefs: RoutePreferences,
        status: MergedStatus,
        nowEpochMs: Long,
        maxRoutes: Int = 3,
        startLabelOverride: String? = null,
        destinationLabelOverride: String? = null,
        viaStop: RouteViaStop? = null,
    ): List<RouteAlternativeSummary> {
        if (viaStop != null) {
            val single = findRouteWithVia(
                graph = graph,
                startNodeId = startNodeId,
                viaStop = viaStop,
                destinationNodeId = destinationNodeId,
                prefs = prefs,
                status = status,
                nowEpochMs = nowEpochMs,
                startLabelOverride = startLabelOverride,
                destinationLabelOverride = destinationLabelOverride,
            ) ?: return emptyList()
            return listOf(
                RouteAlternativeSummary(
                    id = single.routeId,
                    route = single,
                    badges = listOf("Via ${viaStop.label}"),
                    via = viaStop.label,
                    deltaSec = 0,
                )
            )
        }

        val seedBest = findRouteInternal(
            graph = graph,
            startNodeId = startNodeId,
            destinationNodeId = destinationNodeId,
            prefs = prefs,
            status = status,
            nowEpochMs = nowEpochMs,
            startLabelOverride = startLabelOverride,
            destinationLabelOverride = destinationLabelOverride,
            edgePenalties = emptyMap(),
            bannedLiftIds = emptySet(),
            bannedEdgeIds = emptySet(),
        ) ?: return emptyList()
        if (seedBest.edgeIds.isEmpty() || maxRoutes <= 1) {
            return listOf(
                RouteAlternativeSummary(
                    id = seedBest.routeId,
                    route = seedBest,
                    badges = listOf("Fastest"),
                    via = pickViaLabel(graph, seedBest, null),
                    deltaSec = 0,
                )
            )
        }

        val maxAllowedSec = seedBest.totalDurationSec * 1.4 + 120.0
        val candidates = ArrayList<SkiRoute>()
        val seenIds = HashSet<String>()
        fun addCandidate(r: SkiRoute?) {
            if (r != null && r.edgeIds.isNotEmpty() && seenIds.add(r.routeId)) {
                candidates.add(r)
            }
        }
        var best = seedBest
        addCandidate(seedBest)

        // 0b. EASIEST crux-ban candidate pass: ban the single steepest edge ID when >= 30 deg.
        // Compete for the PRIMARY slot BEFORE isDistinctRoute deduplication so gentler high-overlap
        // alternatives (e.g. Lower Snow Valley 36.3 deg vs Waterfall 41 deg) are never discarded.
        if (prefs.priority == RoutePriority.EASIEST) {
            val cruxEdgeId = seedBest.terrainStats?.steepestEdgeId
            val cruxDeg = seedBest.terrainStats?.steepestDeg ?: 0.0
            if (cruxEdgeId != null && cruxDeg >= 30.0) {
                val cruxCand = findRouteInternal(
                    graph, startNodeId, destinationNodeId,
                    prefs, status, nowEpochMs,
                    startLabelOverride, destinationLabelOverride,
                    emptyMap(), emptySet(), setOf(cruxEdgeId),
                )
                if (cruxCand != null) {
                    addCandidate(cruxCand)
                    if (cruxCand.edgeIds.isNotEmpty() &&
                        cruxCand.totalDurationSec <= maxAllowedSec &&
                        easiestScore(cruxCand) < easiestScore(best) - 1e-6
                    ) {
                        best = cruxCand
                    }
                }
            }
        }

        // 1. Seed with the other 2 routing priorities
        for (otherPrio in RoutePriority.entries) {
            if (otherPrio == prefs.priority) continue
            addCandidate(
                findRouteInternal(
                    graph, startNodeId, destinationNodeId,
                    prefs.copy(priority = otherPrio), status, nowEpochMs,
                    startLabelOverride, destinationLabelOverride,
                    emptyMap(), emptySet(), emptySet(),
                )
            )
        }

        // 2. Lift-ban candidates for each lift used in best
        val bestLifts = best.edgeIds.mapNotNull { graph.edgesById[it]?.liftId }.distinct()
        for (liftId in bestLifts) {
            addCandidate(
                findRouteInternal(
                    graph, startNodeId, destinationNodeId,
                    prefs, status, nowEpochMs,
                    startLabelOverride, destinationLabelOverride,
                    emptyMap(), setOf(liftId), emptySet(),
                )
            )
        }

        // 3. Iterative edge-penalty candidates (x1.6 on trail + lift edges of last candidate)
        val penalties = HashMap<String, Double>()
        var lastRoute = best
        repeat(3) {
            for (eid in lastRoute.edgeIds) {
                val e = graph.edgesById[eid] ?: continue
                if (e.kind == EdgeKind.TRAIL || e.kind == EdgeKind.BOWL_CONNECTOR || e.kind == EdgeKind.LIFT) {
                    penalties[eid] = (penalties[eid] ?: 1.0) * 1.6
                }
            }
            val next = findRouteInternal(
                graph, startNodeId, destinationNodeId,
                prefs, status, nowEpochMs,
                startLabelOverride, destinationLabelOverride,
                penalties, emptySet(), emptySet(),
            )
            if (next != null) {
                addCandidate(next)
                lastRoute = next
            }
        }

        // Filter candidates by time bound and true distinctness (starting from promoted primary `best`)
        val accepted = ArrayList<SkiRoute>()
        accepted.add(best)
        for (cand in candidates) {
            if (accepted.size >= maxRoutes) break
            if (cand.routeId == best.routeId) continue
            if (cand.totalDurationSec > maxAllowedSec) continue
            if (accepted.all { isDistinctRoute(graph, it, cand) }) {
                accepted.add(cand)
            }
        }

        // For EASIEST, choose argmin(easiestScore) across accepted candidates so the primary
        // never picks a steeper crux than an alternate it displays (or flips on reroute).
        val ordered = if (prefs.priority == RoutePriority.EASIEST) {
            accepted.sortedWith(compareBy({ easiestScore(it) }, { it.totalDurationSec }, { it.routeId }))
        } else {
            val primary = accepted.first()
            val rest = accepted.drop(1).sortedWith(
                when (prefs.priority) {
                    RoutePriority.FASTEST -> compareBy({ it.totalDurationSec }, { it.liftCount }, { it.routeId })
                    RoutePriority.FEWEST_LIFTS -> compareBy({ it.liftCount }, { it.totalDurationSec }, { it.routeId })
                    RoutePriority.EASIEST -> compareBy({ easiestScore(it) }, { it.totalDurationSec }, { it.routeId })
                }
            )
            listOf(primary) + rest
        }
        val primary = ordered.first()

        // Assign metric-derived badges (never seed labels)
        val minTime = ordered.minOf { it.totalDurationSec }
        val minLifts = ordered.minOf { it.liftCount }
        val minEasy = ordered.minOf { easiestScore(it) }
        val baseTime = ordered.first().totalDurationSec

        return ordered.map { r ->
            val badges = ArrayList<String>()
            if (r.totalDurationSec <= minTime + 1.0) badges.add("Fastest")
            if (easiestScore(r) <= minEasy + 1e-6 && (ordered.size == 1 || badges.isEmpty() || minEasy < ordered.maxOf { easiestScore(it) } - 1e-6)) {
                if ("Easiest" !in badges) badges.add("Easiest")
            }
            if (r.liftCount == minLifts && ordered.any { it.liftCount > minLifts }) {
                if ("Fewest lifts" !in badges) badges.add("Fewest lifts")
            }
            RouteAlternativeSummary(
                id = r.routeId,
                route = r,
                badges = badges,
                via = pickViaLabel(graph, r, if (r.routeId == primary.routeId) ordered.getOrNull(1) else primary),
                deltaSec = (r.totalDurationSec - baseTime).roundToInt(),
            )
        }
    }

    private fun easiestScore(route: SkiRoute): Double {
        val maxRank = route.maxDifficulty?.rank ?: 1
        val steep = route.terrainStats?.steepestDeg ?: 0.0
        val flatPct = route.terrainStats?.flatPct ?: 0
        return maxRank * 100.0 + steep * 2.0 + flatPct * 0.5
    }

    private fun isDistinctRoute(graph: ResortGraph, a: SkiRoute, b: SkiRoute): Boolean {
        val liftsA = a.edgeIds.mapNotNull { graph.edgesById[it]?.liftId }
        val liftsB = b.edgeIds.mapNotNull { graph.edgesById[it]?.liftId }
        if (liftsA != liftsB) return true

        val trailEdgesA = a.edgeIds.mapNotNull { graph.edgesById[it] }
            .filter { it.kind == EdgeKind.TRAIL || it.kind == EdgeKind.BOWL_CONNECTOR }
        val trailEdgesB = b.edgeIds.mapNotNull { graph.edgesById[it] }
            .filter { it.kind == EdgeKind.TRAIL || it.kind == EdgeKind.BOWL_CONNECTOR }
        val lenA = trailEdgesA.sumOf { it.lengthM }
        val lenB = trailEdgesB.sumOf { it.lengthM }
        if (lenA < 1.0 && lenB < 1.0) return false
        val setA = trailEdgesA.map { it.id }.toSet()
        val setB = trailEdgesB.map { it.id }.toSet()
        val shared = trailEdgesA.filter { it.id in setB }.sumOf { it.lengthM }
        val overlapA = if (lenA > 0.0) shared / lenA else 1.0
        val overlapB = if (lenB > 0.0) shared / lenB else 1.0
        return overlapA < 0.60 && overlapB < 0.60
    }

    private fun pickViaLabel(graph: ResortGraph, route: SkiRoute, compareTo: SkiRoute?): String {
        val otherEdges = compareTo?.edgeIds?.toSet().orEmpty()
        val trailLens = LinkedHashMap<String, Double>()
        val allTrailLens = LinkedHashMap<String, Double>()
        for (eid in route.edgeIds) {
            val e = graph.edgesById[eid] ?: continue
            if (e.kind == EdgeKind.TRAIL || e.kind == EdgeKind.BOWL_CONNECTOR) {
                allTrailLens[e.name] = (allTrailLens[e.name] ?: 0.0) + e.lengthM
                if (eid !in otherEdges) {
                    trailLens[e.name] = (trailLens[e.name] ?: 0.0) + e.lengthM
                }
            }
        }
        val uniqueBest = trailLens.entries.filter { it.value >= 100.0 }.maxByOrNull { it.value }
        if (uniqueBest != null) return uniqueBest.key
        val anyBest = allTrailLens.entries.maxByOrNull { it.value }
        if (anyBest != null) return anyBest.key
        val liftName = route.edgeIds.mapNotNull { graph.edgesById[it] }.firstOrNull { it.kind == EdgeKind.LIFT }?.name
        return liftName ?: "Direct"
    }

    private fun findEdgePath(
        graph: ResortGraph,
        startNodeId: String,
        destinationNodeId: String,
        prefs: RoutePreferences,
        status: MergedStatus,
        edgePenalties: Map<String, Double>,
        bannedLiftIds: Set<String>,
        bannedEdgeIds: Set<String>,
        forcedTrailId: String?,
    ): List<GraphEdge>? {
        if (startNodeId !in graph.nodes || destinationNodeId !in graph.nodes) return null
        if (startNodeId == destinationNodeId) return emptyList()

        val pq = PriorityQueue<PQItem>(compareBy<PQItem>({ it.cost }, { it.nodeId }))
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
                if (e.id in bannedEdgeIds) continue
                if (e.kind == EdgeKind.LIFT && e.liftId != null && e.liftId in bannedLiftIds) continue
                val isForcedEdge = forcedTrailId != null && e.trailId == forcedTrailId
                if (isForcedEdge) {
                    val key = e.statusKey ?: e.trailId
                    if (key != null && !status.isTrailOpen(key)) continue
                } else if (!isEdgeAllowed(e, prefs, status)) {
                    continue
                }
                val realSec = estimateEdgeSec(e, prefs.crowdLevel, prefs.riderMode)
                val weighted = if (forcedTrailId != null) {
                    if (isForcedEdge) max(0.5, realSec) else max(0.5, realSec) * FORCED_TRAIL_BRIDGE_MULT
                } else {
                    edgeCost(graph, e, realSec, prefs, status, destinationNodeId, edgePenalties)
                }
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
        return pathEdges
    }

    private fun materializeEdgePath(
        graph: ResortGraph,
        pathEdges: List<GraphEdge>,
        startNodeId: String,
        destinationNodeId: String,
        startLabel: String,
        destLabel: String,
        prefs: RoutePreferences,
        nowEpochMs: Long,
        viaStop: RouteViaStop? = null,
    ): SkiRoute {
        if (pathEdges.isEmpty()) {
            val pt = graph.nodes.getValue(destinationNodeId).point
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
                routeId = computeRouteId(emptyList()),
                terrainStats = RouteTerrainStats(0.0, 0.0, 0.0, 0.0, null, 0.0, 0, null),
                profileLegs = emptyList(),
                viaStop = viaStop,
            )
        }

        val polyline = ArrayList<LatLon>()
        for (e in pathEdges) {
            for (pt in e.coords) {
                if (polyline.isEmpty() || polyline.last() != pt) {
                    polyline.add(pt)
                }
            }
        }

        val edgeIds = pathEdges.map { it.id }
        val steps = buildNavSteps(graph, pathEdges, startLabel, destLabel, prefs.crowdLevel, prefs.riderMode)
        val totalDist = pathEdges.sumOf { it.lengthM }
        val totalSec = pathEdges.sumOf { estimateEdgeSec(it, prefs.crowdLevel, prefs.riderMode) }
        val liftCount = pathEdges.count { it.kind == EdgeKind.LIFT }
        val maxDiff = pathEdges.mapNotNull { it.difficulty }.maxByOrNull { it.rank }
        val usesVillageSide = pathEdges.any { it.isVillageSide }
        val closingWarning = evaluateClosingWarning(graph, pathEdges, prefs.crowdLevel, prefs.riderMode, nowEpochMs)
        val terrainStats = computeTerrainStats(pathEdges, prefs.riderMode)
        val profileLegs = buildProfileLegs(graph, pathEdges, steps, prefs.crowdLevel, prefs.riderMode)

        return SkiRoute(
            startNodeId = startNodeId,
            destinationNodeId = destinationNodeId,
            startLabel = startLabel,
            destinationLabel = destLabel,
            edgeIds = edgeIds,
            polyline = polyline,
            steps = steps,
            totalDistanceM = totalDist,
            totalDurationSec = totalSec,
            liftCount = liftCount,
            maxDifficulty = maxDiff,
            usesVillageSide = usesVillageSide,
            closingWarning = closingWarning,
            routeId = computeRouteId(edgeIds),
            terrainStats = terrainStats,
            profileLegs = profileLegs,
            viaStop = viaStop,
        )
    }

    private fun findRouteInternal(
        graph: ResortGraph,
        startNodeId: String,
        destinationNodeId: String,
        prefs: RoutePreferences,
        status: MergedStatus,
        nowEpochMs: Long,
        startLabelOverride: String?,
        destinationLabelOverride: String?,
        edgePenalties: Map<String, Double>,
        bannedLiftIds: Set<String>,
        bannedEdgeIds: Set<String>,
    ): SkiRoute? {
        if (startNodeId !in graph.nodes || destinationNodeId !in graph.nodes) return null
        val startLabel = startLabelOverride ?: graph.nodeLabel(startNodeId)
        val destLabel = destinationLabelOverride ?: graph.nodeLabel(destinationNodeId)
        val pathEdges = findEdgePath(
            graph, startNodeId, destinationNodeId, prefs, status,
            edgePenalties, bannedLiftIds, bannedEdgeIds, forcedTrailId = null,
        ) ?: return null
        return materializeEdgePath(
            graph = graph,
            pathEdges = pathEdges,
            startNodeId = startNodeId,
            destinationNodeId = destinationNodeId,
            startLabel = startLabel,
            destLabel = destLabel,
            prefs = prefs,
            nowEpochMs = nowEpochMs,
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

    fun estimateEdgeSec(edge: GraphEdge, crowdLevel: CrowdLevel): Double =
        estimateEdgeSec(edge, crowdLevel, RiderMode.SKI)

    fun estimateEdgeSec(edge: GraphEdge, crowdLevel: CrowdLevel, riderMode: RiderMode): Double = when (edge.kind) {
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
            var t = max(4.0, edge.lengthM / speed)
            if (riderMode == RiderMode.BOARD && edge.eleDeltaM > 8.0 && edge.lengthM > 50.0) {
                t += BOARD_UNSTRAP_SEC
            }
            t
        }
        EdgeKind.TRAIL, EdgeKind.BOWL_CONNECTOR -> {
            val pPct = pitchPct(edge)
            val dPct = downPct(edge)
            val flatThresh = flatThresholdPct(riderMode)
            val vFlat = vFlatMps(riderMode)
            val vBase = baseTrailSpeedMps(edge.difficulty)
            val vNom = vBase * if (edge.gradeReliable && pPct > 45.0) 0.82 else 1.0
            val vSlope = when {
                dPct >= 10.0 -> vNom
                dPct >= flatThresh -> max(vFlat, vNom * (dPct - flatThresh) / (10.0 - flatThresh))
                else -> vFlat
            }
            val tSlope = min(MOMENTUM_CARRY_M, edge.lengthM) / vNom + max(0.0, edge.lengthM - MOMENTUM_CARRY_M) / vSlope
            val fDist = flatDistM(edge, riderMode)
            val effFlat = max(0.0, fDist - MOMENTUM_CARRY_M)
            val tFlat = max(0.0, edge.lengthM - effFlat) / vNom + effFlat / vFlat
            var t = max(tSlope, tFlat)
            if (riderMode == RiderMode.BOARD && edge.gradeReliable && edge.eleDeltaM > 1.5) {
                t += BOARD_UNSTRAP_SEC
            }
            if (edge.isCatTrack) {
                t *= if (riderMode == RiderMode.BOARD) 1.25 else 1.12
            }
            max(4.0, t)
        }
    }

    private fun edgeCost(
        graph: ResortGraph,
        edge: GraphEdge,
        realSec: Double,
        prefs: RoutePreferences,
        status: MergedStatus,
        destinationNodeId: String,
        edgePenalties: Map<String, Double>,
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
        if (edge.kind == EdgeKind.TRAIL || edge.kind == EdgeKind.BOWL_CONNECTOR) {
            val effFlat = max(0.0, flatDistM(edge, prefs.riderMode) - MOMENTUM_CARRY_M)
            if (effFlat > 0.0) {
                val flatWeight = if (prefs.riderMode == RiderMode.BOARD) 0.45 else 0.25
                base *= 1.0 + flatWeight * min(1.0, effFlat / max(1.0, edge.lengthM))
            }
        }
        val prioritized = when (prefs.priority) {
            RoutePriority.FASTEST -> base
            RoutePriority.FEWEST_LIFTS -> if (edge.kind == EdgeKind.LIFT) base + 900.0 else base
            RoutePriority.EASIEST -> when (edge.kind) {
                EdgeKind.LIFT, EdgeKind.WALK -> base
                else -> {
                    val rank = edge.skillRank ?: (edge.difficulty ?: Difficulty.BLUE).rank.toDouble()
                    val labelM = labelMultiplier(rank)
                    val steep = if (edge.kind == EdgeKind.TRAIL || edge.kind == EdgeKind.BOWL_CONNECTOR) {
                        val pPct = pitchPct(edge)
                        1.0 + max(0.0, (pPct - 22.0) / 10.0).pow(2)
                    } else {
                        1.0
                    }
                    var mult = max(labelM, steep)
                    if (edge.isMogul) mult *= 1.4
                    if (edge.isNarrow) mult *= 1.25
                    if (edge.isGlade) mult *= 1.3
                    if (edge.isBowl) mult *= 1.15
                    if (prefs.riderMode == RiderMode.BOARD && edge.isCatTrack) mult *= 1.2
                    val key = edge.statusKey ?: edge.trailId
                    if (status.freshness == StatusFreshness.FRESH &&
                        status.groomedTrails.isNotEmpty() &&
                        key != null &&
                        key in status.groomedTrails
                    ) {
                        mult = 1.0 + (mult - 1.0) * 0.75
                    }
                    base * min(30.0, mult)
                }
            }
        }
        return prioritized * (edgePenalties[edge.id] ?: 1.0)
    }

    fun computeTerrainStats(edges: List<GraphEdge>, riderMode: RiderMode): RouteTerrainStats {
        var vertDrop = 0.0
        var skiDist = 0.0
        var flatM = 0.0
        var steepestDeg = 0.0
        var steepestName: String? = null
        var steepestEdgeId: String? = null
        val skiEdges = edges.filter { it.kind == EdgeKind.TRAIL || it.kind == EdgeKind.BOWL_CONNECTOR }
        val steepCandidates = skiEdges.filter { it.lengthM >= 30.0 }.ifEmpty { skiEdges }

        for (e in skiEdges) {
            skiDist += e.lengthM
            if (e.eleDeltaM < 0.0) vertDrop += -e.eleDeltaM
            flatM += flatDistM(e, riderMode)
        }
        for (e in steepCandidates) {
            val rawPct = e.steep30Pct ?: max(e.avgGradePct, e.maxGradePct)
            val deg = Math.toDegrees(atan(max(0.0, rawPct) / 100.0))
            if (deg > steepestDeg) {
                steepestDeg = deg
                steepestName = e.name
                steepestEdgeId = e.id
            }
        }
        val avgDeg = if (skiDist > 1.0) Math.toDegrees(atan2(vertDrop, skiDist)) else 0.0
        val flatPct = if (skiDist > 1.0) ((flatM / skiDist) * 100.0).roundToInt().coerceIn(0, 100) else 0
        return RouteTerrainStats(
            verticalDropM = (vertDrop * 10.0).roundToInt() / 10.0,
            skiDistanceM = (skiDist * 10.0).roundToInt() / 10.0,
            avgGradeDeg = (avgDeg * 10.0).roundToInt() / 10.0,
            steepestDeg = (steepestDeg * 10.0).roundToInt() / 10.0,
            steepestName = steepestName,
            flatM = (flatM * 10.0).roundToInt() / 10.0,
            flatPct = flatPct,
            steepestEdgeId = steepestEdgeId,
        )
    }

    private fun buildProfileLegs(
        graph: ResortGraph,
        edges: List<GraphEdge>,
        steps: List<NavStep>,
        crowdLevel: CrowdLevel,
        riderMode: RiderMode,
    ): List<RouteProfileLeg> {
        val edgeToStep = HashMap<String, Int>()
        for (s in steps) {
            for (eid in s.edgeIds) edgeToStep[eid] = s.stepIndex
        }

        val legs = ArrayList<RouteProfileLeg>()
        var skiEdges = ArrayList<GraphEdge>()

        fun flushSkiLeg() {
            if (skiEdges.isEmpty()) return
            val first = skiEdges.first()
            val last = skiEdges.last()
            val rawEles = ArrayList<Double>()
            val rawGrades = ArrayList<Double>()
            val rawDists = ArrayList<Double>()
            var totalDist = 0.0
            var totalDur = 0.0

            for (e in skiEdges) {
                val edgeStartD = totalDist
                totalDist += e.lengthM
                totalDur += estimateEdgeSec(e, crowdLevel, riderMode)
                if (e.profDm.isNotEmpty() && e.profStepM != null && e.profStartEleM != null) {
                    var curEle = e.profStartEleM
                    if (rawEles.isEmpty()) {
                        rawEles.add(curEle)
                        rawDists.add(0.0)
                    }
                    val stM = max(1.0, e.profStepM)
                    val profTotal = stM * e.profDm.size
                    val dScale = if (profTotal > 1e-3) e.lengthM / profTotal else 1.0
                    for ((pIdx, dInt) in e.profDm.withIndex()) {
                        val deltaM = dInt / 10.0
                        curEle += deltaM
                        val downDeg = Math.toDegrees(atan2(-deltaM, stM))
                        rawEles.add(curEle)
                        rawGrades.add(downDeg)
                        rawDists.add(edgeStartD + (pIdx + 1) * stM * dScale)
                    }
                } else {
                    val sEle = graph.nodes[e.from]?.eleM ?: rawEles.lastOrNull() ?: 0.0
                    val eEle = graph.nodes[e.to]?.eleM ?: (sEle + e.eleDeltaM)
                    if (rawEles.isEmpty()) {
                        rawEles.add(sEle)
                        rawDists.add(0.0)
                    }
                    val downDeg = if (e.lengthM > 1.0) Math.toDegrees(atan2(sEle - eEle, e.lengthM)) else 0.0
                    rawEles.add(eEle)
                    rawGrades.add(downDeg)
                    rawDists.add(totalDist)
                }
            }

            // Downsample gracefully so each ski leg stays compact (<= 48 segments)
            val segCount = rawGrades.size
            val stride = max(1, (segCount + 47) / 48)
            val elesOut = ArrayList<Double>()
            val gradesOut = ArrayList<Double>()
            val sampleDistOut = ArrayList<Double>()
            elesOut.add(((rawEles.first() * 10.0).roundToInt()) / 10.0)
            sampleDistOut.add(0.0)
            var idx = 0
            while (idx < segCount) {
                val endIdx = min(segCount, idx + stride)
                var sumG = 0.0
                for (k in idx until endIdx) sumG += rawGrades[k]
                val avgG = sumG / max(1, endIdx - idx)
                elesOut.add(((rawEles[endIdx] * 10.0).roundToInt()) / 10.0)
                gradesOut.add(((avgG * 10.0).roundToInt()) / 10.0)
                sampleDistOut.add(((rawDists[endIdx] * 10.0).roundToInt()) / 10.0)
                idx = endIdx
            }
            val roundedDist = (totalDist * 10.0).roundToInt() / 10.0
            if (sampleDistOut.isNotEmpty()) {
                sampleDistOut[sampleDistOut.lastIndex] = roundedDist
            }

            val stepM = if (gradesOut.isNotEmpty()) totalDist / gradesOut.size else totalDist
            val firstMapped = skiEdges.firstOrNull { it.id in edgeToStep } ?: first
            val displayEdge = skiEdges.firstOrNull { it.kind != EdgeKind.CONNECTOR } ?: firstMapped
            legs.add(
                RouteProfileLeg(
                    kind = "ski",
                    name = displayEdge.name,
                    stepIndex = edgeToStep[firstMapped.id] ?: 0,
                    startEleM = elesOut.first(),
                    endEleM = elesOut.last(),
                    distanceM = roundedDist,
                    durationSec = (totalDur * 10.0).roundToInt() / 10.0,
                    stepM = (stepM * 10.0).roundToInt() / 10.0,
                    elevationsM = elesOut,
                    gradesDeg = gradesOut,
                    sampleDistM = sampleDistOut,
                )
            )
            skiEdges = ArrayList()
        }

        for (e in edges) {
            if (e.kind == EdgeKind.LIFT) {
                flushSkiLeg()
                val sEle = graph.nodes[e.from]?.eleM ?: 0.0
                val eEle = graph.nodes[e.to]?.eleM ?: (sEle + e.eleDeltaM)
                val roundedLiftDist = (e.lengthM * 10.0).roundToInt() / 10.0
                legs.add(
                    RouteProfileLeg(
                        kind = "lift",
                        name = e.name,
                        stepIndex = edgeToStep[e.id] ?: 0,
                        startEleM = (sEle * 10.0).roundToInt() / 10.0,
                        endEleM = (eEle * 10.0).roundToInt() / 10.0,
                        distanceM = roundedLiftDist,
                        durationSec = (estimateEdgeSec(e, crowdLevel, riderMode) * 10.0).roundToInt() / 10.0,
                        stepM = roundedLiftDist,
                        elevationsM = listOf((sEle * 10.0).roundToInt() / 10.0, (eEle * 10.0).roundToInt() / 10.0),
                        gradesDeg = emptyList(),
                        sampleDistM = listOf(0.0, roundedLiftDist),
                    )
                )
            } else {
                skiEdges.add(e)
            }
        }
        flushSkiLeg()
        return legs
    }

    private fun evaluateClosingWarning(
        graph: ResortGraph,
        edges: List<GraphEdge>,
        crowdLevel: CrowdLevel,
        riderMode: RiderMode,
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
            elapsedSec += estimateEdgeSec(e, crowdLevel, riderMode)
        }

        return worst ?: ClosingWarning(ClosingWarningLevel.NONE, null, null, null, closeStr, null, "")
    }

    private fun buildNavSteps(
        graph: ResortGraph,
        edges: List<GraphEdge>,
        startLabel: String,
        destLabel: String,
        crowdLevel: CrowdLevel,
        riderMode: RiderMode,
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
            val dur = grp.sumOf { estimateEdgeSec(it, crowdLevel, riderMode) }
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
                EdgeKind.WALK -> "${formatFeetOrMiles(dist)} walk"
                else -> {
                    val tags = ArrayList<String>()
                    first.difficulty?.let { tags.add(it.label) }
                    if (first.isVillageSide) tags.add("Village Side")
                    if (first.isBowl) tags.add("Bowl")
                    if (first.isGlade) tags.add("Glade")
                    tags.add(formatFeetOrMiles(dist))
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
