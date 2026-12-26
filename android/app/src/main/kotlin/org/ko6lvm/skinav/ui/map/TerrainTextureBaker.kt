package org.ko6lvm.skinav.ui.map

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.DashPathEffect
import android.graphics.Paint
import android.graphics.Path
import android.graphics.Rect
import org.json.JSONArray
import org.json.JSONObject
import org.ko6lvm.skinav.core.status.MergedStatus
import org.ko6lvm.skinav.data.LoadedResortPack

/**
 * Pure Android Canvas baker producing a high-resolution terrain drape texture
 * aligned with [LoadedResortPack.demGrid] UV space (u: west->east, v: north->south).
 */
object TerrainTextureBaker {
    fun bakeTerrainTexture(
        pack: LoadedResortPack,
        status: MergedStatus,
        width: Int = 1260,
        height: Int = 1440,
    ): Bitmap {
        val bmp = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bmp)
        val dem = pack.demGrid
        val maxW = (width - 1).toFloat()
        val maxH = (height - 1).toFloat()

        // Base hillshade raster
        val bgPaint = Paint(Paint.FILTER_BITMAP_FLAG or Paint.ANTI_ALIAS_FLAG)
        canvas.drawBitmap(pack.hillshadeBitmap, null, Rect(0, 0, width, height), bgPaint)

        fun toX(lon: Double, lat: Double): Float = dem.latLonToUv(lat, lon).first * maxW
        fun toY(lon: Double, lat: Double): Float = dem.latLonToUv(lat, lon).second * maxH

        fun buildLinePath(coords: JSONArray): Path {
            val path = Path()
            for (i in 0 until coords.length()) {
                val c = coords.getJSONArray(i)
                val x = toX(c.getDouble(0), c.getDouble(1))
                val y = toY(c.getDouble(0), c.getDouble(1))
                if (i == 0) path.moveTo(x, y) else path.lineTo(x, y)
            }
            return path
        }

        fun buildPolygonPath(rings: JSONArray): Path {
            val path = Path()
            for (r in 0 until rings.length()) {
                val ring = rings.getJSONArray(r)
                for (i in 0 until ring.length()) {
                    val c = ring.getJSONArray(i)
                    val x = toX(c.getDouble(0), c.getDouble(1))
                    val y = toY(c.getDouble(0), c.getDouble(1))
                    if (i == 0) path.moveTo(x, y) else path.lineTo(x, y)
                }
                path.close()
            }
            return path
        }

        // 1. Open bowl zones
        val zonePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.FILL
            color = Color.parseColor("#93C5FD")
            alpha = 52
        }
        val zones = JSONObject(pack.zonesGeoJson).getJSONArray("features")
        for (i in 0 until zones.length()) {
            val geom = zones.getJSONObject(i).getJSONObject("geometry")
            when (geom.getString("type")) {
                "Polygon" -> canvas.drawPath(buildPolygonPath(geom.getJSONArray("coordinates")), zonePaint)
                "MultiPolygon" -> {
                    val polys = geom.getJSONArray("coordinates")
                    for (p in 0 until polys.length()) {
                        canvas.drawPath(buildPolygonPath(polys.getJSONArray(p)), zonePaint)
                    }
                }
            }
        }

        // 2. Elevation contours (minor + major)
        val minorContourPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            color = Color.parseColor("#64748B")
            alpha = 75
            strokeWidth = 1.0f
            strokeCap = Paint.Cap.ROUND
            strokeJoin = Paint.Join.ROUND
        }
        val majorContourPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            color = Color.parseColor("#475569")
            alpha = 125
            strokeWidth = 1.8f
            strokeCap = Paint.Cap.ROUND
            strokeJoin = Paint.Join.ROUND
        }
        val contours = JSONObject(pack.contoursGeoJson).getJSONArray("features")
        for (i in 0 until contours.length()) {
            val f = contours.getJSONObject(i)
            val geom = f.getJSONObject("geometry")
            if (geom.getString("type") != "LineString") continue
            val isMajor = f.getJSONObject("properties").optBoolean("major", false)
            canvas.drawPath(
                buildLinePath(geom.getJSONArray("coordinates")),
                if (isMajor) majorContourPaint else minorContourPaint,
            )
        }

        // 3. Ski trails (solid main, dashed Village Side, dimmed closed)
        val villageDash = DashPathEffect(floatArrayOf(10f, 8f), 0f)
        val trailPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            strokeCap = Paint.Cap.ROUND
            strokeJoin = Paint.Join.ROUND
        }
        val trails = JSONObject(pack.trailsGeoJson).getJSONArray("features")
        for (i in 0 until trails.length()) {
            val f = trails.getJSONObject(i)
            val geom = f.getJSONObject("geometry")
            if (geom.getString("type") != "LineString") continue
            val props = f.getJSONObject("properties")
            val key = props.optString("statusKey", props.optString("id", ""))
            val isClosed = key in status.closedTrailKeys
            val isVillage = props.optBoolean("isVillageSide", false)
            trailPaint.color = when (props.optString("difficulty", "blue")) {
                "green" -> Color.parseColor("#2C7A4B")
                "blue" -> Color.parseColor("#2B6CB0")
                "black" -> Color.parseColor("#161616")
                "double_black" -> Color.parseColor("#B33232")
                else -> Color.parseColor("#2B6CB0")
            }
            trailPaint.strokeWidth = if (isVillage) 3.4f else 4.6f
            trailPaint.pathEffect = if (isVillage) villageDash else null
            trailPaint.alpha = when {
                isClosed && isVillage -> 60
                isClosed -> 78
                isVillage -> 178
                else -> 235
            }
            canvas.drawPath(buildLinePath(geom.getJSONArray("coordinates")), trailPaint)
        }

        // 4. Orange terrain features / parks (glow + vivid corridor)
        val parkGlowPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            color = Color.parseColor("#F97316")
            alpha = 85
            strokeWidth = 14.0f
            strokeCap = Paint.Cap.ROUND
            strokeJoin = Paint.Join.ROUND
        }
        val parkLinePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            color = Color.parseColor("#EA580C")
            alpha = 245
            strokeWidth = 6.0f
            strokeCap = Paint.Cap.ROUND
            strokeJoin = Paint.Join.ROUND
        }
        val parkFillPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.FILL
            color = Color.parseColor("#F97316")
            alpha = 85
        }
        val parks = JSONObject(pack.parksGeoJson).getJSONArray("features")
        for (i in 0 until parks.length()) {
            val geom = parks.getJSONObject(i).getJSONObject("geometry")
            when (geom.getString("type")) {
                "LineString" -> {
                    val p = buildLinePath(geom.getJSONArray("coordinates"))
                    canvas.drawPath(p, parkGlowPaint)
                    canvas.drawPath(p, parkLinePaint)
                }
                "Polygon" -> {
                    val p = buildPolygonPath(geom.getJSONArray("coordinates"))
                    canvas.drawPath(p, parkFillPaint)
                    canvas.drawPath(p, parkLinePaint)
                }
            }
        }

        // 5. Subtle lift ground-line shadows beneath elevated 3D cables
        val liftShadowPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            color = Color.parseColor("#374151")
            alpha = 115
            strokeWidth = 2.5f
            pathEffect = DashPathEffect(floatArrayOf(10f, 6f), 0f)
            strokeCap = Paint.Cap.ROUND
        }
        val lifts = JSONObject(pack.liftsGeoJson).getJSONArray("features")
        for (i in 0 until lifts.length()) {
            val geom = lifts.getJSONObject(i).getJSONObject("geometry")
            if (geom.getString("type") != "LineString") continue
            canvas.drawPath(buildLinePath(geom.getJSONArray("coordinates")), liftShadowPaint)
        }

        return bmp
    }
}
