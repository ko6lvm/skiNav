package org.ko6lvm.skinav.core.routing

import org.ko6lvm.skinav.core.model.EdgeKind
import org.ko6lvm.skinav.core.model.GeoMath
import org.ko6lvm.skinav.core.model.LatLon
import org.ko6lvm.skinav.core.model.ResortGraph
import kotlin.math.max

data class RouteSegment(
    val isLift: Boolean,
    val kind: EdgeKind,
    val name: String,
    val coords: List<LatLon>,
)

data class GeoBounds(
    val south: Double,
    val west: Double,
    val north: Double,
    val east: Double,
)

object RouteGeometry {
    /**
     * Splits a [SkiRoute] into lift segments (rendered red) and coalesced non-lift
     * ski/walk/connector segments (rendered Iris).
     */
    fun splitSegments(graph: ResortGraph, route: SkiRoute): List<RouteSegment> {
        val segments = ArrayList<RouteSegment>()
        if (route.edgeIds.isEmpty()) {
            if (route.polyline.size >= 2) {
                segments.add(
                    RouteSegment(
                        isLift = false,
                        kind = EdgeKind.TRAIL,
                        name = route.destinationLabel,
                        coords = route.polyline,
                    )
                )
            }
            return segments
        }

        var currentCoords: ArrayList<LatLon>? = null
        var currentKind: EdgeKind = EdgeKind.TRAIL
        var currentName: String = ""

        fun flushNonLift() {
            val pts = currentCoords ?: return
            if (pts.size >= 2) {
                segments.add(
                    RouteSegment(
                        isLift = false,
                        kind = currentKind,
                        name = currentName,
                        coords = pts.toList(),
                    )
                )
            }
            currentCoords = null
        }

        for (eid in route.edgeIds) {
            val edge = graph.edgesById[eid] ?: continue
            if (edge.coords.size < 2) continue
            if (edge.kind == EdgeKind.LIFT) {
                flushNonLift()
                segments.add(
                    RouteSegment(
                        isLift = true,
                        kind = EdgeKind.LIFT,
                        name = edge.name,
                        coords = edge.coords,
                    )
                )
            } else {
                val target = currentCoords
                if (target == null) {
                    currentCoords = ArrayList(edge.coords)
                    currentKind = edge.kind
                    currentName = edge.name
                } else {
                    for (pt in edge.coords) {
                        if (target.lastOrNull() != pt) {
                            target.add(pt)
                        }
                    }
                }
            }
        }
        flushNonLift()

        if (segments.isEmpty() && route.polyline.size >= 2) {
            segments.add(
                RouteSegment(
                    isLift = false,
                    kind = EdgeKind.TRAIL,
                    name = route.destinationLabel,
                    coords = route.polyline,
                )
            )
        }
        return segments
    }

    /**
     * Computes padded geographic bounds for camera framing, ensuring a minimum span
     * so single-point or very short routes do not over-zoom.
     */
    fun computePaddedBounds(
        points: List<LatLon>,
        minSpanDeg: Double = 0.0025,
        padFraction: Double = 0.14,
    ): GeoBounds? {
        if (points.isEmpty()) return null
        var south = Double.POSITIVE_INFINITY
        var north = Double.NEGATIVE_INFINITY
        var west = Double.POSITIVE_INFINITY
        var east = Double.NEGATIVE_INFINITY
        for (p in points) {
            if (p.lat < south) south = p.lat
            if (p.lat > north) north = p.lat
            if (p.lon < west) west = p.lon
            if (p.lon > east) east = p.lon
        }
        val rawLatSpan = max(0.0, north - south)
        val rawLonSpan = max(0.0, east - west)
        val padLat = rawLatSpan * padFraction
        val padLon = rawLonSpan * padFraction
        south -= padLat
        north += padLat
        west -= padLon
        east += padLon

        val curLatSpan = north - south
        if (curLatSpan < minSpanDeg) {
            val midLat = 0.5 * (south + north)
            val half = 0.5 * minSpanDeg
            south = midLat - half
            north = midLat + half
        }
        val curLonSpan = east - west
        if (curLonSpan < minSpanDeg) {
            val midLon = 0.5 * (west + east)
            val half = 0.5 * minSpanDeg
            west = midLon - half
            east = midLon + half
        }
        return GeoBounds(south = south, west = west, north = north, east = east)
    }

    /**
     * Picks the point along [altPolyline] farthest from [selectedPolyline] so alternate
     * route labels sit on the diverging corridor instead of overlapping the active route.
     */
    fun buildAltLabelAnchor(
        selectedPolyline: List<LatLon>,
        altPolyline: List<LatLon>,
    ): LatLon? {
        if (altPolyline.isEmpty()) return null
        if (altPolyline.size <= 2 || selectedPolyline.isEmpty()) {
            return altPolyline[altPolyline.size / 2]
        }
        var bestPt = altPolyline[altPolyline.size / 2]
        var bestDist = -1.0
        for (i in 1 until altPolyline.lastIndex) {
            val pt = altPolyline[i]
            val d = GeoMath.projectToPolyline(pt, selectedPolyline).distanceM
            if (d > bestDist) {
                bestDist = d
                bestPt = pt
            }
        }
        return bestPt
    }
}
