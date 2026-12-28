package org.ko6lvm.skinav.core

import org.json.JSONObject
import org.ko6lvm.skinav.core.model.Difficulty
import org.ko6lvm.skinav.core.model.LiftType
import org.ko6lvm.skinav.core.pack.ResortPackLoader
import org.ko6lvm.skinav.core.routing.*
import org.ko6lvm.skinav.core.status.ManualOverride
import org.ko6lvm.skinav.core.status.RemoteStatusSnapshot
import org.ko6lvm.skinav.core.status.RemoteTrailStatus
import org.ko6lvm.skinav.core.status.OperatingStatus
import org.ko6lvm.skinav.core.status.StatusFreshness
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

    @Test
    fun goldenRoutingFixtureMatchesKotlinRouterBitForBit() {
        val goldenFile = File("../../tools/routing_golden.json")
        assertTrue(goldenFile.isFile, "Missing golden fixture: ${goldenFile.absolutePath}")
        val root = JSONObject(goldenFile.readText())
        val cases = root.getJSONArray("cases")
        for (i in 0 until cases.length()) {
            val c = cases.getJSONObject(i)
            val name = c.getString("name")
            val prefsObj = c.getJSONObject("prefs")
            val prefs = RoutePreferences(
                maxDifficulty = Difficulty.fromWire(prefsObj.getString("maxDifficulty")),
                allowVillageSide = prefsObj.optBoolean("allowVillageSide", false),
                priority = RoutePriority.valueOf(prefsObj.getString("priority")),
                crowdLevel = CrowdLevel.valueOf(prefsObj.getString("crowdLevel")),
                riderMode = RiderMode.valueOf(prefsObj.optString("riderMode", "SKI")),
            )
            val status = if (c.has("status") && !c.isNull("status")) {
                val stObj = c.getJSONObject("status")
                val gArr = stObj.getJSONArray("groomedTrails")
                val gMap = HashMap<String, RemoteTrailStatus>()
                for (j in 0 until gArr.length()) {
                    gMap[gArr.getString(j)] = RemoteTrailStatus(OperatingStatus.OPEN, groomed = true)
                }
                val snap = RemoteStatusSnapshot("bear-valley", "test", wed11am, wed11am, emptyMap(), gMap)
                StatusMerger.merge("America/Los_Angeles", snap, emptyMap(), emptyMap(), wed11am)
            } else {
                openStatus
            }
            val start = c.getString("start")
            val dest = c.getString("dest")
            val expectedIdsArr = c.getJSONArray("expectedEdgeIds")
            val expectedEdgeIds = List(expectedIdsArr.length()) { expectedIdsArr.getString(it) }
            val expectedRouteId = c.getString("expectedRouteId")
            val expectedAltCount = c.getInt("expectedAltCount")

            val route = SkiRouter.findRoute(graph, start, dest, prefs, status, wed11am)
            assertNotNull(route, "Golden case $name returned null")
            assertEquals(expectedEdgeIds, route.edgeIds, "Golden case $name edgeIds drifted from JS")
            assertEquals(expectedRouteId, route.routeId, "Golden case $name routeId drifted from JS")

            val alts = SkiRouter.findAlternatives(graph, start, dest, prefs, status, wed11am, maxRoutes = 3)
            assertEquals(expectedAltCount, alts.size, "Golden case $name alt count drifted from JS")
            val expectedAltIdsArr = c.getJSONArray("expectedAltIds")
            val expectedAltIds = List(expectedAltIdsArr.length()) { expectedAltIdsArr.getString(it) }
            assertEquals(expectedAltIds, alts.map { it.id }, "Golden case $name alt IDs drifted from JS")
            val expectedBadgesArr = c.getJSONArray("expectedAltBadges")
            val expectedBadges = List(expectedBadgesArr.length()) { idx ->
                val inner = expectedBadgesArr.getJSONArray(idx)
                List(inner.length()) { j -> inner.getString(j) }
            }
            assertEquals(expectedBadges, alts.map { it.badges }, "Golden case $name alt badges drifted from JS")
            if (prefs.priority == RoutePriority.EASIEST) {
                assertTrue("Easiest" in alts.first().badges, "Golden case $name EASIEST primary missing Easiest badge: ${alts.first().badges}")
            }
        }
    }

    @Test
    fun easiestModeAndAlternativesAvoidSteepChutesAndOfferDistinctRoutes() {
        val groomedNames = listOf("rodeo", "cub-meadow", "goldilocks", "west-world", "upper-snow-valley", "lower-snow-valley", "lodge-run", "mokelumne-west", "kodiak")
        val snap = RemoteStatusSnapshot(
            "bear-valley", "test", wed11am, wed11am, emptyMap(),
            groomedNames.associateWith { RemoteTrailStatus(OperatingStatus.OPEN, groomed = true) },
        )
        val freshStatus = StatusMerger.merge("America/Los_Angeles", snap, emptyMap(), emptyMap(), wed11am)
        assertEquals(StatusFreshness.FRESH, freshStatus.freshness)

        val summitToLodge = SkiRouter.findRoute(
            graph, "poi:mokelumne-summit", graph.manifest.primaryLodgePoiId,
            RoutePreferences(priority = RoutePriority.EASIEST),
            freshStatus, wed11am,
        )
        assertNotNull(summitToLodge)
        val slNames = summitToLodge.edgeIds.mapNotNull { graph.edgesById[it]?.name }
        assertFalse("Porridge Bowl" in slNames, "EASIEST summit->lodge should skip black Porridge Bowl: $slNames")

        val lodgeToGrizzly = SkiRouter.findRoute(
            graph, graph.manifest.primaryLodgePoiId, graph.lifts.getValue("grizzly").baseNodeId,
            RoutePreferences(priority = RoutePriority.EASIEST),
            freshStatus, wed11am,
        )
        assertNotNull(lodgeToGrizzly)
        val lgNames = lodgeToGrizzly.edgeIds.mapNotNull { graph.edgesById[it]?.name }
        assertFalse("Renegade" in lgNames, "EASIEST lodge->grizzly should skip Renegade chute: $lgNames")

        // Boarder flat avoidance produces >= ski ETA on Tuck's Traverse
        val tucks = graph.edges.first { it.name == "Tuck's Traverse" }
        val skiSec = SkiRouter.estimateEdgeSec(tucks, CrowdLevel.QUIET, RiderMode.SKI)
        val boardSec = SkiRouter.estimateEdgeSec(tucks, CrowdLevel.QUIET, RiderMode.BOARD)
        assertTrue(boardSec > skiSec, "Expected boarder ($boardSec s) slower than skier ($skiSec s) on flat cat track")

        // Alternatives return 2-3 distinct routes for summit->lodge and summit->polar
        val summitAlts = SkiRouter.findAlternatives(
            graph, "poi:mokelumne-summit", graph.manifest.primaryLodgePoiId,
            RoutePreferences(priority = RoutePriority.FASTEST),
            freshStatus, wed11am, maxRoutes = 3,
        )
        assertTrue(summitAlts.size >= 2, "Expected >=2 distinct alternatives for summit->lodge, got ${summitAlts.size}")
        assertNotNull(summitAlts.first().route.terrainStats)
        assertTrue(summitAlts.first().route.profileLegs.isNotEmpty())
        assertTrue(graph.trails.values.all { it.profile?.dm?.isNotEmpty() == true })
    }

    @Test
    fun homeRunViaBridgesGapUsesImperialSubtitlesAndMonotonicSampleDistM() {
        val homeRun = graph.trails.getValue("home-run")
        val via = RouteViaStop(nodeId = homeRun.topNodeId, label = homeRun.name, trailId = homeRun.id)
        val route = SkiRouter.findRouteWithVia(
            graph = graph,
            startNodeId = graph.manifest.primaryLodgePoiId,
            viaStop = via,
            destinationNodeId = homeRun.bottomNodeId,
            prefs = RoutePreferences(allowVillageSide = false),
            status = openStatus,
            nowEpochMs = wed11am,
        )
        assertNotNull(route, "Expected findRouteWithVia to bridge Home Run gap even when allowVillageSide=false")
        assertEquals(via, route.viaStop)
        assertTrue(route.usesVillageSide)
        assertTrue(route.edgeIds.any { graph.edgesById[it]?.trailId == "home-run" })

        for (step in route.steps) {
            assertFalse(step.subtitle.contains(" km"), "Unexpected km in subtitle: ${step.subtitle}")
            assertFalse(Regex("""\d+\s*m\b""").containsMatchIn(step.subtitle), "Unexpected meters in subtitle: ${step.subtitle}")
        }

        for (leg in route.profileLegs) {
            assertEquals(leg.elevationsM.size, leg.sampleDistM.size, "sampleDistM size mismatch on ${leg.name}")
            if (leg.sampleDistM.isNotEmpty()) {
                assertEquals(0.0, leg.sampleDistM.first(), 1e-6)
                for (i in 1 until leg.sampleDistM.size) {
                    assertTrue(leg.sampleDistM[i] >= leg.sampleDistM[i - 1], "Non-monotonic sampleDistM on ${leg.name}")
                }
                assertTrue(
                    kotlin.math.abs(leg.sampleDistM.last() - leg.distanceM) <= 0.2,
                    "sampleDistM end ${leg.sampleDistM.last()} != distanceM ${leg.distanceM} on ${leg.name}",
                )
            }
        }
    }
}
