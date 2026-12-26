package org.ko6lvm.skinav.core.sim

import org.ko6lvm.skinav.core.model.EdgeKind
import org.ko6lvm.skinav.core.model.GeoMath
import org.ko6lvm.skinav.core.model.LatLon
import org.ko6lvm.skinav.core.model.ResortGraph
import org.ko6lvm.skinav.core.nav.GpsFix
import org.ko6lvm.skinav.core.routing.SkiRoute
import kotlin.math.ceil
import kotlin.math.max

object RouteSimulator {
    /**
     * Generate realistic 1 Hz GPS fixes along a SkiRoute for unit tests & debug-build desk simulation.
     */
    fun generateFixes(
        graph: ResortGraph,
        route: SkiRoute,
        startEpochMs: Long,
        skiSpeedMps: Double = 10.0,
        liftSpeedMps: Double = 4.0,
    ): List<GpsFix> {
        val fixes = ArrayList<GpsFix>()
        var tMs = startEpochMs

        for (eid in route.edgeIds) {
            val edge = graph.edgesById[eid] ?: continue
            val fromEle = graph.nodes[edge.from]?.eleM ?: 2350.0
            val toEle = graph.nodes[edge.to]?.eleM ?: fromEle
            val speed = if (edge.kind == EdgeKind.LIFT) liftSpeedMps else skiSpeedMps

            for (i in 0 until edge.coords.size - 1) {
                val a = edge.coords[i]
                val b = edge.coords[i + 1]
                val segLen = GeoMath.haversineM(a, b)
                val segSteps = max(1, ceil(segLen / speed).toInt())
                val brg = GeoMath.bearingDeg(a, b)
                for (s in 0 until segSteps) {
                    val f = s.toDouble() / segSteps
                    val overallFrac = (i + f) / max(1, edge.coords.size - 1)
                    val ele = fromEle + (toEle - fromEle) * overallFrac
                    fixes.add(
                        GpsFix(
                            lat = a.lat + (b.lat - a.lat) * f,
                            lon = a.lon + (b.lon - a.lon) * f,
                            eleM = ele,
                            speedMps = speed,
                            bearingDeg = brg,
                            accuracyM = 5.0f,
                            timestampMs = tMs,
                        )
                    )
                    tMs += 1_000L
                }
            }
        }

        val endNode = graph.nodes[route.destinationNodeId]
        if (endNode != null) {
            fixes.add(
                GpsFix(
                    lat = endNode.lat,
                    lon = endNode.lon,
                    eleM = endNode.eleM,
                    speedMps = 0.0,
                    bearingDeg = 0.0,
                    accuracyM = 5.0f,
                    timestampMs = tMs,
                )
            )
        }
        return fixes
    }

    /** Offset a LatLon ~meters east (for off-route simulation tests). */
    fun offsetEast(pt: LatLon, meters: Double): LatLon {
        val dLon = meters / (111320.0 * kotlin.math.cos(Math.toRadians(pt.lat)))
        return LatLon(pt.lat, pt.lon + dLon)
    }
}
