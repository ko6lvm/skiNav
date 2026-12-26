package org.ko6lvm.skinav.ui.map

import android.annotation.SuppressLint
import android.net.Uri
import android.view.MotionEvent
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONArray
import org.json.JSONObject
import org.ko6lvm.skinav.core.feedback.MapIssueFlag
import org.ko6lvm.skinav.core.model.ResortGraph
import org.ko6lvm.skinav.core.nav.GpsFix
import org.ko6lvm.skinav.core.routing.RouteGeometry
import org.ko6lvm.skinav.core.routing.SkiRoute
import org.ko6lvm.skinav.core.status.MergedStatus
import org.ko6lvm.skinav.data.LoadedResortPack
import java.io.ByteArrayInputStream

private const val ASSET_HOST = "appassets.androidplatform.net"
private const val ASSET_ORIGIN = "https://$ASSET_HOST"

@SuppressLint("SetJavaScriptEnabled", "ClickableViewAccessibility")
@Composable
fun SkiWebMapCanvas(
    pack: LoadedResortPack,
    status: MergedStatus,
    activeRoute: SkiRoute?,
    gpsFix: GpsFix?,
    issueFlags: List<MapIssueFlag>,
    headingUp: Boolean,
    is3dView: Boolean,
    isDarkMap: Boolean,
    allowVillageSide: Boolean,
    topPaddingDp: Float,
    bottomPaddingDp: Float,
    fitRouteToken: Int,
    compassToken: Int,
    locateToken: Int,
    onFeatureTap: (kind: String, id: String) -> Unit,
    onBlankTap: () -> Unit,
    onCameraBearing: (Double) -> Unit,
) {
    val context = LocalContext.current
    val density = LocalDensity.current.density
    val lifecycleOwner = LocalLifecycleOwner.current

    var reloadEpoch by remember { mutableIntStateOf(0) }
    var mapReady by remember(reloadEpoch) { mutableStateOf(false) }
    var webViewRef by remember { mutableStateOf<WebView?>(null) }

    val latestOnTap by rememberUpdatedState(onFeatureTap)
    val latestOnBlankTap by rememberUpdatedState(onBlankTap)
    val latestOnBearing by rememberUpdatedState(onCameraBearing)
    val themeStr = if (isDarkMap) "dark" else "light"
    val routeKey = activeRoute?.let { Triple(it.startNodeId, it.destinationNodeId, it.edgeIds) }

    fun evalJs(script: String) {
        val wv = webViewRef ?: return
        if (mapReady) {
            wv.evaluateJavascript(script, null)
        }
    }

    LaunchedEffect(mapReady, themeStr) {
        if (!mapReady) return@LaunchedEffect
        evalJs("window.SkiNavMap && window.SkiNavMap.setTheme(${JSONObject.quote(themeStr)});")
    }

    LaunchedEffect(mapReady, is3dView) {
        if (!mapReady) return@LaunchedEffect
        evalJs("window.SkiNavMap && window.SkiNavMap.set3d($is3dView);")
    }

    LaunchedEffect(mapReady, status, allowVillageSide) {
        if (!mapReady) return@LaunchedEffect
        val closedTrails = JSONArray(status.closedTrailKeys.toList())
        val closedLifts = JSONArray(status.closedLiftKeys.toList())
        evalJs("window.SkiNavMap && window.SkiNavMap.setStatus($closedTrails, $closedLifts, $allowVillageSide);")
    }

    LaunchedEffect(mapReady, activeRoute) {
        if (!mapReady) return@LaunchedEffect
        val gj = buildRouteGeoJson(pack.graph, activeRoute)
        evalJs("window.SkiNavMap && window.SkiNavMap.setRoute($gj);")
    }

    LaunchedEffect(mapReady, topPaddingDp, bottomPaddingDp, density) {
        if (!mapReady) return@LaunchedEffect
        val pad = JSONObject()
            .put("top", (topPaddingDp * density).toInt())
            .put("bottom", (bottomPaddingDp * density).toInt())
            .put("left", 0)
            .put("right", 0)
        evalJs("window.SkiNavMap && window.SkiNavMap.setPadding($pad);")
    }

    LaunchedEffect(mapReady, routeKey, fitRouteToken) {
        if (!mapReady || activeRoute == null) return@LaunchedEffect
        val gb = RouteGeometry.computePaddedBounds(activeRoute.polyline) ?: return@LaunchedEffect
        val bounds = JSONObject()
            .put("south", gb.south)
            .put("west", gb.west)
            .put("north", gb.north)
            .put("east", gb.east)
        val pad = JSONObject()
            .put("top", (topPaddingDp * density).toInt())
            .put("bottom", (bottomPaddingDp * density).toInt())
            .put("left", (32f * density).toInt())
            .put("right", (32f * density).toInt())
        evalJs("window.SkiNavMap && window.SkiNavMap.fitRoute($bounds, $pad);")
    }

    LaunchedEffect(mapReady, gpsFix, headingUp) {
        if (!mapReady) return@LaunchedEffect
        val gpsJson = if (gpsFix == null) {
            "null"
        } else {
            JSONObject()
                .put("lat", gpsFix.lat)
                .put("lon", gpsFix.lon)
                .put("bearingDeg", gpsFix.bearingDeg)
                .put("speedMps", gpsFix.speedMps)
                .toString()
        }
        evalJs("window.SkiNavMap && window.SkiNavMap.setGps($gpsJson, $headingUp);")
    }

    LaunchedEffect(mapReady, issueFlags) {
        if (!mapReady) return@LaunchedEffect
        evalJs("window.SkiNavMap && window.SkiNavMap.setFlags(${buildFlagsGeoJson(issueFlags)});")
    }

    LaunchedEffect(mapReady, compassToken) {
        if (!mapReady || compassToken == 0) return@LaunchedEffect
        evalJs("window.SkiNavMap && window.SkiNavMap.resetBearing();")
    }

    LaunchedEffect(mapReady, locateToken) {
        if (!mapReady || locateToken == 0) return@LaunchedEffect
        evalJs("window.SkiNavMap && window.SkiNavMap.locateGps();")
    }

    // Suspend WebView timers & GPU work when paused so Slopes + pocket nav stay cool
    DisposableEffect(lifecycleOwner, webViewRef) {
        val wv = webViewRef
        val observer = LifecycleEventObserver { _, event ->
            if (wv == null) return@LifecycleEventObserver
            when (event) {
                Lifecycle.Event.ON_RESUME -> {
                    wv.onResume()
                    wv.resumeTimers()
                }
                Lifecycle.Event.ON_PAUSE -> {
                    wv.onPause()
                    wv.pauseTimers()
                }
                else -> Unit
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose {
            lifecycleOwner.lifecycle.removeObserver(observer)
        }
    }

    key(reloadEpoch) {
        val assetLoader = remember(context) {
            WebViewAssetLoader.Builder()
                .setDomain(ASSET_HOST)
                .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(context))
                .build()
        }

        AndroidView(
            modifier = Modifier.fillMaxSize(),
            factory = { ctx ->
                WebView(ctx).apply {
                    setBackgroundColor(if (isDarkMap) 0xFF0B0B0C.toInt() else 0xFFF3F7FB.toInt())
                    settings.apply {
                        javaScriptEnabled = true
                        domStorageEnabled = false
                        allowFileAccess = false
                        allowContentAccess = false
                        blockNetworkLoads = true
                        cacheMode = WebSettings.LOAD_NO_CACHE
                        setSupportZoom(false)
                        builtInZoomControls = false
                        displayZoomControls = false
                    }
                    isLongClickable = false
                    setOnLongClickListener { true }
                    setOnTouchListener { v, ev ->
                        if (ev.actionMasked == MotionEvent.ACTION_DOWN) {
                            v.parent?.requestDisallowInterceptTouchEvent(true)
                        }
                        false
                    }

                    if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
                        WebViewCompat.addWebMessageListener(
                            this,
                            "SkiNavBridge",
                            setOf(ASSET_ORIGIN),
                        ) { _, message, sourceOrigin, isMainFrame, _ ->
                            if (!isMainFrame || sourceOrigin.toString() != ASSET_ORIGIN) return@addWebMessageListener
                            val raw = message.data ?: return@addWebMessageListener
                            post {
                                runCatching {
                                    val obj = JSONObject(raw)
                                    when (obj.optString("type")) {
                                        "ready" -> mapReady = true
                                        "featureTap" -> latestOnTap(obj.getString("kind"), obj.getString("id"))
                                        "mapBlankTap" -> latestOnBlankTap()
                                        "cameraState" -> latestOnBearing(obj.optDouble("bearing", 205.0))
                                        "contextLost" -> reloadEpoch++
                                    }
                                }
                            }
                        }
                    }

                    webViewClient = object : WebViewClient() {
                        override fun shouldInterceptRequest(
                            view: WebView,
                            request: WebResourceRequest,
                        ): WebResourceResponse {
                            val uri = request.url
                            if (uri.scheme != "https" || uri.host != ASSET_HOST) {
                                return blockedResponse()
                            }
                            val res = assetLoader.shouldInterceptRequest(uri) ?: return blockedResponse()
                            val mime = mimeTypeFor(uri)
                            return if (mime != null) {
                                WebResourceResponse(
                                    mime,
                                    if (mime.startsWith("text/") || mime == "application/json" || mime == "application/javascript") "UTF-8" else null,
                                    res.data,
                                )
                            } else {
                                res
                            }
                        }

                        override fun onRenderProcessGone(
                            view: WebView,
                            detail: RenderProcessGoneDetail,
                        ): Boolean {
                            post {
                                webViewRef = null
                                reloadEpoch++
                            }
                            return true
                        }
                    }

                    val initialUrl = "$ASSET_ORIGIN/assets/map/index.html?theme=$themeStr&is3d=${if (is3dView) "1" else "0"}"
                    loadUrl(initialUrl)
                    webViewRef = this
                }
            },
            onRelease = { view ->
                if (webViewRef === view) {
                    webViewRef = null
                }
                view.stopLoading()
                view.destroy()
            },
        )
    }
}

private fun blockedResponse(): WebResourceResponse = WebResourceResponse(
    "text/plain",
    "UTF-8",
    404,
    "Offline",
    emptyMap(),
    ByteArrayInputStream(ByteArray(0)),
)

private fun mimeTypeFor(uri: Uri): String? {
    val path = uri.path?.lowercase() ?: return null
    return when {
        path.endsWith(".html") -> "text/html"
        path.endsWith(".js") || path.endsWith(".mjs") -> "application/javascript"
        path.endsWith(".css") -> "text/css"
        path.endsWith(".json") || path.endsWith(".geojson") -> "application/json"
        path.endsWith(".pbf") -> "application/x-protobuf"
        path.endsWith(".png") -> "image/png"
        path.endsWith(".webp") -> "image/webp"
        path.endsWith(".svg") -> "image/svg+xml"
        else -> null
    }
}

private fun buildRouteGeoJson(graph: ResortGraph, route: SkiRoute?): String {
    val features = JSONArray()
    if (route != null) {
        for (seg in RouteGeometry.splitSegments(graph, route)) {
            if (seg.coords.size < 2) continue
            val coords = JSONArray()
            for (pt in seg.coords) {
                coords.put(JSONArray().put(pt.lon).put(pt.lat))
            }
            features.put(
                JSONObject()
                    .put("type", "Feature")
                    .put(
                        "properties",
                        JSONObject()
                            .put("isLift", seg.isLift)
                            .put("name", seg.name),
                    )
                    .put(
                        "geometry",
                        JSONObject().put("type", "LineString").put("coordinates", coords),
                    ),
            )
        }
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
                    JSONObject().put("type", "Point").put("coordinates", JSONArray().put(f.lon).put(f.lat)),
                ),
        )
    }
    return JSONObject().put("type", "FeatureCollection").put("features", features).toString()
}
