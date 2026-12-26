package org.ko6lvm.skinav.core

import org.ko6lvm.skinav.core.nav.*
import org.ko6lvm.skinav.core.pack.ResortPackLoader
import org.ko6lvm.skinav.core.routing.RoutePreferences
import org.ko6lvm.skinav.core.routing.SkiRouter
import org.ko6lvm.skinav.core.sim.RouteSimulator
import org.ko6lvm.skinav.core.status.StatusMerger
import java.io.File
import java.time.ZoneId
import java.time.ZonedDateTime
import kotlin.test.*

class NavigationEngineTest {
    private val packDir = File("../app/src/main/assets/packs/bear-valley")
    private val graph = ResortPackLoader.load(
        File(packDir, "manifest.json").readText(),
        File(packDir, "graph.json").readText(),
    )
    private val laZone = ZoneId.of("America/Los_Angeles")
    private val t0 = ZonedDateTime.of(2026, 12, 23, 11, 0, 0, 0, laZone).toInstant().toEpochMilli()
    private val status = StatusMerger.merge("America/Los_Angeles", null, emptyMap(), emptyMap(), t0)

    @Test
    fun simulatedGrizzlyToLodgeDetectsLiftAndRecordsArrival() {
        val grizzlyBase = graph.lifts.getValue("grizzly").baseNodeId
        val lodge = graph.manifest.primaryLodgePoiId
        val route = SkiRouter.findRoute(graph, grizzlyBase, lodge, RoutePreferences(), status, t0)
        assertNotNull(route)

        val engine = NavigationEngine(graph)
        engine.start(route, t0)
        val fixes = RouteSimulator.generateFixes(graph, route, t0, skiSpeedMps = 12.0, liftSpeedMps = 5.0)
        var sawLift = false
        var arrived: NavigatedRunRecord? = null
        for (fix in fixes) {
            val u = engine.update(fix, RoutePreferences(), status) ?: break
            if (u.motionState == NavMotionState.RIDING_LIFT) {
                sawLift = true
                assertTrue(u.useLowPowerGps)
                assertEquals("grizzly", u.activeLiftId)
            }
            if (u.completedRecord != null) {
                arrived = u.completedRecord
            }
        }
        assertTrue(sawLift, "Expected smart lift-ride detection during Grizzly ride")
        assertNotNull(arrived, "Expected NavigatedRunRecord on arrival")
        assertTrue(arrived.completed)
        assertEquals(route.destinationLabel, arrived.destinationLabel)
    }

    @Test
    fun offRouteReroutesOnlyAfterFiveSeconds() {
        val lodge = graph.manifest.primaryLodgePoiId
        val polarBase = graph.lifts.getValue("polar-express").baseNodeId
        val route = SkiRouter.findRoute(graph, lodge, polarBase, RoutePreferences(), status, t0)!!
        val engine = NavigationEngine(graph)
        engine.start(route, t0)

        val mid = route.polyline[route.polyline.size / 2]
        val off = RouteSimulator.offsetEast(mid, 120.0)

        val u0 = engine.update(GpsFix(off.lat, off.lon, 2350.0, 5.0, 180.0, 5f, t0), RoutePreferences(), status)!!
        assertEquals(NavMotionState.OFF_ROUTE_PENDING, u0.motionState)
        assertFalse(u0.didReroute)

        val u3 = engine.update(GpsFix(off.lat, off.lon, 2350.0, 5.0, 180.0, 5f, t0 + 3_000L), RoutePreferences(), status)!!
        assertEquals(NavMotionState.OFF_ROUTE_PENDING, u3.motionState)
        assertFalse(u3.didReroute)

        val u6 = engine.update(GpsFix(off.lat, off.lon, 2350.0, 5.0, 180.0, 5f, t0 + 6_000L), RoutePreferences(), status)!!
        assertTrue(u6.didReroute || u6.motionState != NavMotionState.OFF_ROUTE_PENDING)
    }

    @Test
    fun smartDefaultStartPrefersActiveLiftTopOrDayLodgeOffMountain() {
        val liftTop = SkiRouter.resolveDefaultStart(graph, null, activeLiftId = "mokelumne-express")
        assertEquals(graph.lifts.getValue("mokelumne-express").topNodeId, liftTop)

        val offMtn = SkiRouter.resolveDefaultStart(graph, org.ko6lvm.skinav.core.model.LatLon(37.7749, -122.4194), null)
        assertEquals(graph.manifest.primaryLodgePoiId, offMtn)
    }
}
