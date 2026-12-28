package org.ko6lvm.skinav.core

import org.ko6lvm.skinav.core.model.Difficulty
import org.ko6lvm.skinav.core.model.LiftType
import org.ko6lvm.skinav.core.pack.ResortPackLoader
import org.ko6lvm.skinav.core.routing.*
import org.ko6lvm.skinav.core.status.ManualOverride
import org.ko6lvm.skinav.core.status.StatusMerger
import java.io.File
import java.time.ZonedDateTime
import java.time.ZoneId
import kotlin.test.*

class BearValleyPackIntegrationTest {
    private val packDir = File("../app/src/main/assets/packs/bear-valley")
    private val graph = ResortPackLoader.load(
        File(packDir, "manifest.json").readText(),
        File(packDir, "graph.json").readText(),
    )
    private val laZone = ZoneId.of("America/Los_Angeles")
    private val wed11am = ZonedDateTime.of(2026, 12, 23, 11, 0, 0, 0, laZone).toInstant().toEpochMilli()
    private val wed1520 = ZonedDateTime.of(2026, 12, 23, 15, 20, 0, 0, laZone).toInstant().toEpochMilli()
    private val openStatus = StatusMerger.merge("America/Los_Angeles", null, emptyMap(), emptyMap(), wed11am)

    @Test
    fun loadsBearValleyManifestAndNineLifts() {
        assertEquals("bear-valley", graph.manifest.resortId)
        assertTrue(graph.manifest.isUpsideDown)
        assertEquals(9, graph.lifts.size)
        assertTrue(graph.trails.size >= 90)
        assertEquals(Difficulty.BLACK, graph.trails["bronco"]?.difficulty)
        assertEquals(Difficulty.BLACK, graph.trails["lower-snow-valley"]?.difficulty)
        assertEquals(Difficulty.BLACK, graph.trails["east-ridge"]?.difficulty)
        assertTrue(graph.trails["east-ridge"]!!.isVillageSide)
    }

    @Test
    fun routesGrizzlyBaseToDayLodgeWithoutVillageSide() {
        val grizzlyBase = graph.lifts.getValue("grizzly").baseNodeId
        val lodge = graph.manifest.primaryLodgePoiId
        val route = SkiRouter.findRoute(graph, grizzlyBase, lodge, RoutePreferences(), openStatus, wed11am)
        assertNotNull(route)
        assertFalse(route.usesVillageSide)
        assertTrue(route.liftCount >= 1)
        assertTrue(route.steps.any { it.title.contains("Grizzly") })
        assertEquals(ClosingWarningLevel.NONE, route.closingWarning.level)
    }

    @Test
    fun closingTimeGuardWarnsOnLateWednesdayReturn() {
        val polarBase = graph.lifts.getValue("polar-express").baseNodeId
        val lodge = graph.manifest.primaryLodgePoiId
        val route = SkiRouter.findRoute(graph, polarBase, lodge, RoutePreferences(), openStatus, wed1520)
        assertNotNull(route)
        assertTrue(route.closingWarning.level == ClosingWarningLevel.TIGHT || route.closingWarning.level == ClosingWarningLevel.MISSED)
        assertNotNull(route.closingWarning.liftName)
    }

    @Test
    fun blueDifficultyCapAndClosedLiftAvoidanceWork() {
        val lodge = graph.manifest.primaryLodgePoiId
        val polarBase = graph.lifts.getValue("polar-express").baseNodeId
        val blueRoute = SkiRouter.findRoute(
            graph, lodge, polarBase,
            RoutePreferences(maxDifficulty = Difficulty.BLUE),
            openStatus, wed11am,
        )
        assertNotNull(blueRoute)
        assertTrue((blueRoute.maxDifficulty?.rank ?: 0) <= Difficulty.BLUE.rank)

        val grizzlyClosed = StatusMerger.merge(
            "America/Los_Angeles", null,
            mapOf("grizzly" to ManualOverride(isOpen = false, setAtEpochMs = wed11am)),
            emptyMap(), wed11am,
        )
        val grizzlyBase = graph.lifts.getValue("grizzly").baseNodeId
        assertNull(SkiRouter.findRoute(graph, grizzlyBase, lodge, RoutePreferences(), grizzlyClosed, wed11am))
    }

    @Test
    fun villageSideExcludedByDefaultAndRoutableWhenAllowed() {
        val homeRun = graph.trails.values.first { it.name == "Home Run" }
        val lodge = graph.manifest.primaryLodgePoiId
        val blocked = SkiRouter.findRoute(
            graph, lodge, homeRun.bottomNodeId,
            RoutePreferences(allowVillageSide = false),
            openStatus, wed11am,
        )
        assertNull(blocked)

        val allowed = SkiRouter.findRoute(
            graph, lodge, homeRun.bottomNodeId,
            RoutePreferences(allowVillageSide = true),
            openStatus, wed11am,
        )
        assertNotNull(allowed)
        assertTrue(allowed.usesVillageSide)
    }

    @Test
    fun loadsTerrainParksAndRoutesFromLodge() {
        val parkIds = graph.terrainParks.keys
        assertTrue("park:cub-park" in parkIds)
        assertTrue("park:kodiak-park" in parkIds)
        assertTrue("park:rodeo-park" in parkIds)
        val lodge = graph.manifest.primaryLodgePoiId
        for (park in graph.terrainParks.values) {
            val route = SkiRouter.findRoute(graph, lodge, park.accessNodeId, RoutePreferences(), openStatus, wed11am)
            assertNotNull(route, "Expected route from Day Lodge to ${park.name}")
        }
    }

    @Test
    fun dayLodgeRoutesSkipTinyMagicCarpets() {
        val lodge = graph.manifest.primaryLodgePoiId
        val tinyLiftIds = graph.lifts.values
            .filter { it.type == LiftType.MAGIC_CARPET || it.verticalM < 15.0 }
            .map { it.id }
            .toSet()
        assertTrue("lil-cub" in tinyLiftIds)
        assertTrue("panda" in tinyLiftIds)

        val mainTargets = buildList {
            for (trail in graph.trails.values) add("trail:${trail.name}" to trail.topNodeId)
            for (park in graph.terrainParks.values) add("park:${park.name}" to park.accessNodeId)
            for (lift in graph.lifts.values) {
                if (lift.id in tinyLiftIds) continue
                add("lift-base:${lift.name}" to lift.baseNodeId)
                add("lift-top:${lift.name}" to lift.topNodeId)
            }
        }

        for (priority in RoutePriority.entries) {
            val prefs = RoutePreferences(priority = priority)
            for ((label, destNodeId) in mainTargets) {
                val route = SkiRouter.findRoute(graph, lodge, destNodeId, prefs, openStatus, wed11am) ?: continue
                val usedLifts = route.edgeIds.mapNotNull { graph.edgesById[it]?.liftId }
                val unwanted = usedLifts.filter { it in tinyLiftIds }
                assertTrue(
                    unwanted.isEmpty(),
                    "Expected $priority route from Day Lodge to $label to skip tiny lifts, got $unwanted",
                )
            }
        }

        val mustReach = listOf(
            "Rodeo" to graph.trails.getValue("rodeo").topNodeId,
            "Super Cub Base" to graph.lifts.getValue("super-cub").baseNodeId,
            "Super Cub Top" to graph.lifts.getValue("super-cub").topNodeId,
            "Koala Base" to graph.lifts.getValue("koala").baseNodeId,
            "Koala Top" to graph.lifts.getValue("koala").topNodeId,
            "Kodiak Park" to graph.terrainParks.getValue("park:kodiak-park").accessNodeId,
            "Rodeo Park" to graph.terrainParks.getValue("park:rodeo-park").accessNodeId,
        )
        for ((label, destNodeId) in mustReach) {
            val route = SkiRouter.findRoute(graph, lodge, destNodeId, RoutePreferences(), openStatus, wed11am)
            assertNotNull(route, "Expected route from Day Lodge to $label")
            val usedLifts = route.edgeIds.mapNotNull { graph.edgesById[it]?.liftId }
            assertTrue(usedLifts.none { it in tinyLiftIds }, "Unexpected tiny lift in route to $label: $usedLifts")
        }

        for (carpetId in listOf("lil-cub", "panda")) {
            val carpetTop = graph.lifts.getValue(carpetId).topNodeId
            val route = SkiRouter.findRoute(graph, lodge, carpetTop, RoutePreferences(), openStatus, wed11am)
            assertNotNull(route, "Expected explicit route to $carpetId top")
            val usedLifts = route.edgeIds.mapNotNull { graph.edgesById[it]?.liftId }
            assertTrue(carpetId in usedLifts, "Expected explicit route to $carpetId top to ride $carpetId, got $usedLifts")
        }
    }
}
