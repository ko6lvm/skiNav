package org.ko6lvm.skinav.core.model

import kotlin.math.*

data class LatLon(val lat: Double, val lon: Double)

enum class Difficulty(val wire: String, val rank: Int, val label: String) {
    GREEN("green", 1, "Easy"),
    BLUE("blue", 2, "Intermediate"),
    BLACK("black", 3, "Advanced"),
    DOUBLE_BLACK("double_black", 4, "Expert");

    companion object {
        fun fromWire(value: String?): Difficulty = when (value?.lowercase()) {
            "green", "easy", "novice" -> GREEN
            "blue", "intermediate" -> BLUE
            "black", "advanced" -> BLACK
            "double_black", "double black", "expert" -> DOUBLE_BLACK
            else -> BLUE
        }
    }
}

enum class EdgeKind(val wire: String) {
    TRAIL("trail"),
    BOWL_CONNECTOR("bowl_connector"),
    LIFT("lift"),
    CONNECTOR("connector"),
    WALK("walk");

    companion object {
        fun fromWire(value: String): EdgeKind =
            entries.firstOrNull { it.wire == value } ?: CONNECTOR
    }
}

enum class LiftType(val wire: String, val label: String) {
    DETACHABLE_CHAIR("detachable_chair", "High-Speed Chair"),
    FIXED_CHAIR("fixed_chair", "Fixed-Grip Chair"),
    MAGIC_CARPET("magic_carpet", "Surface Carpet"),
    GONDOLA("gondola", "Gondola"),
    SURFACE_LIFT("surface_lift", "Surface Lift");

    companion object {
        fun fromWire(value: String?): LiftType =
            entries.firstOrNull { it.wire == value } ?: FIXED_CHAIR
    }
}

enum class PoiCategory(val wire: String, val label: String) {
    LODGE("lodge", "Lodge"),
    PARKING("parking", "Parking"),
    SHUTTLE("shuttle", "Shuttle"),
    RESTROOM("restroom", "Restrooms"),
    PATROL("patrol", "Patrol"),
    FOOD("food", "Food"),
    SUMMIT("summit", "Summit"),
    OTHER("other", "Point");

    companion object {
        fun fromWire(value: String?): PoiCategory =
            entries.firstOrNull { it.wire == value } ?: OTHER
    }
}

data class BoundingBox(
    val south: Double,
    val west: Double,
    val north: Double,
    val east: Double,
) {
    fun contains(lat: Double, lon: Double, padDeg: Double = 0.0): Boolean =
        lat in (south - padDeg)..(north + padDeg) && lon in (west - padDeg)..(east + padDeg)
}

data class OperatingHours(
    val openLocal: String,
    val weekdayCloseLocal: String,
    val weekendCloseLocal: String,
    val closingWarnBufferMin: Int,
)

data class ResortManifest(
    val schemaVersion: Int,
    val packVersion: String,
    val resortId: String,
    val name: String,
    val shortName: String,
    val timezone: String,
    val icecoastSlug: String,
    val isUpsideDown: Boolean,
    val primaryLodgePoiId: String,
    val defaultHours: OperatingHours,
    val bbox: BoundingBox,
)

data class GraphNode(
    val id: String,
    val lat: Double,
    val lon: Double,
    val eleM: Double,
    val label: String? = null,
) {
    val point: LatLon get() = LatLon(lat, lon)
}

data class ElevationProfile(
    val stepM: Double,
    val startEleM: Double,
    val dm: List<Int>,
)

data class GraphEdge(
    val id: String,
    val from: String,
    val to: String,
    val kind: EdgeKind,
    val name: String,
    val lengthM: Double,
    val eleDeltaM: Double,
    val avgGradePct: Double,
    val maxGradePct: Double,
    val coords: List<LatLon>,
    val difficulty: Difficulty? = null,
    val trailId: String? = null,
    val liftId: String? = null,
    val statusKey: String? = null,
    val durationSec: Double? = null,
    val isVillageSide: Boolean = false,
    val isBowl: Boolean = false,
    val isGlade: Boolean = false,
    val isMogul: Boolean = false,
    val gradeReliable: Boolean = lengthM >= 20.0,
    val steep30Pct: Double? = null,
    val flatSkiM: Double? = null,
    val flatBoardM: Double? = null,
    val isCatTrack: Boolean = false,
    val isNarrow: Boolean = false,
    val skillRank: Double? = null,
    val note: String? = null,
    val profStepM: Double? = null,
    val profStartEleM: Double? = null,
    val profDm: List<Int> = emptyList(),
)

data class LiftInfo(
    val id: String,
    val name: String,
    val statusKey: String,
    val type: LiftType,
    val occupancy: Int,
    val speedMps: Double,
    val durationSec: Double,
    val lengthM: Double,
    val verticalM: Double,
    val baseNodeId: String,
    val topNodeId: String,
    val baseEleM: Double,
    val topEleM: Double,
    val zone: String?,
)

data class TrailInfo(
    val id: String,
    val name: String,
    val statusKey: String,
    val difficulty: Difficulty,
    val isVillageSide: Boolean,
    val isBowl: Boolean,
    val isGlade: Boolean,
    val isMogul: Boolean,
    val topNodeId: String,
    val bottomNodeId: String,
    val topEleM: Double,
    val bottomEleM: Double,
    val lengthM: Double,
    val zone: String?,
    val isCatTrack: Boolean = false,
    val isNarrow: Boolean = false,
    val skillRank: Double? = null,
    val note: String? = null,
    val avgGradeDeg: Double = 0.0,
    val maxGradeDeg: Double = 0.0,
    val flatSkiM: Double = 0.0,
    val flatBoardM: Double = 0.0,
    val profile: ElevationProfile? = null,
)

data class PoiInfo(
    val id: String,
    val name: String,
    val category: PoiCategory,
    val nodeId: String,
    val lat: Double,
    val lon: Double,
    val eleM: Double,
    val description: String,
)

data class TerrainParkInfo(
    val id: String,
    val name: String,
    val difficulty: Difficulty,
    val accessNodeId: String,
    val lat: Double,
    val lon: Double,
    val eleM: Double,
    val description: String,
)

class ResortGraph(
    val manifest: ResortManifest,
    val nodes: Map<String, GraphNode>,
    val edges: List<GraphEdge>,
    val lifts: Map<String, LiftInfo>,
    val trails: Map<String, TrailInfo>,
    val pois: Map<String, PoiInfo>,
    val terrainParks: Map<String, TerrainParkInfo> = emptyMap(),
) {
    val edgesById: Map<String, GraphEdge> = edges.associateBy { it.id }
    val outgoing: Map<String, List<GraphEdge>> = edges.groupBy { it.from }
    val incoming: Map<String, List<GraphEdge>> = edges.groupBy { it.to }
    val liftEdges: List<GraphEdge> = edges.filter { it.kind == EdgeKind.LIFT }

    fun nodeLabel(nodeId: String): String {
        val node = nodes[nodeId] ?: return nodeId
        if (!node.label.isNullOrBlank()) return node.label
        pois[nodeId]?.let { return it.name }
        val liftAtTop = lifts.values.firstOrNull { it.topNodeId == nodeId }
        if (liftAtTop != null) return "${liftAtTop.name} Top"
        val liftAtBase = lifts.values.firstOrNull { it.baseNodeId == nodeId }
        if (liftAtBase != null) return "${liftAtBase.name} Base"
        val trailTop = trails.values.firstOrNull { it.topNodeId == nodeId }
        if (trailTop != null) return "Top of ${trailTop.name}"
        val trailBot = trails.values.firstOrNull { it.bottomNodeId == nodeId }
        if (trailBot != null) return "Bottom of ${trailBot.name}"
        return "Mountain Junction"
    }

    fun nearestNode(lat: Double, lon: Double, maxDistanceM: Double = Double.POSITIVE_INFINITY): Pair<GraphNode, Double>? {
        var best: GraphNode? = null
        var bestD = maxDistanceM
        for (n in nodes.values) {
            val d = GeoMath.haversineM(lat, lon, n.lat, n.lon)
            if (d < bestD) {
                bestD = d
                best = n
            }
        }
        return best?.let { it to bestD }
    }
}

object GeoMath {
    private const val EARTH_RADIUS_M = 6371000.0

    fun haversineM(lat1: Double, lon1: Double, lat2: Double, lon2: Double): Double {
        val p1 = Math.toRadians(lat1)
        val p2 = Math.toRadians(lat2)
        val dp = Math.toRadians(lat2 - lat1)
        val dl = Math.toRadians(lon2 - lon1)
        val a = sin(dp / 2.0).pow(2) + cos(p1) * cos(p2) * sin(dl / 2.0).pow(2)
        return 2.0 * EARTH_RADIUS_M * asin(min(1.0, sqrt(a)))
    }

    fun haversineM(a: LatLon, b: LatLon): Double = haversineM(a.lat, a.lon, b.lat, b.lon)

    fun bearingDeg(a: LatLon, b: LatLon): Double {
        val p1 = Math.toRadians(a.lat)
        val p2 = Math.toRadians(b.lat)
        val dl = Math.toRadians(b.lon - a.lon)
        val y = sin(dl) * cos(p2)
        val x = cos(p1) * sin(p2) - sin(p1) * cos(p2) * cos(dl)
        return (Math.toDegrees(atan2(y, x)) + 360.0) % 360.0
    }

    /** Signed angle from bearingA to bearingB in (-180, +180]. Positive = right turn. */
    fun signedAngleDiffDeg(bearingA: Double, bearingB: Double): Double {
        var diff = (bearingB - bearingA) % 360.0
        if (diff > 180.0) diff -= 360.0
        if (diff <= -180.0) diff += 360.0
        return diff
    }

    fun absAngleDiffDeg(bearingA: Double, bearingB: Double): Double =
        abs(signedAngleDiffDeg(bearingA, bearingB))

    data class PolylineProjection(
        val distanceM: Double,
        val alongM: Double,
        val totalLengthM: Double,
        val nearestPoint: LatLon,
        val segmentBearingDeg: Double,
    )

    fun projectToPolyline(point: LatLon, line: List<LatLon>): PolylineProjection {
        if (line.isEmpty()) {
            return PolylineProjection(Double.POSITIVE_INFINITY, 0.0, 0.0, point, 0.0)
        }
        if (line.size == 1) {
            return PolylineProjection(haversineM(point, line[0]), 0.0, 0.0, line[0], 0.0)
        }
        val refLat = point.lat
        val mx = 111320.0 * cos(Math.toRadians(refLat))
        val my = 110540.0
        fun toX(p: LatLon) = (p.lon - point.lon) * mx
        fun toY(p: LatLon) = (p.lat - point.lat) * my

        var bestDist = Double.POSITIVE_INFINITY
        var bestAlong = 0.0
        var bestPt = line[0]
        var bestBearing = 0.0
        var accum = 0.0

        for (i in 0 until line.size - 1) {
            val a = line[i]
            val b = line[i + 1]
            val segLen = haversineM(a, b)
            val ax = toX(a)
            val ay = toY(a)
            val bx = toX(b)
            val by = toY(b)
            val dx = bx - ax
            val dy = by - ay
            val l2 = dx * dx + dy * dy
            val t = if (l2 < 1e-9) 0.0 else ((-ax * dx - ay * dy) / l2).coerceIn(0.0, 1.0)
            val px = ax + t * dx
            val py = ay + t * dy
            val d = hypot(px, py)
            if (d < bestDist) {
                bestDist = d
                bestAlong = accum + t * segLen
                bestPt = LatLon(a.lat + t * (b.lat - a.lat), a.lon + t * (b.lon - a.lon))
                bestBearing = bearingDeg(a, b)
            }
            accum += segLen
        }
        return PolylineProjection(bestDist, bestAlong, accum, bestPt, bestBearing)
    }
}
