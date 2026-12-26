package org.ko6lvm.skinav.ui.map

import android.graphics.*
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import org.json.JSONArray
import org.json.JSONObject
import org.ko6lvm.skinav.core.feedback.MapIssueFlag
import org.ko6lvm.skinav.core.nav.GpsFix
import org.ko6lvm.skinav.core.routing.SkiRoute
import org.ko6lvm.skinav.core.status.MergedStatus
import org.ko6lvm.skinav.data.LoadedResortPack
import org.maplibre.android.camera.CameraPosition
import org.maplibre.android.camera.CameraUpdateFactory
import org.maplibre.android.geometry.LatLng
import org.maplibre.android.geometry.LatLngBounds
import org.maplibre.android.geometry.LatLngQuad
import org.maplibre.android.maps.MapLibreMap
import org.maplibre.android.maps.MapView
import org.maplibre.android.maps.Style
import org.maplibre.android.style.expressions.Expression
import org.maplibre.android.style.layers.*
import org.maplibre.android.style.layers.PropertyFactory.*
import org.maplibre.android.style.sources.GeoJsonSource
import org.maplibre.android.style.sources.ImageSource

private const val EMPTY_SNOW_STYLE_JSON = """
{
  "version": 8,
  "name": "skiNav-offline-snow",
  "sources": {},
  "layers": [
    {
      "id": "snow-bg",
      "type": "background",
      "paint": { "background-color": "#EBF1F7" }
    }
  ]
}
"""

@Composable
fun SkiMapCanvas(
    pack: LoadedResortPack,
    status: MergedStatus,
    activeRoute: SkiRoute?,
    gpsFix: GpsFix?,
    issueFlags: List<MapIssueFlag>,
    headingUp: Boolean,
    onFeatureTap: (nodeId: String, label: String) -> Unit,
) {
    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current
    val mapView = remember { MapView(context) }
    var mapRef by remember { mutableStateOf<MapLibreMap?>(null) }
    var styleReady by remember { mutableStateOf(false) }

    val latestStatus by rememberUpdatedState(status)
    val latestOnTap by rememberUpdatedState(onFeatureTap)

    DisposableEffect(lifecycleOwner, mapView) {
        mapView.onCreate(null)
        var destroyed = false
        val safeDestroy = {
            if (!destroyed) {
                destroyed = true
                mapView.onDestroy()
            }
        }
        val observer = LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_START -> mapView.onStart()
                Lifecycle.Event.ON_RESUME -> mapView.onResume()
                Lifecycle.Event.ON_PAUSE -> mapView.onPause()
                Lifecycle.Event.ON_STOP -> mapView.onStop()
                Lifecycle.Event.ON_DESTROY -> safeDestroy()
                else -> Unit
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose {
            lifecycleOwner.lifecycle.removeObserver(observer)
            safeDestroy()
        }
    }

    // Split dynamic GeoJSON updates so 1 Hz GPS fixes never re-parse static trail/lift layers
    LaunchedEffect(styleReady, activeRoute) {
        val style = mapRef?.style ?: return@LaunchedEffect
        if (!styleReady) return@LaunchedEffect
        style.getSourceAs<GeoJsonSource>("route-src")?.setGeoJson(buildRouteGeoJson(activeRoute))
    }

    LaunchedEffect(styleReady, gpsFix) {
        val style = mapRef?.style ?: return@LaunchedEffect
        if (!styleReady) return@LaunchedEffect
        style.getSourceAs<GeoJsonSource>("gps-src")?.setGeoJson(buildGpsGeoJson(gpsFix))
    }

    LaunchedEffect(styleReady, issueFlags) {
        val style = mapRef?.style ?: return@LaunchedEffect
        if (!styleReady) return@LaunchedEffect
        style.getSourceAs<GeoJsonSource>("flags-src")?.setGeoJson(buildFlagsGeoJson(issueFlags))
    }

    LaunchedEffect(styleReady, status) {
        val style = mapRef?.style ?: return@LaunchedEffect
        if (!styleReady) return@LaunchedEffect
        style.getSourceAs<GeoJsonSource>("trails-src")?.setGeoJson(
            annotateOpenStatus(pack.trailsGeoJson, status.closedTrailKeys)
        )
        style.getSourceAs<GeoJsonSource>("lifts-src")?.setGeoJson(
            annotateOpenStatus(pack.liftsGeoJson, status.closedLiftKeys)
        )
    }

    // Heading-up / North-up camera follow (snap back to North when heading-up is disabled)
    var prevHeadingUp by remember { mutableStateOf(headingUp) }
    LaunchedEffect(styleReady, headingUp) {
        val map = mapRef ?: return@LaunchedEffect
        if (!styleReady) return@LaunchedEffect
        if (prevHeadingUp && !headingUp) {
            map.resetNorth()
        }
        prevHeadingUp = headingUp
    }

    LaunchedEffect(styleReady, gpsFix, headingUp) {
        val map = mapRef ?: return@LaunchedEffect
        if (!styleReady || gpsFix == null || !headingUp) return@LaunchedEffect
        val targetBearing = if (gpsFix.speedMps > 1.2) gpsFix.bearingDeg else 0.0
        val pos = CameraPosition.Builder()
            .target(LatLng(gpsFix.lat, gpsFix.lon))
            .bearing(targetBearing)
            .build()
        map.animateCamera(CameraUpdateFactory.newCameraPosition(pos), 350)
    }

    AndroidView(
        modifier = Modifier.fillMaxSize(),
        factory = {
            mapView.getMapAsync { map ->
                mapRef = map
                map.uiSettings.isLogoEnabled = false
                map.uiSettings.isAttributionEnabled = false
                map.uiSettings.isCompassEnabled = true
                map.uiSettings.isTiltGesturesEnabled = false

                map.setStyle(Style.Builder().fromJson(EMPTY_SNOW_STYLE_JSON)) { style ->
                    setupOfflineLayers(style, pack, latestStatus)
                    styleReady = true

                    val b = pack.hillshadeBounds
                    val bounds = LatLngBounds.from(b.north, b.east, b.south, b.west)
                    map.moveCamera(CameraUpdateFactory.newLatLngBounds(bounds, 48))
                }

                map.addOnMapClickListener { latLng ->
                    val screenPt = map.projection.toScreenLocation(latLng)
                    val rect = RectF(screenPt.x - 24f, screenPt.y - 24f, screenPt.x + 24f, screenPt.y + 24f)
                    val hits = map.queryRenderedFeatures(
                        rect,
                        "pois-layer",
                        "lifts-layer",
                        "trails-layer",
                        "trails-village-layer",
                    )
                    val feat = hits.firstOrNull() ?: return@addOnMapClickListener false
                    val id = if (feat.hasProperty("id")) feat.getStringProperty("id") else return@addOnMapClickListener false

                    val poi = pack.graph.pois[id]
                    if (poi != null) {
                        latestOnTap(poi.nodeId, poi.name)
                        return@addOnMapClickListener true
                    }
                    val lift = pack.graph.lifts[id]
                    if (lift != null) {
                        latestOnTap(lift.baseNodeId, "${lift.name} Base")
                        return@addOnMapClickListener true
                    }
                    val trail = pack.graph.trails[id]
                    if (trail != null) {
                        latestOnTap(trail.topNodeId, "Top of ${trail.name}")
                        return@addOnMapClickListener true
                    }
                    false
                }
            }
            mapView
        },
    )
}

private fun setupOfflineLayers(
    style: Style,
    pack: LoadedResortPack,
    status: MergedStatus,
) {
    // 1. Offline DEM hillshade raster
    val hb = pack.hillshadeBounds
    val quad = LatLngQuad(
        LatLng(hb.north, hb.west),
        LatLng(hb.north, hb.east),
        LatLng(hb.south, hb.east),
        LatLng(hb.south, hb.west),
    )
    style.addSource(ImageSource("hillshade-src", quad, pack.hillshadeBitmap))
    style.addLayer(
        RasterLayer("hillshade-layer", "hillshade-src").withProperties(
            rasterOpacity(0.92f)
        )
    )

    // 2. Open bowl zone polygons
    style.addSource(GeoJsonSource("zones-src", pack.zonesGeoJson))
    style.addLayer(
        FillLayer("zones-fill", "zones-src").withProperties(
            fillColor("#93C5FD"),
            fillOpacity(0.20f),
        )
    )

    // 3. Elevation contours (minor + major)
    style.addSource(GeoJsonSource("contours-src", pack.contoursGeoJson))
    style.addLayer(
        LineLayer("contours-minor", "contours-src")
            .withFilter(Expression.eq(Expression.get("major"), false))
            .withProperties(
                lineColor("#64748B"),
                lineWidth(0.6f),
                lineOpacity(0.32f),
            )
    )
    style.addLayer(
        LineLayer("contours-major", "contours-src")
            .withFilter(Expression.eq(Expression.get("major"), true))
            .withProperties(
                lineColor("#475569"),
                lineWidth(1.1f),
                lineOpacity(0.50f),
            )
    )

    // 4. Trails (main solid, Village Side dashed, closed dimmed)
    style.addSource(
        GeoJsonSource("trails-src", annotateOpenStatus(pack.trailsGeoJson, status.closedTrailKeys))
    )
    val diffColorExpr = Expression.match(
        Expression.get("difficulty"),
        Expression.literal("#1D4ED8"),
        Expression.stop("green", Expression.literal("#15803D")),
        Expression.stop("blue", Expression.literal("#1D4ED8")),
        Expression.stop("black", Expression.literal("#111827")),
        Expression.stop("double_black", Expression.literal("#7F1D1D")),
    )
    style.addLayer(
        LineLayer("trails-layer", "trails-src")
            .withFilter(Expression.eq(Expression.get("isVillageSide"), false))
            .withProperties(
                lineColor(diffColorExpr),
                lineWidth(2.6f),
                lineCap(Property.LINE_CAP_ROUND),
                lineJoin(Property.LINE_JOIN_ROUND),
                lineOpacity(
                    Expression.match(
                        Expression.get("isClosed"),
                        Expression.literal(0.95f),
                        Expression.stop(true, Expression.literal(0.28f)),
                    )
                ),
            )
    )
    style.addLayer(
        LineLayer("trails-village-layer", "trails-src")
            .withFilter(Expression.eq(Expression.get("isVillageSide"), true))
            .withProperties(
                lineColor(diffColorExpr),
                lineWidth(2.0f),
                lineDasharray(arrayOf(2.0f, 1.8f)),
                lineOpacity(
                    Expression.match(
                        Expression.get("isClosed"),
                        Expression.literal(0.68f),
                        Expression.stop(true, Expression.literal(0.22f)),
                    )
                ),
            )
    )

    // 5. Lifts
    style.addSource(
        GeoJsonSource("lifts-src", annotateOpenStatus(pack.liftsGeoJson, status.closedLiftKeys))
    )
    style.addLayer(
        LineLayer("lifts-layer", "lifts-src").withProperties(
            lineColor(
                Expression.match(
                    Expression.get("isClosed"),
                    Expression.literal("#EA580C"),
                    Expression.stop(true, Expression.literal("#94A3B8")),
                )
            ),
            lineWidth(3.2f),
            lineDasharray(arrayOf(3.5f, 1.5f)),
            lineOpacity(0.95f),
        )
    )

    // 6. Active / preview route highlight
    style.addSource(GeoJsonSource("route-src", buildRouteGeoJson(null)))
    style.addLayer(
        LineLayer("route-casing", "route-src").withProperties(
            lineColor("#FFFFFF"),
            lineWidth(9.0f),
            lineCap(Property.LINE_CAP_ROUND),
            lineJoin(Property.LINE_JOIN_ROUND),
        )
    )
    style.addLayer(
        LineLayer("route-line", "route-src").withProperties(
            lineColor("#0284C7"),
            lineWidth(5.5f),
            lineCap(Property.LINE_CAP_ROUND),
            lineJoin(Property.LINE_JOIN_ROUND),
        )
    )

    // 7. Offline Canvas-rendered POI label pills (no external glyph server needed!)
    val poiArr = JSONObject(pack.poisGeoJson).getJSONArray("features")
    for (i in 0 until poiArr.length()) {
        val f = poiArr.getJSONObject(i)
        val p = f.getJSONObject("properties")
        val id = p.getString("id")
        val name = p.getString("name")
        val shortLabel = when (id) {
            "poi:day-lodge" -> "Day Lodge"
            "poi:main-parking" -> "Parking"
            "poi:village-shuttle" -> "Shuttle"
            "poi:lodge-restrooms" -> "WC"
            "poi:ski-patrol" -> "Patrol"
            "poi:lodge-dining" -> "Food"
            "poi:mokelumne-summit" -> "Summit"
            else -> name.take(12)
        }
        p.put("iconKey", "poi_img_$id")
        style.addImage("poi_img_$id", renderPillBitmap(shortLabel))
    }
    val enrichedPois = JSONObject().put("type", "FeatureCollection").put("features", poiArr).toString()
    style.addSource(GeoJsonSource("pois-src", enrichedPois))
    style.addLayer(
        SymbolLayer("pois-layer", "pois-src").withProperties(
            iconImage(Expression.get("iconKey")),
            iconAllowOverlap(true),
            iconIgnorePlacement(false),
            iconSize(0.85f),
        )
    )

    // 8. Saved Map Issue Flags
    style.addSource(GeoJsonSource("flags-src", buildFlagsGeoJson(emptyList())))
    style.addLayer(
        CircleLayer("flags-layer", "flags-src").withProperties(
            circleRadius(6.0f),
            circleColor("#D97706"),
            circleStrokeColor("#FFFFFF"),
            circleStrokeWidth(2.0f),
        )
    )

    // 9. GPS Location Puck
    style.addSource(GeoJsonSource("gps-src", buildGpsGeoJson(null)))
    style.addLayer(
        CircleLayer("gps-layer", "gps-src").withProperties(
            circleRadius(8.0f),
            circleColor("#0284C7"),
            circleStrokeColor("#FFFFFF"),
            circleStrokeWidth(3.0f),
        )
    )
}

private fun annotateOpenStatus(geoJson: String, closedKeys: Set<String>): String {
    val root = JSONObject(geoJson)
    val features = root.getJSONArray("features")
    for (i in 0 until features.length()) {
        val props = features.getJSONObject(i).getJSONObject("properties")
        val key = props.optString("statusKey", props.optString("id", ""))
        props.put("isClosed", key in closedKeys)
    }
    return root.toString()
}

private fun buildRouteGeoJson(route: SkiRoute?): String {
    val features = JSONArray()
    if (route != null && route.polyline.size >= 2) {
        val coords = JSONArray()
        for (pt in route.polyline) {
            coords.put(JSONArray().put(pt.lon).put(pt.lat))
        }
        features.put(
            JSONObject()
                .put("type", "Feature")
                .put("properties", JSONObject())
                .put(
                    "geometry",
                    JSONObject().put("type", "LineString").put("coordinates", coords)
                )
        )
    }
    return JSONObject().put("type", "FeatureCollection").put("features", features).toString()
}

private fun buildGpsGeoJson(fix: GpsFix?): String {
    val features = JSONArray()
    if (fix != null) {
        features.put(
            JSONObject()
                .put("type", "Feature")
                .put("properties", JSONObject())
                .put(
                    "geometry",
                    JSONObject().put("type", "Point").put("coordinates", JSONArray().put(fix.lon).put(fix.lat))
                )
        )
    }
    return JSONObject().put("type", "FeatureCollection").put("features", features).toString()
}

private fun buildFlagsGeoJson(flags: List<MapIssueFlag>): String {
    val features = JSONArray()
    for (f in flags) {
        features.put(
            JSONObject()
                .put("type", "Feature")
                .put("properties", JSONObject().put("tag", f.tag.wire))
                .put(
                    "geometry",
                    JSONObject().put("type", "Point").put("coordinates", JSONArray().put(f.lon).put(f.lat))
                )
        )
    }
    return JSONObject().put("type", "FeatureCollection").put("features", features).toString()
}

private fun renderPillBitmap(label: String): Bitmap {
    val textPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.WHITE
        textSize = 26f
        typeface = Typeface.create(Typeface.DEFAULT, Typeface.NORMAL)
    }
    val padX = 16f
    val height = 42
    val width = (textPaint.measureText(label) + padX * 2).toInt().coerceAtLeast(52)
    val bmp = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
    val canvas = Canvas(bmp)
    val rect = RectF(1f, 1f, width - 1f, height - 1f)
    val bgPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.parseColor("#0E4D92")
    }
    val borderPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.WHITE
        style = Paint.Style.STROKE
        strokeWidth = 2.5f
    }
    canvas.drawRoundRect(rect, 18f, 18f, bgPaint)
    canvas.drawRoundRect(rect, 18f, 18f, borderPaint)
    val fm = textPaint.fontMetrics
    val baseline = (height - fm.bottom - fm.top) / 2f
    canvas.drawText(label, padX, baseline, textPaint)
    return bmp
}
