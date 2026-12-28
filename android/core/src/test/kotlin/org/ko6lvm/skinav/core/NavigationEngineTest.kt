package org.ko6lvm.skinav.core

import org.ko6lvm.skinav.core.nav.*
import org.ko6lvm.skinav.core.pack.ResortPackLoader
import org.ko6lvm.skinav.core.routing.RoutePreferences
import org.ko6lvm.skinav.core.routing.RouteViaStop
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

    @Test
    fun remainingDistanceDecreasesMonotonicallyAndDurationSmoothsWithinStep() {
        val grizzlyBase = graph.lifts.getValue("grizzly").baseNodeId
        val lodge = graph.manifest.primaryLodgePoiId
        val route = SkiRouter.findRoute(graph, grizzlyBase, lodge, RoutePreferences(), status, t0)
        assertNotNull(route)

        val engine = NavigationEngine(graph)
        engine.start(route, t0)
        val fixes = RouteSimulator.generateFixes(graph, route, t0, skiSpeedMps = 12.0, liftSpeedMps = 5.0)
        val updates = ArrayList<NavUpdate>()
        var arrivedUpdate: NavUpdate? = null
        for (fix in fixes) {
            val u = engine.update(fix, RoutePreferences(), status) ?: break
            if (u.motionState == NavMotionState.ARRIVED) {
                arrivedUpdate = u
                break
            }
            assertFalse(u.didReroute, "Expected simulator fixes to stay on route")
            updates.add(u)
        }

        assertTrue(updates.size >= 10, "Expected sufficient on-route updates")
        val distinctSteps = updates.map { it.currentStep.stepIndex }.distinct()
        assertTrue(distinctSteps.size >= 2, "Expected multi-step route, got $distinctSteps")

        for (i in 1 until updates.size) {
            assertTrue(
                updates[i].remainingDistanceM <= updates[i - 1].remainingDistanceM + 0.5,
                "remainingDistanceM increased at $i: ${updates[i - 1].remainingDistanceM} -> ${updates[i].remainingDistanceM}",
            )
        }
        assertTrue(
            updates.first().remainingDistanceM > updates.last().remainingDistanceM + 100.0,
            "Expected remainingDistanceM to decrease substantially along route",
        )

        val longestStepUpdates = updates
            .groupBy { it.currentStep.stepIndex }
            .values
            .maxByOrNull { it.size }
            .orEmpty()
        assertTrue(longestStepUpdates.size >= 5, "Expected at least 5 fixes in a single step")
        val distinctDurations = longestStepUpdates.map { it.remainingDurationSec }.distinct()
        assertTrue(distinctDurations.size >= 3, "Expected smooth decreasing remainingDurationSec within a step")
        for (i in 1 until longestStepUpdates.size) {
            assertTrue(
                longestStepUpdates[i].remainingDurationSec <= longestStepUpdates[i - 1].remainingDurationSec + 0.2,
                "remainingDurationSec increased within step at $i: ${longestStepUpdates[i - 1].remainingDurationSec} -> ${longestStepUpdates[i].remainingDurationSec}",
            )
        }
        assertTrue(
            longestStepUpdates.first().remainingDurationSec > longestStepUpdates.last().remainingDurationSec + 5.0,
            "Expected remainingDurationSec to decrease meaningfully within a step",
        )

        assertNotNull(arrivedUpdate, "Expected arrival update")
        assertEquals(0.0, arrivedUpdate.remainingDistanceM)
        assertEquals(0.0, arrivedUpdate.remainingDurationSec)
    }

    @Test
    fun navClockComputesWeekdayAndWeekendClosingInfo() {
        val wedEpochMs = ZonedDateTime.of(2026, 12, 23, 14, 0, 0, 0, laZone).toInstant().toEpochMilli()
        val weekdayInfo = NavClock.computeClosingInfo(graph.manifest, remainingDurationSec = 1800.0, nowEpochMs = wedEpochMs)
        assertEquals("14:30", weekdayInfo.arrivalLocal)
        assertEquals("15:30", weekdayInfo.closeTimeLocal)
        assertEquals(60, weekdayInfo.minutesUntilClose)

        val satEpochMs = ZonedDateTime.of(2026, 12, 26, 15, 15, 0, 0, laZone).toInstant().toEpochMilli()
        val weekendInfo = NavClock.computeClosingInfo(graph.manifest, remainingDurationSec = 900.0, nowEpochMs = satEpochMs)
        assertEquals("15:30", weekendInfo.arrivalLocal)
        assertEquals("16:00", weekendInfo.closeTimeLocal)
        assertEquals(30, weekendInfo.minutesUntilClose)

        val sunEpochMs = ZonedDateTime.of(2026, 12, 27, 15, 50, 0, 0, laZone).toInstant().toEpochMilli()
        val afterCloseInfo = NavClock.computeClosingInfo(graph.manifest, remainingDurationSec = 1200.0, nowEpochMs = sunEpochMs)
        assertEquals("16:10", afterCloseInfo.arrivalLocal)
        assertEquals("16:00", afterCloseInfo.closeTimeLocal)
        assertEquals(-10, afterCloseInfo.minutesUntilClose)
    }

    @Test
    fun loopingViaRouteGatesArrivalUntilTrailCompletesAndVoiceUsesFeet() {
        val lodge = graph.manifest.primaryLodgePoiId
        val cubMeadow = graph.trails.getValue("cub-meadow")
        val via = RouteViaStop(nodeId = cubMeadow.topNodeId, label = cubMeadow.name, trailId = cubMeadow.id)
        val route = SkiRouter.findRouteWithVia(graph, lodge, via, lodge, RoutePreferences(), status, t0)
        assertNotNull(route, "Expected looping Day Lodge -> via Cub Meadow -> Day Lodge route")
        assertTrue(route.totalDistanceM > 150.0)

        val engine = NavigationEngine(graph)
        engine.start(route, t0)
        val startPt = graph.nodes.getValue(lodge).point
        val earlyUpdate = engine.update(
            GpsFix(startPt.lat, startPt.lon, 2370.0, 2.0, 180.0, 5f, t0),
            RoutePreferences(),
            status,
        )
        assertNotNull(earlyUpdate)
        assertNotEquals(NavMotionState.ARRIVED, earlyUpdate.motionState, "Looping route must not arrive at t=0")
        assertNull(earlyUpdate.completedRecord)
        assertFalse(engine.isViaPassed())

        val fixes = RouteSimulator.generateFixes(graph, route, t0, skiSpeedMps = 10.0, liftSpeedMps = 5.0)
        var arrived: NavigatedRunRecord? = null
        val cues = ArrayList<String>()
        for (fix in fixes) {
            val u = engine.update(fix, RoutePreferences(), status) ?: break
            u.voiceCue?.text?.let { cues.add(it) }
            if (u.completedRecord != null) {
                arrived = u.completedRecord
                break
            }
        }
        assertNotNull(arrived, "Expected looping route to arrive after completing via trail")
        assertTrue(arrived.completed)
        for (cue in cues) {
            assertFalse(cue.contains("meter", ignoreCase = true), "Expected imperial feet in voice cue: $cue")
            if (cue.startsWith("In ")) {
                assertTrue(cue.contains(" feet,"), "Expected feet pre-alert format: $cue")
            }
        }
    }

    @Test
    fun skiingPreAlertVoiceCueUsesFeetBuckets() {
        val summit = "poi:mokelumne-summit"
        val lodge = graph.manifest.primaryLodgePoiId
        val route = SkiRouter.findRoute(graph, summit, lodge, RoutePreferences(), status, t0)!!
        val engine = NavigationEngine(graph)
        engine.start(route, t0)
        val fixes = RouteSimulator.generateFixes(graph, route, t0, skiSpeedMps = 10.0, liftSpeedMps = 5.0)
        val preAlerts = ArrayList<String>()
        for (fix in fixes) {
            val u = engine.update(fix, RoutePreferences(), status) ?: break
            val txt = u.voiceCue?.text
            if (txt != null && txt.startsWith("In ")) {
                preAlerts.add(txt)
            }
            if (u.completedRecord != null) break
        }
        assertTrue(preAlerts.isNotEmpty(), "Expected at least one pre-alert voice cue on summit->lodge run")
        assertTrue(preAlerts.all { Regex("""^In \d+ feet, """).containsMatchIn(it) }, "Unexpected cue format: $preAlerts")
    }
}
