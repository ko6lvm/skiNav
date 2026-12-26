package org.ko6lvm.skinav.core

import org.ko6lvm.skinav.core.model.EdgeKind
import org.ko6lvm.skinav.core.model.LatLon
import org.ko6lvm.skinav.core.pack.ResortPackLoader
import org.ko6lvm.skinav.core.routing.RouteGeometry
import org.ko6lvm.skinav.core.routing.RoutePreferences
import org.ko6lvm.skinav.core.routing.SkiRouter
import org.ko6lvm.skinav.core.status.StatusMerger
import java.io.File
import java.time.ZoneId
import java.time.ZonedDateTime
import kotlin.test.*

class RouteGeometryTest {
    private val packDir = File("../app/src/main/assets/packs/bear-valley")
    private val graph = ResortPackLoader.load(
        File(packDir, "manifest.json").readText(),
        File(packDir, "graph.json").readText(),
    )
    private val wed11am = ZonedDateTime.of(2026, 12, 23, 11, 0, 0, 0, ZoneId.of("America/Los_Angeles"))
        .toInstant().toEpochMilli()
    private val openStatus = StatusMerger.merge("America/Los_Angeles", null, emptyMap(), emptyMap(), wed11am)

    @Test
    fun splitSegmentsMarksLiftLegsSeparately() {
        val polarBase = graph.lifts.getValue("polar-express").baseNodeId
        val lodge = graph.manifest.primaryLodgePoiId
        val route = SkiRouter.findRoute(graph, polarBase, lodge, RoutePreferences(), openStatus, wed11am)
        assertNotNull(route)

        val segs = RouteGeometry.splitSegments(graph, route)
        assertTrue(segs.isNotEmpty())
        val liftSegs = segs.filter { it.isLift }
        val skiSegs = segs.filter { !it.isLift }
        assertTrue(liftSegs.isNotEmpty(), "Expected at least one lift segment")
        assertTrue(skiSegs.isNotEmpty(), "Expected at least one non-lift segment")
        assertTrue(liftSegs.all { it.kind == EdgeKind.LIFT && it.coords.size >= 2 })
        assertTrue(skiSegs.all { it.kind != EdgeKind.LIFT && it.coords.size >= 2 })
    }

    @Test
    fun computePaddedBoundsHandlesNormalAndSinglePoint() {
        val single = RouteGeometry.computePaddedBounds(listOf(LatLon(38.49, -120.04)))
        assertNotNull(single)
        assertTrue(single.north - single.south >= 0.00249)
        assertTrue(single.east - single.west >= 0.00249)

        val multi = RouteGeometry.computePaddedBounds(
            listOf(LatLon(38.48, -120.06), LatLon(38.50, -120.04))
        )
        assertNotNull(multi)
        assertTrue(multi.south < 38.48 && multi.north > 38.50)
        assertTrue(multi.west < -120.06 && multi.east > -120.04)
        assertNull(RouteGeometry.computePaddedBounds(emptyList()))
    }
}
