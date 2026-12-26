package org.ko6lvm.skinav.core

import org.ko6lvm.skinav.core.model.EdgeKind
import org.ko6lvm.skinav.core.model.LatLon
import org.ko6lvm.skinav.core.pack.ResortPackLoader
import org.ko6lvm.skinav.core.routing.RouteGeometry
import org.ko6lvm.skinav.core.routing.RoutePreferences
import org.ko6lvm.skinav.core.routing.SkiRouter
import org.ko6lvm.skinav.core.status.StatusMerger
import org.ko6lvm.skinav.core.terrain.DemElevationGrid
import org.ko6lvm.skinav.core.terrain.Terrain3dMatrix
import org.ko6lvm.skinav.core.terrain.Terrain3dMeshBuilder
import org.ko6lvm.skinav.core.terrain.TerrainCameraState
import org.ko6lvm.skinav.core.terrain.Vec3
import java.io.File
import java.time.ZoneId
import java.time.ZonedDateTime
import kotlin.math.abs
import kotlin.test.*

class Terrain3dAndRouteTest {
    private val packDir = File("../app/src/main/assets/packs/bear-valley")
    private val graph = ResortPackLoader.load(
        File(packDir, "manifest.json").readText(),
        File(packDir, "graph.json").readText(),
    )
    private val dem = DemElevationGrid.fromJson(File(packDir, "map/dem_grid.json").readText())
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

    @Test
    fun demGridLoadsBearValleyElevationsAndUvCorners() {
        assertEquals(84, dem.rows)
        assertEquals(72, dem.cols)
        val summitEle = dem.sampleEleM(38.486739, -120.052643)
        val grizzlyBaseEle = dem.sampleEleM(38.503, -120.048)
        assertTrue(summitEle > 2550f, "Expected summit > 2550 m, got $summitEle")
        assertTrue(grizzlyBaseEle < 2100f, "Expected grizzly base area < 2100 m, got $grizzlyBaseEle")

        val nwUv = dem.latLonToUv(dem.north, dem.west)
        val seUv = dem.latLonToUv(dem.south, dem.east)
        assertEquals(0f, nwUv.first, 1e-4f)
        assertEquals(0f, nwUv.second, 1e-4f)
        assertEquals(1f, seUv.first, 1e-4f)
        assertEquals(1f, seUv.second, 1e-4f)
    }

    @Test
    fun matrixProjectionOrientationIsRightHandedNorthUp() {
        val cam = TerrainCameraState(
            targetX = 0f,
            targetY = 0f,
            targetZ = 0f,
            azimuthDeg = 0f,
            pitchDeg = 35f,
            distanceM = 1000f,
        )
        val vw = 1080
        val vh = 1920
        val mvp = Terrain3dMatrix.buildMvp(cam, vw, vh)
        val center = Terrain3dMatrix.project(Vec3(0f, 0f, 0f), mvp, vw, vh)
        val east = Terrain3dMatrix.project(Vec3(100f, 0f, 0f), mvp, vw, vh)
        val north = Terrain3dMatrix.project(Vec3(0f, 100f, 0f), mvp, vw, vh)
        val higher = Terrain3dMatrix.project(Vec3(0f, 0f, 100f), mvp, vw, vh)

        assertTrue(center.visible && east.visible && north.visible && higher.visible)
        assertTrue(east.x > center.x, "East should project right of center")
        assertTrue(north.y < center.y, "North should project above center")
        assertTrue(higher.y < center.y, "Higher elevation should project above center")
    }

    @Test
    fun fitPointsKeepsAllRoutePointsInsideViewport() {
        val polarBase = graph.lifts.getValue("polar-express").baseNodeId
        val lodge = graph.manifest.primaryLodgePoiId
        val route = SkiRouter.findRoute(graph, polarBase, lodge, RoutePreferences(), openStatus, wed11am)
        assertNotNull(route)

        val vw = 1080
        val vh = 2200
        val cam = TerrainCameraState.fitPoints(
            points = route.polyline,
            dem = dem,
            viewportWidth = vw,
            viewportHeight = vh,
            bottomInsetFraction = 0.36f,
        )
        val mvp = Terrain3dMatrix.buildMvp(cam, vw, vh)
        for (pt in route.polyline) {
            val w = dem.latLonToWorld(pt.lat, pt.lon, zOffsetM = 12f)
            val sp = Terrain3dMatrix.project(w, mvp, vw, vh)
            assertTrue(sp.visible, "Route point should be visible: $sp")
            assertTrue(sp.x in 0f..vw.toFloat(), "Point X out of bounds: ${sp.x}")
            assertTrue(sp.y in 0f..vh.toFloat(), "Point Y out of bounds: ${sp.y}")
        }
    }

    @Test
    fun cameraLerpTakesShortestAngleAcrossWraparound() {
        val a = TerrainCameraState(0f, 0f, 0f, azimuthDeg = 350f, pitchDeg = 40f, distanceM = 1000f)
        val b = TerrainCameraState(0f, 0f, 0f, azimuthDeg = 10f, pitchDeg = 50f, distanceM = 2000f)
        val mid = TerrainCameraState.lerp(a, b, 0.5f)
        assertTrue(mid.azimuthDeg < 1f || mid.azimuthDeg > 359f, "Expected ~0 deg, got ${mid.azimuthDeg}")
        assertTrue(abs(mid.pitchDeg - 45f) < 0.01f)
        assertTrue(abs(mid.distanceM - 1500f) < 0.01f)
    }

    @Test
    fun meshBuilderProducesValidIndicesAndGeometry() {
        val mesh = Terrain3dMeshBuilder.buildTerrainMesh(dem)
        val vertexCount = mesh.topVertices.size / 5
        assertEquals(84 * 72, vertexCount)
        assertTrue(vertexCount < 65535)
        assertEquals(83 * 71 * 6, mesh.topIndices.size)
        assertTrue(mesh.skirtVertices.isNotEmpty())

        val pts = listOf(Vec3(0f, 0f, 10f), Vec3(0f, 200f, 30f), Vec3(100f, 300f, 50f))
        val ribbon = Terrain3dMeshBuilder.buildRibbonVertices(pts, 6f, floatArrayOf(1f, 0f, 0f, 1f))
        assertTrue(ribbon.isNotEmpty() && ribbon.size % 7 == 0)

        val towers = Terrain3dMeshBuilder.buildLiftTowersVertices(pts, listOf(0f, 15f, 30f), 2f, floatArrayOf(1f, 0f, 0f, 1f))
        assertTrue(towers.isNotEmpty() && towers.size % 7 == 0)

        val disc = Terrain3dMeshBuilder.buildDiscVertices(Vec3(0f, 0f, 20f), 10f, 16, floatArrayOf(0f, 0f, 1f, 1f))
        assertEquals(16 * 3 * 7, disc.size)
    }
}
