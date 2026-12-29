package org.ko6lvm.skinav

import android.Manifest
import android.annotation.SuppressLint
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.util.Log
import android.view.Gravity
import android.view.HapticFeedbackConstants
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
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.BackEventCompat
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import androidx.webkit.ServiceWorkerClientCompat
import androidx.webkit.ServiceWorkerControllerCompat
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import kotlinx.coroutines.launch
import org.ko6lvm.skinav.bridge.ShellCallbacks
import org.ko6lvm.skinav.bridge.SkiNavBridge
import org.ko6lvm.skinav.state.AppController
import org.ko6lvm.skinav.state.SkiNavUiState
import java.io.ByteArrayInputStream
import java.util.Locale
import kotlin.math.abs

class MainActivity : ComponentActivity() {
    private lateinit var controller: AppController
    private lateinit var rootContainer: FrameLayout
    private lateinit var errorOverlay: FrameLayout
    private lateinit var errorMessageView: TextView
    private lateinit var assetLoader: WebViewAssetLoader

    private var webView: WebView? = null
    private var webReady: Boolean = false
    private var webCanHandleBack: Boolean = false
    private var backGestureActive: Boolean = false
    private var lastBackEdge: String = ""
    private var lastBackProgressMs: Long = 0L
    private var lastBackProgressVal: Float = -1f
    private var lastIsDark: Boolean = false

    private var insetTopCss: Float = 0f
    private var insetBottomCss: Float = 0f
    private var insetLeftCss: Float = 0f
    private var insetRightCss: Float = 0f
    private var imeBottomCss: Float = 0f

    private val permLauncher = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions(),
    ) { _ ->
        controller.startForegroundLocation()
        if (webReady) {
            pushState(controller.state.value)
        }
    }

    private val backCallback = object : OnBackPressedCallback(false) {
        override fun handleOnBackStarted(backEvent: BackEventCompat) {
            backGestureActive = true
            lastBackEdge = when (backEvent.swipeEdge) {
                BackEventCompat.EDGE_RIGHT -> "right"
                BackEventCompat.EDGE_LEFT -> "left"
                else -> ""
            }
            lastBackProgressMs = 0L
            lastBackProgressVal = -1f
            val wv = webView
            if (wv != null && webReady) {
                wv.evaluateJavascript(
                    "window.SkiNavUI && window.SkiNavUI.onBackGesture && window.SkiNavUI.onBackGesture('start', 0, '$lastBackEdge');",
                    null,
                )
            }
        }

        override fun handleOnBackProgressed(backEvent: BackEventCompat) {
            if (!backGestureActive) return
            val wv = webView
            if (wv == null || !webReady) return
            val rawProgress = backEvent.progress
            val p = if (rawProgress.isFinite()) rawProgress.coerceIn(0f, 1f) else 0f
            val nowMs = SystemClock.uptimeMillis()
            if (nowMs - lastBackProgressMs >= 16L || abs(p - lastBackProgressVal) >= 0.015f) {
                lastBackProgressMs = nowMs
                lastBackProgressVal = p
                val js = String.format(
                    Locale.US,
                    "window.SkiNavUI && window.SkiNavUI.onBackGesture && window.SkiNavUI.onBackGesture('progress', %.4f, '%s');",
                    p,
                    lastBackEdge,
                )
                wv.evaluateJavascript(js, null)
            }
        }

        override fun handleOnBackCancelled() {
            val edge = lastBackEdge
            backGestureActive = false
            lastBackEdge = ""
            lastBackProgressMs = 0L
            lastBackProgressVal = -1f
            val wv = webView
            if (wv != null && webReady) {
                wv.evaluateJavascript(
                    "window.SkiNavUI && window.SkiNavUI.onBackGesture && window.SkiNavUI.onBackGesture('cancel', 0, '$edge');",
                    null,
                )
            }
        }

        override fun handleOnBackPressed() {
            val edge = lastBackEdge
            backGestureActive = false
            lastBackEdge = ""
            lastBackProgressMs = 0L
            lastBackProgressVal = -1f
            val wv = webView
            if (wv == null || !webReady) {
                webCanHandleBack = false
                syncBackCallbackEnabled()
                if (!isFinishing && !isDestroyed) {
                    onBackPressedDispatcher.onBackPressed()
                }
                return
            }
            wv.evaluateJavascript(
                "(window.SkiNavUI && window.SkiNavUI.onBackGesture ? window.SkiNavUI.onBackGesture('commit', 1, '$edge') : (window.SkiNavUI && window.SkiNavUI.handleBack ? window.SkiNavUI.handleBack() : 'exit'))",
            ) { rawResult ->
                val cleaned = rawResult?.trim('"').orEmpty()
                if (cleaned == "consumed") return@evaluateJavascript
                runOnUiThread {
                    webCanHandleBack = false
                    syncBackCallbackEnabled()
                    if (!isFinishing && !isDestroyed) {
                        onBackPressedDispatcher.onBackPressed()
                    }
                }
            }
        }
    }

    private fun syncBackCallbackEnabled() {
        backCallback.isEnabled = webReady && webCanHandleBack
    }

    private val shellCallbacks = object : ShellCallbacks {
        override fun onReady() {
            webReady = true
            syncBackCallbackEnabled()
            errorOverlay.visibility = View.GONE
            pushCatalog()
            pushState(controller.state.value)
            injectWindowInsetsCss()
        }

        override fun onError(message: String) {
            if (!webReady) {
                showErrorOverlay(message)
            }
        }

        override fun onContextLost() {
            if (!isFinishing && !isDestroyed) {
                recreateWebView()
            }
        }

        override fun onRequestLocationPermission() {
            requestRuntimePermissions()
        }

        override fun onHaptic(kind: String) {
            performHaptic(kind)
        }

        override fun onSyncSystemBars(isDark: Boolean) {
            syncSystemBars(isDark)
        }

        override fun onCanGoBackChanged(canGoBack: Boolean) {
            if (!canGoBack && backGestureActive) {
                backGestureActive = false
                lastBackEdge = ""
                lastBackProgressMs = 0L
                lastBackProgressVal = -1f
                val wv = webView
                if (wv != null && webReady) {
                    wv.evaluateJavascript(
                        "window.SkiNavUI && window.SkiNavUI.onBackGesture && window.SkiNavUI.onBackGesture('cancel', 0, '');",
                        null,
                    )
                }
            }
            webCanHandleBack = canGoBack
            syncBackCallbackEnabled()
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        controller = (application as SkiNavApplication).controller

        val initialDark = SkiNavBridge.resolveIsDark(
            controller.state.value.mapThemeMode,
            isSystemDark(),
        )
        lastIsDark = initialDark
        applyEdgeToEdgeBars(initialDark)

        assetLoader = WebViewAssetLoader.Builder()
            .setDomain(SkiNavBridge.ASSET_HOST)
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()

        rootContainer = FrameLayout(this).apply {
            setBackgroundColor(backgroundColorFor(initialDark))
        }
        errorOverlay = buildErrorOverlay(initialDark)
        rootContainer.addView(
            errorOverlay,
            FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            ),
        )
        setContentView(rootContainer)

        setupWindowInsets()
        syncSystemBars(initialDark)
        onBackPressedDispatcher.addCallback(this, backCallback)

        if (!controller.hasLocationPermission()) {
            requestRuntimePermissions()
        }

        recreateWebView()

        lifecycleScope.launch {
            repeatOnLifecycle(Lifecycle.State.STARTED) {
                controller.state.collect { st ->
                    if (webReady) {
                        pushState(st)
                    }
                }
            }
        }
    }

    override fun onResume() {
        super.onResume()
        controller.startForegroundLocation()
        webView?.let { wv ->
            wv.onResume()
            wv.resumeTimers()
        }
        if (webReady) {
            pushState(controller.state.value)
        }
    }

    override fun onPause() {
        controller.stopForegroundLocation()
        webView?.let { wv ->
            wv.onPause()
            wv.pauseTimers()
        }
        super.onPause()
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        ViewCompat.requestApplyInsets(rootContainer)
    }

    override fun onDestroy() {
        controller.stopForegroundLocation()
        destroyCurrentWebView()
        super.onDestroy()
    }

    private fun isSystemDark(): Boolean =
        (resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES

    private fun backgroundColorFor(isDark: Boolean): Int =
        if (isDark) DARK_BG_COLOR else LIGHT_BG_COLOR

    private fun applyEdgeToEdgeBars(isDark: Boolean) {
        val style = if (isDark) {
            SystemBarStyle.dark(Color.TRANSPARENT)
        } else {
            SystemBarStyle.light(Color.TRANSPARENT, Color.TRANSPARENT)
        }
        enableEdgeToEdge(statusBarStyle = style, navigationBarStyle = style)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            window.isNavigationBarContrastEnforced = false
        }
    }

    private fun syncSystemBars(isDark: Boolean) {
        lastIsDark = isDark
        val bg = backgroundColorFor(isDark)
        rootContainer.setBackgroundColor(bg)
        webView?.setBackgroundColor(bg)
        errorOverlay.setBackgroundColor(bg)
        applyEdgeToEdgeBars(isDark)
        val insetsController = WindowInsetsControllerCompat(window, rootContainer)
        insetsController.isAppearanceLightStatusBars = !isDark
        insetsController.isAppearanceLightNavigationBars = !isDark
    }

    private fun setupWindowInsets() {
        ViewCompat.setOnApplyWindowInsetsListener(rootContainer) { _, windowInsets ->
            val sys = windowInsets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout(),
            )
            val ime = windowInsets.getInsets(WindowInsetsCompat.Type.ime())
            val density = resources.displayMetrics.density.takeIf { it > 0f } ?: 1f
            val imeVisible = ime.bottom > sys.bottom

            insetTopCss = sys.top / density
            insetBottomCss = if (imeVisible) 0f else sys.bottom / density
            insetLeftCss = sys.left / density
            insetRightCss = sys.right / density
            imeBottomCss = 0f

            injectWindowInsetsCss()
            windowInsets
        }
    }

    private fun injectWindowInsetsCss() {
        val wv = webView ?: return
        val js = String.format(
            Locale.US,
            """
            (function(){
              var r = document.documentElement;
              if (!r || !r.style) return;
              r.style.setProperty('--android-inset-top', '%.2fpx');
              r.style.setProperty('--android-inset-bottom', '%.2fpx');
              r.style.setProperty('--android-inset-left', '%.2fpx');
              r.style.setProperty('--android-inset-right', '%.2fpx');
              r.style.setProperty('--android-ime-bottom', '%.2fpx');
            })();
            """.trimIndent(),
            insetTopCss,
            insetBottomCss,
            insetLeftCss,
            insetRightCss,
            imeBottomCss,
        )
        wv.evaluateJavascript(js, null)
    }

    private fun buildErrorOverlay(isDark: Boolean): FrameLayout {
        val density = resources.displayMetrics.density.takeIf { it > 0f } ?: 1f
        val pad = (20 * density).toInt()
        val overlay = FrameLayout(this).apply {
            setBackgroundColor(backgroundColorFor(isDark))
            isClickable = true
            isFocusable = true
            visibility = View.GONE
        }
        val card = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            setPadding(pad, pad, pad, pad)
            background = GradientDrawable().apply {
                setColor(if (isDark) Color.parseColor("#151517") else Color.parseColor("#FFFFFF"))
                cornerRadius = 14f * density
                setStroke(
                    (1f * density).toInt().coerceAtLeast(1),
                    if (isDark) Color.parseColor("#28282B") else Color.parseColor("#E2E2E2"),
                )
            }
        }
        errorMessageView = TextView(this).apply {
            text = "Unable to load Bear Valley map"
            textSize = 15f
            gravity = Gravity.CENTER
            setTextColor(if (isDark) Color.parseColor("#EE7C73") else Color.parseColor("#B33232"))
        }
        val retryBtn = Button(this).apply {
            text = "Retry"
            isAllCaps = false
            setOnClickListener {
                errorOverlay.visibility = View.GONE
                recreateWebView()
            }
        }
        val btnLp = LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT,
            ViewGroup.LayoutParams.WRAP_CONTENT,
        ).apply {
            topMargin = (12 * density).toInt()
        }
        card.addView(errorMessageView)
        card.addView(retryBtn, btnLp)
        overlay.addView(
            card,
            FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
                Gravity.CENTER,
            ),
        )
        return overlay
    }

    private fun showErrorOverlay(message: String) {
        if (isFinishing || isDestroyed) return
        errorMessageView.text = message.ifBlank { "Unable to load Bear Valley map" }
        errorOverlay.visibility = View.VISIBLE
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun recreateWebView() {
        if (isFinishing || isDestroyed) return
        destroyCurrentWebView()
        errorOverlay.visibility = View.GONE

        val currentState = controller.state.value
        val isDark = SkiNavBridge.resolveIsDark(currentState.mapThemeMode, isSystemDark())
        val initialTheme = if (isDark) "dark" else "light"
        val initial3d = if (currentState.is3dView) "1" else "0"

        val wv = WebView(this).apply {
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            )
            overScrollMode = View.OVER_SCROLL_NEVER
            isHorizontalScrollBarEnabled = false
            isVerticalScrollBarEnabled = false
            isLongClickable = false
            setOnLongClickListener { true }
            setBackgroundColor(backgroundColorFor(isDark))
            settings.apply {
                javaScriptEnabled = true
                domStorageEnabled = true
                allowFileAccess = false
                allowContentAccess = false
                // Must stay false so Chromium allows WebViewAssetLoader virtual host fetches.
                // Offline isolation is enforced by fail-closed shouldInterceptRequest + CSP.
                blockNetworkLoads = false
                cacheMode = WebSettings.LOAD_DEFAULT
                useWideViewPort = true
                loadWithOverviewMode = false
                setSupportZoom(false)
                builtInZoomControls = false
                displayZoomControls = false
            }
        }

        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            WebViewCompat.addWebMessageListener(
                wv,
                "SkiNavBridge",
                setOf(SkiNavBridge.ASSET_ORIGIN),
            ) { _, message, sourceOrigin, isMainFrame, _ ->
                if (!isMainFrame || sourceOrigin.toString() != SkiNavBridge.ASSET_ORIGIN) {
                    return@addWebMessageListener
                }
                val raw = message.data ?: return@addWebMessageListener
                runOnUiThread {
                    if (webView !== wv || isFinishing || isDestroyed) return@runOnUiThread
                    SkiNavBridge.handleMessage(raw, controller, shellCallbacks)
                }
            }
        } else {
            Log.e(TAG, "WEB_MESSAGE_LISTENER unsupported on this WebView")
            showErrorOverlay("WebView bridge unsupported on this device")
        }

        wv.webChromeClient = object : WebChromeClient() {
            override fun onConsoleMessage(cm: ConsoleMessage): Boolean {
                Log.w(TAG, "console[${cm.messageLevel()}]: ${cm.message()} (${cm.sourceId()}:${cm.lineNumber()})")
                if (cm.messageLevel() == ConsoleMessage.MessageLevel.ERROR) {
                    runOnUiThread {
                        if (webView === wv && !webReady) {
                            showErrorOverlay(cm.message())
                        }
                    }
                }
                return true
            }
        }

        wv.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(
                view: WebView,
                request: WebResourceRequest,
            ): Boolean {
                val uri = request.url
                return uri.scheme != "https" || uri.host != SkiNavBridge.ASSET_HOST
            }

            override fun shouldInterceptRequest(
                view: WebView,
                request: WebResourceRequest,
            ): WebResourceResponse = interceptAssetUri(assetLoader, request.url)

            override fun onPageFinished(view: WebView, url: String?) {
                super.onPageFinished(view, url)
                if (webView === view) {
                    injectWindowInsetsCss()
                }
            }

            override fun onReceivedError(
                view: WebView,
                request: WebResourceRequest,
                error: WebResourceError,
            ) {
                Log.e(TAG, "WebView error (${error.errorCode}): ${error.description} [${request.url}]")
                if (request.isForMainFrame) {
                    runOnUiThread {
                        if (webView === view && !webReady) {
                            showErrorOverlay("Map load error (${error.errorCode}): ${error.description}")
                        }
                    }
                }
            }

            override fun onReceivedHttpError(
                view: WebView,
                request: WebResourceRequest,
                errorResponse: WebResourceResponse,
            ) {
                Log.e(TAG, "HTTP ${errorResponse.statusCode}: ${request.url.path}")
                if (request.isForMainFrame) {
                    runOnUiThread {
                        if (webView === view && !webReady) {
                            showErrorOverlay("HTTP ${errorResponse.statusCode}: ${request.url.path}")
                        }
                    }
                }
            }

            override fun onRenderProcessGone(
                view: WebView,
                detail: RenderProcessGoneDetail,
            ): Boolean {
                Log.w(TAG, "WebView render process gone (didCrash=${detail.didCrash()})")
                runOnUiThread {
                    if (webView === view && !isFinishing && !isDestroyed) {
                        recreateWebView()
                    }
                }
                return true
            }
        }

        // Insert beneath errorOverlay so fallback card remains above the WebView if shown
        rootContainer.addView(wv, 0)
        webView = wv
        webReady = false
        webCanHandleBack = false
        backGestureActive = false
        lastBackEdge = ""
        lastBackProgressMs = 0L
        lastBackProgressVal = -1f
        syncBackCallbackEnabled()
        syncSystemBars(isDark)

        // Configure ServiceWorker interceptor synchronously before loadUrl so worker fetches never race
        configureServiceWorker(assetLoader)
        val initialUrl = "${SkiNavBridge.ASSET_ORIGIN}/assets/map/index.html?theme=$initialTheme&is3d=$initial3d&ui=1"
        wv.loadUrl(initialUrl)

        if (lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) {
            wv.onResume()
            wv.resumeTimers()
        }
        ViewCompat.requestApplyInsets(rootContainer)
    }

    private fun destroyCurrentWebView() {
        webReady = false
        webCanHandleBack = false
        backGestureActive = false
        lastBackEdge = ""
        lastBackProgressMs = 0L
        lastBackProgressVal = -1f
        syncBackCallbackEnabled()
        val old = webView ?: return
        webView = null
        runCatching { rootContainer.removeView(old) }
        runCatching { old.stopLoading() }
        runCatching { old.destroy() }
    }

    private fun pushCatalog() {
        val wv = webView ?: return
        val json = SkiNavBridge.escapeForJsEval(SkiNavBridge.buildCatalogJson(controller.pack.graph))
        wv.evaluateJavascript("window.SkiNavApp && window.SkiNavApp.setCatalog($json);", null)
    }

    private fun pushState(state: SkiNavUiState) {
        val wv = webView ?: return
        val json = SkiNavBridge.escapeForJsEval(
            SkiNavBridge.buildStateJson(
                state = state,
                isSystemDark = isSystemDark(),
                hasLocPerm = controller.hasLocationPermission(),
                hasFreshGps = controller.hasFreshInResortGps(),
                isDebug = BuildConfig.DEBUG,
            ),
        )
        wv.evaluateJavascript("window.SkiNavApp && window.SkiNavApp.applyState($json);", null)
    }

    private fun performHaptic(kind: String) {
        if (isFinishing || isDestroyed || !::rootContainer.isInitialized) return
        val constant = when (kind) {
            "confirm" -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                HapticFeedbackConstants.CONFIRM
            } else {
                HapticFeedbackConstants.VIRTUAL_KEY
            }
            "reject" -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                HapticFeedbackConstants.REJECT
            } else {
                HapticFeedbackConstants.LONG_PRESS
            }
            "long" -> HapticFeedbackConstants.LONG_PRESS
            else -> HapticFeedbackConstants.CLOCK_TICK
        }
        rootContainer.performHapticFeedback(constant)
    }

    private fun requestRuntimePermissions() {
        val wanted = buildList {
            add(Manifest.permission.ACCESS_FINE_LOCATION)
            add(Manifest.permission.ACCESS_COARSE_LOCATION)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                add(Manifest.permission.POST_NOTIFICATIONS)
            }
        }
        permLauncher.launch(wanted.toTypedArray())
    }

    private fun configureServiceWorker(loader: WebViewAssetLoader) {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.SERVICE_WORKER_BASIC_USAGE)) return
        runCatching {
            val sw = ServiceWorkerControllerCompat.getInstance()
            if (WebViewFeature.isFeatureSupported(WebViewFeature.SERVICE_WORKER_BLOCK_NETWORK_LOADS)) {
                sw.serviceWorkerWebSettings.blockNetworkLoads = false
            }
            if (WebViewFeature.isFeatureSupported(WebViewFeature.SERVICE_WORKER_SHOULD_INTERCEPT_REQUEST)) {
                sw.setServiceWorkerClient(
                    object : ServiceWorkerClientCompat() {
                        override fun shouldInterceptRequest(request: WebResourceRequest): WebResourceResponse =
                            interceptAssetUri(loader, request.url)
                    },
                )
            }
        }.onFailure {
            Log.w(TAG, "Failed to configure ServiceWorkerControllerCompat", it)
        }
    }

    private fun interceptAssetUri(
        loader: WebViewAssetLoader,
        uri: Uri,
    ): WebResourceResponse {
        if (uri.scheme != "https" || uri.host != SkiNavBridge.ASSET_HOST) {
            return blockedResponse()
        }
        val res = loader.shouldInterceptRequest(uri) ?: return blockedResponse()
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
        headers["Access-Control-Allow-Origin"] = SkiNavBridge.ASSET_ORIGIN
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
        val path = uri.path?.lowercase(Locale.US) ?: return null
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

    companion object {
        private const val TAG = "MainActivity"
        private val DARK_BG_COLOR = Color.parseColor("#0B0B0C")
        private val LIGHT_BG_COLOR = Color.parseColor("#F3F7FB")
    }
}
