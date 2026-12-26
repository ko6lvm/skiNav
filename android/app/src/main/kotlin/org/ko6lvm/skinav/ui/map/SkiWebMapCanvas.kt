package org.ko6lvm.skinav.ui.map

import android.annotation.SuppressLint
import android.net.Uri
import android.util.Log
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.webkit.ConsoleMessage
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.webkit.ServiceWorkerClientCompat
import androidx.webkit.ServiceWorkerControllerCompat
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import kotlinx.coroutines.delay
import org.json.JSONArray
import org.json.JSONObject
import org.ko6lvm.skinav.core.feedback.MapIssueFlag
import org.ko6lvm.skinav.core.model.ResortGraph
import org.ko6lvm.skinav.core.nav.GpsFix
import org.ko6lvm.skinav.core.routing.RouteGeometry
import org.ko6lvm.skinav.core.routing.SkiRoute
import org.ko6lvm.skinav.core.status.MergedStatus
import org.ko6lvm.skinav.data.LoadedResortPack
import org.ko6lvm.skinav.ui.components.AgyButton
import org.ko6lvm.skinav.ui.theme.LocalAgyPalette
import java.io.ByteArrayInputStream
import kotlin.math.roundToInt

private const val ASSET_HOST = "appassets.androidplatform.net"
private const val ASSET_ORIGIN = "https://$ASSET_HOST"
private const val RIGHT_RAIL_PADDING_CSS_PX = 76

@SuppressLint("SetJavaScriptEnabled", "ClickableViewAccessibility")
@Composable
fun SkiWebMapCanvas(
    pack: LoadedResortPack,
    status: MergedStatus,
    activeRoute: SkiRoute?,
    gpsFix: GpsFix?,
    issueFlags: List<MapIssueFlag>,
    headingUp: Boolean,
    isNavigating: Boolean,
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
    val lifecycleOwner = LocalLifecycleOwner.current
    val agy = LocalAgyPalette.current

    var reloadEpoch by remember { mutableIntStateOf(0) }
    var mapReady by remember(reloadEpoch) { mutableStateOf(false) }
    var mapError by remember(reloadEpoch) { mutableStateOf<String?>(null) }
    var showLoadingFallback by remember(reloadEpoch) { mutableStateOf(false) }
    var webViewRef by remember { mutableStateOf<WebView?>(null) }
    var isResumed by remember { mutableStateOf(lifecycleOwner.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) }
    var lastHandledCompass by remember { mutableIntStateOf(0) }
    var lastHandledLocate by remember { mutableIntStateOf(0) }

    LaunchedEffect(reloadEpoch, mapReady) {
        if (mapReady) {
            showLoadingFallback = false
            return@LaunchedEffect
        }
        delay(3500L)
        if (!mapReady) {
            showLoadingFallback = true
        }
    }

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

    LaunchedEffect(mapReady, topPaddingDp, bottomPaddingDp) {
        if (!mapReady) return@LaunchedEffect
        // MapLibre CSS px == Android dp under viewport initial-scale=1 (never multiply by density)
        val pad = JSONObject()
            .put("top", topPaddingDp.roundToInt().coerceAtLeast(0))
            .put("bottom", bottomPaddingDp.roundToInt().coerceAtLeast(0))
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
        // Small breathing margin plus right-rail clearance; top/bottom come from setPadding()
        val extraPad = JSONObject()
            .put("top", 18)
            .put("bottom", 18)
            .put("left", 22)
            .put("right", RIGHT_RAIL_PADDING_CSS_PX)
        evalJs("window.SkiNavMap && window.SkiNavMap.fitRoute($bounds, $extraPad);")
    }

    LaunchedEffect(mapReady, isResumed, gpsFix, headingUp, isNavigating) {
        if (!mapReady || !isResumed) return@LaunchedEffect
        val gpsJson = if (gpsFix == null) {
            "null"
        } else {
            JSONObject()
                .put("lat", gpsFix.lat.takeIf { it.isFinite() } ?: 0.0)
                .put("lon", gpsFix.lon.takeIf { it.isFinite() } ?: 0.0)
                .put("bearingDeg", gpsFix.bearingDeg.takeIf { it.isFinite() } ?: 0.0)
                .put("speedMps", gpsFix.speedMps.takeIf { it.isFinite() } ?: 0.0)
                .toString()
        }
        evalJs("window.SkiNavMap && window.SkiNavMap.setGps($gpsJson, $headingUp, $isNavigating);")
    }

    LaunchedEffect(mapReady, issueFlags) {
        if (!mapReady) return@LaunchedEffect
        evalJs("window.SkiNavMap && window.SkiNavMap.setFlags(${buildFlagsGeoJson(issueFlags)});")
    }

    LaunchedEffect(mapReady, compassToken) {
        if (!mapReady || compassToken <= lastHandledCompass) return@LaunchedEffect
        lastHandledCompass = compassToken
        evalJs("window.SkiNavMap && window.SkiNavMap.resetBearing();")
    }

    LaunchedEffect(mapReady, locateToken) {
        if (!mapReady || locateToken <= lastHandledLocate) return@LaunchedEffect
        lastHandledLocate = locateToken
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
                    isResumed = true
                }
                Lifecycle.Event.ON_PAUSE -> {
                    isResumed = false
                    wv.onPause()
                    wv.pauseTimers()
                }
                else -> Unit
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose {
            lifecycleOwner.lifecycle.removeObserver(observer)
            wv?.resumeTimers()
        }
    }

    Box(modifier = Modifier.fillMaxSize()) {
        key(reloadEpoch) {
            val assetLoader = remember(context) {
                WebViewAssetLoader.Builder()
                    .setDomain(ASSET_HOST)
                    .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(context))
                    .build()
            }

            LaunchedEffect(assetLoader) {
                if (WebViewFeature.isFeatureSupported(WebViewFeature.SERVICE_WORKER_BASIC_USAGE)) {
                    runCatching {
                        val sw = ServiceWorkerControllerCompat.getInstance()
                        if (WebViewFeature.isFeatureSupported(WebViewFeature.SERVICE_WORKER_BLOCK_NETWORK_LOADS)) {
                            sw.serviceWorkerWebSettings.blockNetworkLoads = false
                        }
                        if (WebViewFeature.isFeatureSupported(WebViewFeature.SERVICE_WORKER_SHOULD_INTERCEPT_REQUEST)) {
                            sw.setServiceWorkerClient(
                                object : ServiceWorkerClientCompat() {
                                    override fun shouldInterceptRequest(request: WebResourceRequest): WebResourceResponse {
                                        return interceptAssetUri(assetLoader, request.url)
                                    }
                                },
                            )
                        }
                    }.onFailure {
                        Log.w("SkiWebMapCanvas", "Failed to configure ServiceWorkerControllerCompat", it)
                    }
                }
            }

            AndroidView(
                modifier = Modifier.fillMaxSize(),
                factory = { ctx ->
                    WebView(ctx).apply {
                        layoutParams = ViewGroup.LayoutParams(
                            ViewGroup.LayoutParams.MATCH_PARENT,
                            ViewGroup.LayoutParams.MATCH_PARENT,
                        )
                        overScrollMode = View.OVER_SCROLL_NEVER
                        isHorizontalScrollBarEnabled = false
                        isVerticalScrollBarEnabled = false
                        setBackgroundColor(if (isDarkMap) 0xFF0B0B0C.toInt() else 0xFFF3F7FB.toInt())
                        settings.apply {
                            javaScriptEnabled = true
                            domStorageEnabled = true
                            allowFileAccess = false
                            allowContentAccess = false
                            // Must stay false: Chromium blocks WebViewAssetLoader virtual host when true.
                            // Offline isolation is enforced by fail-closed shouldInterceptRequest + CSP.
                            blockNetworkLoads = false
                            cacheMode = WebSettings.LOAD_DEFAULT
                            useWideViewPort = true
                            loadWithOverviewMode = false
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
                                            "ready" -> {
                                                mapReady = true
                                                mapError = null
                                            }
                                            "error" -> {
                                                val msg = obj.optString("message", "Map error")
                                                Log.e("SkiWebMapCanvas", "JS error: $msg")
                                                if (!mapReady) {
                                                    mapError = msg
                                                }
                                            }
                                            "featureTap" -> latestOnTap(obj.getString("kind"), obj.getString("id"))
                                            "mapBlankTap" -> latestOnBlankTap()
                                            "cameraState" -> latestOnBearing(obj.optDouble("bearing", 205.0))
                                            "contextLost" -> reloadEpoch++
                                        }
                                    }
                                }
                            }
                        } else {
                            Log.e("SkiWebMapCanvas", "WEB_MESSAGE_LISTENER unsupported on this WebView")
                            mapError = "WebView bridge unsupported on this device"
                        }

                        webChromeClient = object : WebChromeClient() {
                            override fun onConsoleMessage(cm: ConsoleMessage): Boolean {
                                val msg = "${cm.message()} (${cm.sourceId()}:${cm.lineNumber()})"
                                Log.w("SkiWebMapCanvas", "console[${cm.messageLevel()}]: $msg")
                                if (cm.messageLevel() == ConsoleMessage.MessageLevel.ERROR) {
                                    post {
                                        if (!mapReady) {
                                            mapError = cm.message()
                                        }
                                    }
                                }
                                return true
                            }
                        }

                        webViewClient = object : WebViewClient() {
                            override fun shouldOverrideUrlLoading(
                                view: WebView,
                                request: WebResourceRequest,
                            ): Boolean {
                                val uri = request.url
                                return uri.scheme != "https" || uri.host != ASSET_HOST
                            }

                            override fun shouldInterceptRequest(
                                view: WebView,
                                request: WebResourceRequest,
                            ): WebResourceResponse {
                                return interceptAssetUri(assetLoader, request.url)
                            }

                            override fun onReceivedError(
                                view: WebView,
                                request: WebResourceRequest,
                                error: WebResourceError,
                            ) {
                                val msg = "WebView load error (${error.errorCode}): ${error.description} [${request.url}]"
                                Log.e("SkiWebMapCanvas", msg)
                                if (request.isForMainFrame) {
                                    post {
                                        mapError = "WebView load error (${error.errorCode}): ${error.description}"
                                    }
                                }
                            }

                            override fun onReceivedHttpError(
                                view: WebView,
                                request: WebResourceRequest,
                                errorResponse: WebResourceResponse,
                            ) {
                                val msg = "HTTP ${errorResponse.statusCode}: ${request.url.path}"
                                Log.e("SkiWebMapCanvas", msg)
                                if (request.isForMainFrame) {
                                    post {
                                        mapError = msg
                                    }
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

                        if (lifecycleOwner.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) {
                            onResume()
                            resumeTimers()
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

        if (!mapReady && (mapError != null || showLoadingFallback)) {
            Surface(
                color = agy.bgSurface,
                shape = RoundedCornerShape(14.dp),
                border = BorderStroke(1.dp, agy.border),
                modifier = Modifier
                    .align(Alignment.Center)
                    .padding(horizontal = 24.dp)
                    .widthIn(max = 320.dp),
            ) {
                Column(
                    modifier = Modifier.padding(horizontal = 16.dp, vertical = 14.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    Text(
                        text = mapError ?: "Loading Bear Valley map…",
                        style = MaterialTheme.typography.bodyMedium,
                        fontWeight = FontWeight.Medium,
                        color = if (mapError != null) agy.red else agy.textPrimary,
                    )
                    AgyButton(
                        label = "Retry",
                        onClick = {
                            mapError = null
                            showLoadingFallback = false
                            reloadEpoch++
                        },
                        primary = mapError != null,
                        minHeight = 44.dp,
                    )
                }
            }
        }
    }
}

private fun interceptAssetUri(
    assetLoader: WebViewAssetLoader,
    uri: Uri,
): WebResourceResponse {
    if (uri.scheme != "https" || uri.host != ASSET_HOST) {
        return blockedResponse()
    }
    val res = assetLoader.shouldInterceptRequest(uri) ?: return blockedResponse()
    val mime = mimeTypeFor(uri) ?: res.mimeType ?: "application/octet-stream"
    val encoding = if (
        mime.startsWith("text/") ||
        mime == "application/json" ||
        mime == "application/javascript" ||
        mime == "image/svg+xml"
    ) {
        "UTF-8"
    } else {
        null
    }
    val headers = LinkedHashMap<String, String>()
    res.responseHeaders?.let { headers.putAll(it) }
    headers["Access-Control-Allow-Origin"] = ASSET_ORIGIN
    headers["Cross-Origin-Resource-Policy"] = "same-origin"
    return WebResourceResponse(mime, encoding, 200, "OK", headers, res.data)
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
        if (route.polyline.size >= 2) {
            val start = route.polyline.first()
            val end = route.polyline.last()
            features.put(
                JSONObject()
                    .put("type", "Feature")
                    .put("properties", JSONObject().put("kind", "endpoint").put("role", "start"))
                    .put("geometry", JSONObject().put("type", "Point").put("coordinates", JSONArray().put(start.lon).put(start.lat))),
            )
            features.put(
                JSONObject()
                    .put("type", "Feature")
                    .put("properties", JSONObject().put("kind", "endpoint").put("role", "end"))
                    .put("geometry", JSONObject().put("type", "Point").put("coordinates", JSONArray().put(end.lon).put(end.lat))),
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
