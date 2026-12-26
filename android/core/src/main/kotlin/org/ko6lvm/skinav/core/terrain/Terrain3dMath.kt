package org.ko6lvm.skinav.core.terrain

import org.json.JSONObject
import org.ko6lvm.skinav.core.model.LatLon
import kotlin.math.*

data class Vec3(val x: Float, val y: Float, val z: Float)

data class ScreenPoint(
    val x: Float,
    val y: Float,
    val ndcZ: Float,
    val visible: Boolean,
)

class DemElevationGrid(
    val south: Double,
    val west: Double,
    val north: Double,
    val east: Double,
    val rows: Int,
    val cols: Int,
    val elevations: FloatArray,
) {
    init {
        require(rows >= 2 && cols >= 2) { "DEM grid must be at least 2x2" }
        require(elevations.size == rows * cols) {
            "Expected ${rows * cols} elevations, got ${elevations.size}"
        }
    }

    val minEleM: Float = elevations.minOrNull() ?: 0f
    val maxEleM: Float = elevations.maxOrNull() ?: 0f
    val centerLat: Double = 0.5 * (south + north)
    val centerLon: Double = 0.5 * (west + east)
    val metersPerDegLat: Double = 110540.0
    val metersPerDegLon: Double = 111320.0 * cos(Math.toRadians(centerLat))
    val halfWidthM: Float = (0.5 * (east - west) * metersPerDegLon).toFloat()
    val halfHeightM: Float = (0.5 * (north - south) * metersPerDegLat).toFloat()

    private val dLat: Double = (north - south) / (rows - 1).toDouble()
    private val dLon: Double = (east - west) / (cols - 1).toDouble()

    fun sampleEleM(lat: Double, lon: Double): Float {
        val fy = ((lat - south) / dLat).coerceIn(0.0, (rows - 1) - 1e-6)
        val fx = ((lon - west) / dLon).coerceIn(0.0, (cols - 1) - 1e-6)
        val r0 = floor(fy).toInt()
        val c0 = floor(fx).toInt()
        val r1 = min(rows - 1, r0 + 1)
        val c1 = min(cols - 1, c0 + 1)
        val ty = (fy - r0).toFloat()
        val tx = (fx - c0).toFloat()
        val z00 = elevations[r0 * cols + c0]
        val z01 = elevations[r0 * cols + c1]
        val z10 = elevations[r1 * cols + c0]
        val z11 = elevations[r1 * cols + c1]
        return z00 * (1f - tx) * (1f - ty) +
            z01 * tx * (1f - ty) +
            z10 * (1f - tx) * ty +
            z11 * tx * ty
    }

    fun latLonToWorld(
        lat: Double,
        lon: Double,
        zOffsetM: Float = 0f,
        exaggeration: Float = TerrainCameraState.DEFAULT_EXAGGERATION,
    ): Vec3 {
        val x = ((lon - centerLon) * metersPerDegLon).toFloat()
        val y = ((lat - centerLat) * metersPerDegLat).toFloat()
        val z = (sampleEleM(lat, lon) - minEleM) * exaggeration + zOffsetM
        return Vec3(x, y, z)
    }

    fun latLonToUv(lat: Double, lon: Double): Pair<Float, Float> {
        val u = ((lon - west) / (east - west)).toFloat().coerceIn(0f, 1f)
        val v = ((north - lat) / (north - south)).toFloat().coerceIn(0f, 1f)
        return u to v
    }

    companion object {
        fun fromJson(jsonStr: String): DemElevationGrid {
            val obj = JSONObject(jsonStr)
            val rows = obj.getInt("rows")
            val cols = obj.getInt("cols")
            val arr = obj.getJSONArray("elevations")
            val elevations = FloatArray(rows * cols)
            for (r in 0 until rows) {
                val rowArr = arr.getJSONArray(r)
                val base = r * cols
                for (c in 0 until cols) {
                    elevations[base + c] = rowArr.getDouble(c).toFloat()
                }
            }
            return DemElevationGrid(
                south = obj.getDouble("south"),
                west = obj.getDouble("west"),
                north = obj.getDouble("north"),
                east = obj.getDouble("east"),
                rows = rows,
                cols = cols,
                elevations = elevations,
            )
        }
    }
}

data class TerrainCameraState(
    val targetX: Float,
    val targetY: Float,
    val targetZ: Float,
    val azimuthDeg: Float,
    val pitchDeg: Float,
    val distanceM: Float,
) {
    fun eyePosition(): Vec3 {
        val az = Math.toRadians(azimuthDeg.toDouble())
        val pitch = Math.toRadians(pitchDeg.toDouble())
        val horiz = distanceM * cos(pitch)
        return Vec3(
            x = (targetX - sin(az) * horiz).toFloat(),
            y = (targetY - cos(az) * horiz).toFloat(),
            z = (targetZ + distanceM * sin(pitch)).toFloat(),
        )
    }

    fun clamped(dem: DemElevationGrid): TerrainCameraState {
        val azNorm = ((azimuthDeg % 360f) + 360f) % 360f
        return copy(
            targetX = targetX.coerceIn(-dem.halfWidthM, dem.halfWidthM),
            targetY = targetY.coerceIn(-dem.halfHeightM, dem.halfHeightM),
            azimuthDeg = azNorm,
            pitchDeg = pitchDeg.coerceIn(MIN_PITCH_DEG, MAX_PITCH_DEG),
            distanceM = distanceM.coerceIn(MIN_DISTANCE_M, MAX_DISTANCE_M),
        )
    }

    companion object {
        const val MIN_PITCH_DEG = 20f
        const val MAX_PITCH_DEG = 78f
        const val MIN_DISTANCE_M = 350f
        const val MAX_DISTANCE_M = 5800f
        const val DEFAULT_EXAGGERATION = 1.45f
        const val FOV_Y_DEG = 46f

        fun defaultForResort(dem: DemElevationGrid): TerrainCameraState {
            val midEle = (dem.sampleEleM(dem.centerLat, dem.centerLon) - dem.minEleM) * DEFAULT_EXAGGERATION
            return TerrainCameraState(
                targetX = 0f,
                targetY = 0f,
                targetZ = midEle,
                azimuthDeg = 220f,
                pitchDeg = 42f,
                distanceM = 3300f,
            ).clamped(dem)
        }

        fun fitPoints(
            points: List<LatLon>,
            dem: DemElevationGrid,
            viewportWidth: Int,
            viewportHeight: Int,
            bottomInsetFraction: Float = 0.34f,
            preferredAzimuthDeg: Float? = null,
            exaggeration: Float = DEFAULT_EXAGGERATION,
        ): TerrainCameraState {
            if (points.isEmpty()) return defaultForResort(dem)

            val worldPts = points.map { dem.latLonToWorld(it.lat, it.lon, zOffsetM = 12f, exaggeration = exaggeration) }
            var minX = Float.POSITIVE_INFINITY
            var maxX = Float.NEGATIVE_INFINITY
            var minY = Float.POSITIVE_INFINITY
            var maxY = Float.NEGATIVE_INFINITY
            var minZ = Float.POSITIVE_INFINITY
            var maxZ = Float.NEGATIVE_INFINITY
            for (p in worldPts) {
                if (p.x < minX) minX = p.x
                if (p.x > maxX) maxX = p.x
                if (p.y < minY) minY = p.y
                if (p.y > maxY) maxY = p.y
                if (p.z < minZ) minZ = p.z
                if (p.z > maxZ) maxZ = p.z
            }
            val cx = 0.5f * (minX + maxX)
            val cy = 0.5f * (minY + maxY)
            val cz = 0.5f * (minZ + maxZ)
            var radius = 120f
            for (p in worldPts) {
                val dx = p.x - cx
                val dy = p.y - cy
                val dz = p.z - cz
                val r = sqrt(dx * dx + dy * dy + dz * dz)
                if (r > radius) radius = r
            }

            val azDeg = preferredAzimuthDeg ?: 220f
            val pitchDeg = 42f
            val vw = viewportWidth.coerceAtLeast(1)
            val vh = viewportHeight.coerceAtLeast(1)
            val aspect = vw.toFloat() / vh.toFloat()
            val vFovRad = Math.toRadians(FOV_Y_DEG.toDouble())
            val tanHalfV = tan(vFovRad * 0.5).toFloat()
            val tanHalfH = tanHalfV * aspect
            val usableHeightFrac = if (bottomInsetFraction > 0.25f) 0.52f else 0.72f
            val usableWidthFrac = 0.80f

            val reqDistV = (radius * 1.45f) / (tanHalfV * usableHeightFrac)
            val reqDistH = (radius * 1.45f) / (tanHalfH * usableWidthFrac)
            var distanceM = max(reqDistV, reqDistH).coerceIn(620f, 4400f)

            val azRad = Math.toRadians(azDeg.toDouble())
            val fwdX = sin(azRad).toFloat()
            val fwdY = cos(azRad).toFloat()
            // Shift camera target slightly closer along -forward so the route sits above the bottom sheet
            val shiftFactor = ((bottomInsetFraction - 0.10f).coerceIn(0f, 0.42f)) * 0.42f

            fun buildState(dist: Float): TerrainCameraState {
                val offset = dist * shiftFactor
                return TerrainCameraState(
                    targetX = cx - fwdX * offset,
                    targetY = cy - fwdY * offset,
                    targetZ = cz,
                    azimuthDeg = azDeg,
                    pitchDeg = pitchDeg,
                    distanceM = dist,
                ).clamped(dem)
            }

            var cam = buildState(distanceM)
            val topMargin = vh * 0.14f
            val bottomLimit = vh * (1f - bottomInsetFraction.coerceIn(0f, 0.5f) - 0.03f)
            val sideMargin = vw * 0.07f

            repeat(5) {
                val mvp = Terrain3dMatrix.buildMvp(cam, vw, vh)
                val allInside = worldPts.all { wp ->
                    val sp = Terrain3dMatrix.project(wp, mvp, vw, vh)
                    sp.ndcZ in -1f..1f &&
                        sp.x in sideMargin..(vw - sideMargin) &&
                        sp.y in topMargin..bottomLimit
                }
                if (allInside || distanceM >= 4400f) return cam
                distanceM = (distanceM * 1.2f).coerceAtMost(4400f)
                cam = buildState(distanceM)
            }
            return cam
        }

        fun lerp(a: TerrainCameraState, b: TerrainCameraState, t: Float): TerrainCameraState {
            val u = t.coerceIn(0f, 1f)
            val deltaAz = ((b.azimuthDeg - a.azimuthDeg + 540f) % 360f) - 180f
            val az = ((a.azimuthDeg + deltaAz * u) % 360f + 360f) % 360f
            return TerrainCameraState(
                targetX = a.targetX + (b.targetX - a.targetX) * u,
                targetY = a.targetY + (b.targetY - a.targetY) * u,
                targetZ = a.targetZ + (b.targetZ - a.targetZ) * u,
                azimuthDeg = az,
                pitchDeg = a.pitchDeg + (b.pitchDeg - a.pitchDeg) * u,
                distanceM = a.distanceM + (b.distanceM - a.distanceM) * u,
            )
        }
    }
}

object Terrain3dMatrix {
    fun perspective(fovYDeg: Float, aspect: Float, near: Float, far: Float): FloatArray {
        val m = FloatArray(16)
        val f = (1.0 / tan(Math.toRadians(fovYDeg.toDouble()) * 0.5)).toFloat()
        val safeAspect = if (aspect > 1e-4f) aspect else 1f
        m[0] = f / safeAspect
        m[5] = f
        m[10] = (far + near) / (near - far)
        m[11] = -1f
        m[14] = (2f * far * near) / (near - far)
        return m
    }

    fun lookAt(eye: Vec3, center: Vec3, up: Vec3): FloatArray {
        var fx = center.x - eye.x
        var fy = center.y - eye.y
        var fz = center.z - eye.z
        val fLen = sqrt(fx * fx + fy * fy + fz * fz).coerceAtLeast(1e-6f)
        fx /= fLen
        fy /= fLen
        fz /= fLen

        var sx = fy * up.z - fz * up.y
        var sy = fz * up.x - fx * up.z
        var sz = fx * up.y - fy * up.x
        val sLen = sqrt(sx * sx + sy * sy + sz * sz).coerceAtLeast(1e-6f)
        sx /= sLen
        sy /= sLen
        sz /= sLen

        val ux = sy * fz - sz * fy
        val uy = sz * fx - sx * fz
        val uz = sx * fy - sy * fx

        val m = FloatArray(16)
        m[0] = sx
        m[1] = ux
        m[2] = -fx
        m[3] = 0f

        m[4] = sy
        m[5] = uy
        m[6] = -fy
        m[7] = 0f

        m[8] = sz
        m[9] = uz
        m[10] = -fz
        m[11] = 0f

        m[12] = -(sx * eye.x + sy * eye.y + sz * eye.z)
        m[13] = -(ux * eye.x + uy * eye.y + uz * eye.z)
        m[14] = fx * eye.x + fy * eye.y + fz * eye.z
        m[15] = 1f
        return m
    }

    fun multiply(a: FloatArray, b: FloatArray): FloatArray {
        val out = FloatArray(16)
        for (col in 0..3) {
            val b0 = b[col * 4]
            val b1 = b[col * 4 + 1]
            val b2 = b[col * 4 + 2]
            val b3 = b[col * 4 + 3]
            out[col * 4] = a[0] * b0 + a[4] * b1 + a[8] * b2 + a[12] * b3
            out[col * 4 + 1] = a[1] * b0 + a[5] * b1 + a[9] * b2 + a[13] * b3
            out[col * 4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3
            out[col * 4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3
        }
        return out
    }

    fun buildMvp(cam: TerrainCameraState, viewportWidth: Int, viewportHeight: Int): FloatArray {
        val aspect = viewportWidth.coerceAtLeast(1).toFloat() / viewportHeight.coerceAtLeast(1).toFloat()
        val near = (cam.distanceM * 0.02f).coerceAtLeast(10f)
        val far = (cam.distanceM * 6f).coerceAtLeast(14000f)
        val proj = perspective(TerrainCameraState.FOV_Y_DEG, aspect, near, far)
        val view = lookAt(
            eye = cam.eyePosition(),
            center = Vec3(cam.targetX, cam.targetY, cam.targetZ),
            up = Vec3(0f, 0f, 1f),
        )
        return multiply(proj, view)
    }

    fun project(world: Vec3, mvp: FloatArray, viewportWidth: Int, viewportHeight: Int): ScreenPoint {
        val cx = mvp[0] * world.x + mvp[4] * world.y + mvp[8] * world.z + mvp[12]
        val cy = mvp[1] * world.x + mvp[5] * world.y + mvp[9] * world.z + mvp[13]
        val cz = mvp[2] * world.x + mvp[6] * world.y + mvp[10] * world.z + mvp[14]
        val cw = mvp[3] * world.x + mvp[7] * world.y + mvp[11] * world.z + mvp[15]
        if (cw <= 0.001f) {
            return ScreenPoint(-1000f, -1000f, 2f, visible = false)
        }
        val ndcX = cx / cw
        val ndcY = cy / cw
        val ndcZ = cz / cw
        val sx = (ndcX * 0.5f + 0.5f) * viewportWidth
        val sy = (1f - (ndcY * 0.5f + 0.5f)) * viewportHeight
        val visible = ndcZ in -1f..1f &&
            sx in -80f..(viewportWidth + 80f) &&
            sy in -80f..(viewportHeight + 80f)
        return ScreenPoint(sx, sy, ndcZ, visible)
    }
}

object Terrain3dMeshBuilder {
    data class TerrainMeshData(
        val topVertices: FloatArray,
        val topIndices: ShortArray,
        val skirtVertices: FloatArray,
    )

    fun buildTerrainMesh(
        dem: DemElevationGrid,
        exaggeration: Float = TerrainCameraState.DEFAULT_EXAGGERATION,
        skirtColorRgba: FloatArray = floatArrayOf(0.80f, 0.84f, 0.88f, 1f),
    ): TerrainMeshData {
        val rows = dem.rows
        val cols = dem.cols
        val vertexCount = rows * cols
        require(vertexCount < 65535) { "DEM grid too large for 16-bit indices: $vertexCount vertices" }

        val topVertices = FloatArray(vertexCount * 5)
        var vi = 0
        for (r in 0 until rows) {
            val lat = dem.south + (dem.north - dem.south) * (r.toDouble() / (rows - 1).toDouble())
            val y = ((lat - dem.centerLat) * dem.metersPerDegLat).toFloat()
            val v = ((dem.north - lat) / (dem.north - dem.south)).toFloat().coerceIn(0f, 1f)
            for (c in 0 until cols) {
                val lon = dem.west + (dem.east - dem.west) * (c.toDouble() / (cols - 1).toDouble())
                val x = ((lon - dem.centerLon) * dem.metersPerDegLon).toFloat()
                val z = (dem.elevations[r * cols + c] - dem.minEleM) * exaggeration
                val u = ((lon - dem.west) / (dem.east - dem.west)).toFloat().coerceIn(0f, 1f)
                topVertices[vi++] = x
                topVertices[vi++] = y
                topVertices[vi++] = z
                topVertices[vi++] = u
                topVertices[vi++] = v
            }
        }

        val quadCount = (rows - 1) * (cols - 1)
        val topIndices = ShortArray(quadCount * 6)
        var ii = 0
        for (r in 0 until rows - 1) {
            for (c in 0 until cols - 1) {
                val bl = (r * cols + c).toShort()
                val br = (r * cols + c + 1).toShort()
                val tl = ((r + 1) * cols + c).toShort()
                val tr = ((r + 1) * cols + c + 1).toShort()
                topIndices[ii++] = bl
                topIndices[ii++] = br
                topIndices[ii++] = tr
                topIndices[ii++] = bl
                topIndices[ii++] = tr
                topIndices[ii++] = tl
            }
        }

        val skirtZ = -50f
        val skirtList = ArrayList<Float>((rows * 2 + cols * 2) * 6 * 7)
        fun pushV(x: Float, y: Float, z: Float) {
            skirtList.add(x)
            skirtList.add(y)
            skirtList.add(z)
            skirtList.add(skirtColorRgba[0])
            skirtList.add(skirtColorRgba[1])
            skirtList.add(skirtColorRgba[2])
            skirtList.add(skirtColorRgba[3])
        }
        fun addWallSegment(r0: Int, c0: Int, r1: Int, c1: Int) {
            val i0 = (r0 * cols + c0) * 5
            val i1 = (r1 * cols + c1) * 5
            val x0 = topVertices[i0]
            val y0 = topVertices[i0 + 1]
            val z0 = topVertices[i0 + 2]
            val x1 = topVertices[i1]
            val y1 = topVertices[i1 + 1]
            val z1 = topVertices[i1 + 2]
            pushV(x0, y0, z0)
            pushV(x1, y1, z1)
            pushV(x1, y1, skirtZ)
            pushV(x0, y0, z0)
            pushV(x1, y1, skirtZ)
            pushV(x0, y0, skirtZ)
        }

        for (c in 0 until cols - 1) {
            addWallSegment(0, c, 0, c + 1)
            addWallSegment(rows - 1, c, rows - 1, c + 1)
        }
        for (r in 0 until rows - 1) {
            addWallSegment(r, 0, r + 1, 0)
            addWallSegment(r, cols - 1, r + 1, cols - 1)
        }

        return TerrainMeshData(topVertices, topIndices, skirtList.toFloatArray())
    }

    fun buildRibbonVertices(
        points: List<Vec3>,
        halfWidthM: Float,
        rgba: FloatArray,
    ): FloatArray {
        val clean = ArrayList<Vec3>(points.size)
        for (p in points) {
            val prev = clean.lastOrNull()
            if (prev == null || hypot(p.x - prev.x, p.y - prev.y) > 0.25f) {
                clean.add(p)
            }
        }
        if (clean.size < 2) return FloatArray(0)

        val n = clean.size
        val segNx = FloatArray(n - 1)
        val segNy = FloatArray(n - 1)
        for (i in 0 until n - 1) {
            val dx = clean[i + 1].x - clean[i].x
            val dy = clean[i + 1].y - clean[i].y
            val len = hypot(dx, dy).coerceAtLeast(1e-4f)
            segNx[i] = -dy / len
            segNy[i] = dx / len
        }

        val leftPts = ArrayList<Vec3>(n)
        val rightPts = ArrayList<Vec3>(n)
        for (i in 0 until n) {
            val (mx, my) = when (i) {
                0 -> segNx[0] to segNy[0]
                n - 1 -> segNx[n - 2] to segNy[n - 2]
                else -> {
                    var ax = segNx[i - 1] + segNx[i]
                    var ay = segNy[i - 1] + segNy[i]
                    val aLen = hypot(ax, ay)
                    if (aLen < 1e-4f) {
                        segNx[i] to segNy[i]
                    } else {
                        ax /= aLen
                        ay /= aLen
                        val dot = (ax * segNx[i] + ay * segNy[i]).coerceAtLeast(0.45f)
                        val miter = (1f / dot).coerceAtMost(2.2f)
                        (ax * miter) to (ay * miter)
                    }
                }
            }
            val p = clean[i]
            leftPts.add(Vec3(p.x + mx * halfWidthM, p.y + my * halfWidthM, p.z))
            rightPts.add(Vec3(p.x - mx * halfWidthM, p.y - my * halfWidthM, p.z))
        }

        val out = ArrayList<Float>(((n - 1) * 6 + 12) * 7)
        fun pushV(v: Vec3) {
            out.add(v.x)
            out.add(v.y)
            out.add(v.z)
            out.add(rgba[0])
            out.add(rgba[1])
            out.add(rgba[2])
            out.add(rgba[3])
        }

        for (i in 0 until n - 1) {
            val l0 = leftPts[i]
            val r0 = rightPts[i]
            val l1 = leftPts[i + 1]
            val r1 = rightPts[i + 1]
            pushV(l0); pushV(r0); pushV(r1)
            pushV(l0); pushV(r1); pushV(l1)
        }

        // Square end caps
        val sdx = clean[1].x - clean[0].x
        val sdy = clean[1].y - clean[0].y
        val sLen = hypot(sdx, sdy).coerceAtLeast(1e-4f)
        val scx = -sdx / sLen * halfWidthM * 0.6f
        val scy = -sdy / sLen * halfWidthM * 0.6f
        val slCap = Vec3(leftPts[0].x + scx, leftPts[0].y + scy, leftPts[0].z)
        val srCap = Vec3(rightPts[0].x + scx, rightPts[0].y + scy, rightPts[0].z)
        pushV(slCap); pushV(srCap); pushV(rightPts[0])
        pushV(slCap); pushV(rightPts[0]); pushV(leftPts[0])

        val edx = clean[n - 1].x - clean[n - 2].x
        val edy = clean[n - 1].y - clean[n - 2].y
        val eLen = hypot(edx, edy).coerceAtLeast(1e-4f)
        val ecx = edx / eLen * halfWidthM * 0.6f
        val ecy = edy / eLen * halfWidthM * 0.6f
        val elCap = Vec3(leftPts[n - 1].x + ecx, leftPts[n - 1].y + ecy, leftPts[n - 1].z)
        val erCap = Vec3(rightPts[n - 1].x + ecx, rightPts[n - 1].y + ecy, rightPts[n - 1].z)
        pushV(leftPts[n - 1]); pushV(rightPts[n - 1]); pushV(erCap)
        pushV(leftPts[n - 1]); pushV(erCap); pushV(elCap)

        return out.toFloatArray()
    }

    fun buildLiftTowersVertices(
        cablePts: List<Vec3>,
        groundZs: List<Float>,
        halfWidthM: Float,
        rgba: FloatArray,
        spacingM: Float = 135f,
    ): FloatArray {
        if (cablePts.isEmpty() || cablePts.size != groundZs.size) return FloatArray(0)
        val out = ArrayList<Float>()
        fun pushV(x: Float, y: Float, z: Float) {
            out.add(x)
            out.add(y)
            out.add(z)
            out.add(rgba[0])
            out.add(rgba[1])
            out.add(rgba[2])
            out.add(rgba[3])
        }
        fun addTower(pt: Vec3, groundZ: Float) {
            if (pt.z <= groundZ + 0.5f) return
            // Crossed X/Y vertical quads so tower reads solidly from any azimuth
            val pairs = arrayOf(
                floatArrayOf(-halfWidthM, 0f, halfWidthM, 0f),
                floatArrayOf(0f, -halfWidthM, 0f, halfWidthM),
            )
            for (p in pairs) {
                val x0 = pt.x + p[0]; val y0 = pt.y + p[1]
                val x1 = pt.x + p[2]; val y1 = pt.y + p[3]
                pushV(x0, y0, groundZ); pushV(x1, y1, groundZ); pushV(x1, y1, pt.z)
                pushV(x0, y0, groundZ); pushV(x1, y1, pt.z); pushV(x0, y0, pt.z)
            }
        }

        addTower(cablePts.first(), groundZs.first())
        var distSinceLast = 0f
        for (i in 1 until cablePts.size - 1) {
            val prev = cablePts[i - 1]
            val cur = cablePts[i]
            distSinceLast += hypot(cur.x - prev.x, cur.y - prev.y)
            if (distSinceLast >= spacingM) {
                addTower(cur, groundZs[i])
                distSinceLast = 0f
            }
        }
        if (cablePts.size >= 2) {
            addTower(cablePts.last(), groundZs.last())
        }
        return out.toFloatArray()
    }

    fun buildDiscVertices(
        center: Vec3,
        radiusM: Float,
        segments: Int,
        rgba: FloatArray,
    ): FloatArray {
        val segs = segments.coerceAtLeast(8)
        val out = FloatArray(segs * 3 * 7)
        var idx = 0
        fun pushV(x: Float, y: Float, z: Float) {
            out[idx++] = x
            out[idx++] = y
            out[idx++] = z
            out[idx++] = rgba[0]
            out[idx++] = rgba[1]
            out[idx++] = rgba[2]
            out[idx++] = rgba[3]
        }
        for (i in 0 until segs) {
            val a0 = (2.0 * PI * i) / segs
            val a1 = (2.0 * PI * (i + 1)) / segs
            pushV(center.x, center.y, center.z)
            pushV(center.x + (cos(a0) * radiusM).toFloat(), center.y + (sin(a0) * radiusM).toFloat(), center.z)
            pushV(center.x + (cos(a1) * radiusM).toFloat(), center.y + (sin(a1) * radiusM).toFloat(), center.z)
        }
        return out
    }
}
