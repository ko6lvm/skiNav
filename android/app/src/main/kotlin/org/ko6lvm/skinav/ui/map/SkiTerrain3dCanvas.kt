package org.ko6lvm.skinav.ui.map

import android.annotation.SuppressLint
import android.graphics.Bitmap
import android.graphics.RectF
import android.opengl.GLES20
import android.opengl.GLSurfaceView
import android.opengl.GLUtils
import android.view.MotionEvent
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import org.ko6lvm.skinav.core.feedback.MapIssueFlag
import org.ko6lvm.skinav.core.model.LatLon
import org.ko6lvm.skinav.core.nav.GpsFix
import org.ko6lvm.skinav.core.routing.RouteGeometry
import org.ko6lvm.skinav.core.routing.SkiRoute
import org.ko6lvm.skinav.core.status.MergedStatus
import org.ko6lvm.skinav.core.terrain.DemElevationGrid
import org.ko6lvm.skinav.core.terrain.Terrain3dMatrix
import org.ko6lvm.skinav.core.terrain.Terrain3dMeshBuilder
import org.ko6lvm.skinav.core.terrain.TerrainCameraState
import org.ko6lvm.skinav.core.terrain.Vec3
import org.ko6lvm.skinav.data.LoadedResortPack
import org.ko6lvm.skinav.ui.theme.LocalAgyPalette
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.FloatBuffer
import java.nio.ShortBuffer
import java.util.concurrent.atomic.AtomicReference
import javax.microedition.khronos.egl.EGLConfig
import javax.microedition.khronos.opengles.GL10
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.roundToInt
import kotlin.math.sin

private data class ProjectedOverlaySnapshot(
    val mvp: FloatArray,
    val width: Int,
    val height: Int,
)

private data class OverlayBadge(
    val id: String,
    val label: String,
    val nodeId: String,
    val tapLabel: String,
    val world: Vec3,
    val isPark: Boolean,
    val priority: Int,
)

private data class DynamicOverlayData(
    val liftsVerts: FloatArray,
    val parksVerts: FloatArray,
    val routeVerts: FloatArray,
    val markersVerts: FloatArray,
)

private const val TERRAIN_TEX_VERTEX_SHADER = """
uniform mat4 uMvp;
attribute vec3 aPos;
attribute vec2 aUv;
varying vec2 vUv;
void main() {
    vUv = aUv;
    gl_Position = uMvp * vec4(aPos, 1.0);
}
"""

private const val TERRAIN_TEX_FRAGMENT_SHADER = """
precision mediump float;
uniform sampler2D uTex;
varying vec2 vUv;
void main() {
    gl_FragColor = texture2D(uTex, vUv);
}
"""

private const val COLOR_VERTEX_SHADER = """
uniform mat4 uMvp;
attribute vec3 aPos;
attribute vec4 aColor;
varying vec4 vColor;
void main() {
    vColor = aColor;
    gl_Position = uMvp * vec4(aPos, 1.0);
}
"""

private const val COLOR_FRAGMENT_SHADER = """
precision mediump float;
varying vec4 vColor;
void main() {
    gl_FragColor = vColor;
}
"""

@SuppressLint("ClickableViewAccessibility")
@Composable
fun SkiTerrain3dCanvas(
    pack: LoadedResortPack,
    status: MergedStatus,
    activeRoute: SkiRoute?,
    gpsFix: GpsFix?,
    issueFlags: List<MapIssueFlag>,
    headingUp: Boolean,
    isPreviewSheetVisible: Boolean = false,
    recenterToken: Int = 0,
    onFeatureTap: (nodeId: String, label: String) -> Unit,
) {
    val context = LocalContext.current
    val density = LocalDensity.current.density
    val lifecycleOwner = LocalLifecycleOwner.current
    val isDark = LocalAgyPalette.current.isDark
    val latestOnTap by rememberUpdatedState(onFeatureTap)

    var overlaySnapshot by remember { mutableStateOf<ProjectedOverlaySnapshot?>(null) }
    val glView = remember {
        GLSurfaceView(context).apply {
            setEGLContextClientVersion(2)
            setEGLConfigChooser(8, 8, 8, 8, 16, 0)
            preserveEGLContextOnPause = true
        }
    }
    val renderer = remember(pack) {
        Terrain3dRenderer(
            dem = pack.demGrid,
            isDark = isDark,
            onSnapshot = { snap ->
                glView.post { overlaySnapshot = snap }
            },
        ).also { r ->
            r.attachHostView(glView)
            glView.setRenderer(r)
            glView.renderMode = GLSurfaceView.RENDERMODE_WHEN_DIRTY
        }
    }

    val badges = remember(pack) { buildOverlayBadges(pack) }
    val tapTargets = remember(pack) { buildTapTargets(pack) }
    val routeKey = activeRoute?.let { Triple(it.startNodeId, it.destinationNodeId, it.edgeIds) }

    DisposableEffect(renderer) {
        onDispose {
            renderer.attachHostView(null)
        }
    }

    LaunchedEffect(isDark) {
        renderer.setDarkMode(isDark)
        glView.requestRender()
    }

    // Bake high-res terrain drape texture off main thread whenever status changes
    LaunchedEffect(pack, status) {
        val baked = withContext(Dispatchers.Default) {
            TerrainTextureBaker.bakeTerrainTexture(pack, status)
        }
        renderer.setPendingTexture(baked)
        glView.requestRender()
    }

    // Rebuild 3D geometry layers when status/route/markers change
    LaunchedEffect(pack, status, activeRoute, gpsFix, issueFlags) {
        val overlayData = withContext(Dispatchers.Default) {
            buildDynamicOverlayData(pack, status, activeRoute, gpsFix, issueFlags)
        }
        renderer.setOverlayData(overlayData)
        glView.requestRender()
    }

    // Auto-zoom into route on preview/change or manual Fit press
    val hasViewport = (overlaySnapshot?.width ?: 0) > 0 && (overlaySnapshot?.height ?: 0) > 0
    LaunchedEffect(routeKey, recenterToken, hasViewport) {
        val snap = overlaySnapshot ?: return@LaunchedEffect
        val route = activeRoute ?: return@LaunchedEffect
        if (snap.width <= 0 || snap.height <= 0) return@LaunchedEffect
        val targetCam = TerrainCameraState.fitPoints(
            points = route.polyline,
            dem = pack.demGrid,
            viewportWidth = snap.width,
            viewportHeight = snap.height,
            bottomInsetFraction = if (isPreviewSheetVisible) 0.36f else 0.14f,
        )
        renderer.animateCameraTo(targetCam, 550L)
        glView.requestRender()
    }

    // Heading-up chase camera follow
    LaunchedEffect(headingUp, gpsFix) {
        if (!headingUp || gpsFix == null) return@LaunchedEffect
        val wp = pack.demGrid.latLonToWorld(gpsFix.lat, gpsFix.lon, zOffsetM = 12f)
        val cur = renderer.currentCamera()
        val az = if (gpsFix.speedMps > 1.2) gpsFix.bearingDeg.toFloat() else cur.azimuthDeg
        val chase = TerrainCameraState(
            targetX = wp.x,
            targetY = wp.y,
            targetZ = wp.z,
            azimuthDeg = az,
            pitchDeg = 36f,
            distanceM = 750f,
        ).clamped(pack.demGrid)
        renderer.animateCameraTo(chase, 380L)
        glView.requestRender()
    }

    // Touch gestures: 1-finger pan, 2-finger pinch zoom / twist orbit / vertical tilt, tap hit-test
    LaunchedEffect(glView, renderer, tapTargets, density) {
        var lastX = 0f
        var lastY = 0f
        var downX = 0f
        var downY = 0f
        var isDragging = false
        var multiTouch = false
        var prevSpan = 0f
        var prevAngle = 0.0
        var prevMidY = 0f
        val dragSlop = 12f * density
        val tapRadius = 38f * density

        glView.setOnTouchListener { _, ev ->
            when (ev.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    renderer.cancelAnimation()
                    downX = ev.x
                    downY = ev.y
                    lastX = ev.x
                    lastY = ev.y
                    isDragging = false
                    multiTouch = false
                    true
                }
                MotionEvent.ACTION_POINTER_DOWN -> {
                    if (ev.pointerCount >= 2) {
                        renderer.cancelAnimation()
                        multiTouch = true
                        isDragging = true
                        val dx = ev.getX(1) - ev.getX(0)
                        val dy = ev.getY(1) - ev.getY(0)
                        prevSpan = hypot(dx, dy)
                        prevAngle = atan2(dy.toDouble(), dx.toDouble())
                        prevMidY = 0.5f * (ev.getY(0) + ev.getY(1))
                    }
                    true
                }
                MotionEvent.ACTION_MOVE -> {
                    if (ev.pointerCount >= 2) {
                        multiTouch = true
                        isDragging = true
                        val dx = ev.getX(1) - ev.getX(0)
                        val dy = ev.getY(1) - ev.getY(0)
                        val span = hypot(dx, dy)
                        val angle = atan2(dy.toDouble(), dx.toDouble())
                        val midY = 0.5f * (ev.getY(0) + ev.getY(1))

                        val cam = renderer.currentCamera()
                        val newDist = if (prevSpan > 10f && span > 10f) {
                            cam.distanceM * (prevSpan / span)
                        } else {
                            cam.distanceM
                        }
                        var deltaDeg = Math.toDegrees(angle - prevAngle).toFloat()
                        if (deltaDeg > 180f) deltaDeg -= 360f
                        if (deltaDeg < -180f) deltaDeg += 360f
                        val newAz = cam.azimuthDeg - deltaDeg
                        val newPitch = cam.pitchDeg + (midY - prevMidY) * 0.16f

                        renderer.setCameraImmediate(
                            cam.copy(azimuthDeg = newAz, pitchDeg = newPitch, distanceM = newDist)
                        )
                        prevSpan = span
                        prevAngle = angle
                        prevMidY = midY
                        glView.requestRender()
                    } else if (!multiTouch && ev.pointerCount == 1) {
                        val dx = ev.x - lastX
                        val dy = ev.y - lastY
                        if (hypot(ev.x - downX, ev.y - downY) > dragSlop) {
                            isDragging = true
                        }
                        val cam = renderer.currentCamera()
                        val azRad = Math.toRadians(cam.azimuthDeg.toDouble())
                        val rightX = cos(azRad).toFloat()
                        val rightY = -sin(azRad).toFloat()
                        val fwdX = sin(azRad).toFloat()
                        val fwdY = cos(azRad).toFloat()
                        val metersPerPx = cam.distanceM * 0.00125f

                        val newX = cam.targetX - rightX * dx * metersPerPx + fwdX * dy * metersPerPx
                        val newY = cam.targetY - rightY * dx * metersPerPx + fwdY * dy * metersPerPx
                        renderer.setCameraImmediate(cam.copy(targetX = newX, targetY = newY))
                        lastX = ev.x
                        lastY = ev.y
                        glView.requestRender()
                    }
                    true
                }
                MotionEvent.ACTION_POINTER_UP -> {
                    if (ev.pointerCount == 2) {
                        val keepIdx = if (ev.actionIndex == 0) 1 else 0
                        lastX = ev.getX(keepIdx)
                        lastY = ev.getY(keepIdx)
                    }
                    true
                }
                MotionEvent.ACTION_UP -> {
                    if (!multiTouch && !isDragging) {
                        val snap = renderer.latestSnapshot()
                        if (snap != null) {
                            var bestTarget: OverlayBadge? = null
                            var bestDist = tapRadius
                            for (t in tapTargets) {
                                val sp = Terrain3dMatrix.project(t.world, snap.mvp, snap.width, snap.height)
                                if (!sp.visible) continue
                                val d = hypot(sp.x - ev.x, sp.y - ev.y)
                                if (d < bestDist) {
                                    bestDist = d
                                    bestTarget = t
                                }
                            }
                            if (bestTarget != null) {
                                latestOnTap(bestTarget.nodeId, bestTarget.tapLabel)
                            }
                        }
                    }
                    true
                }
                else -> false
            }
        }
    }

    // Lifecycle management for GLSurfaceView
    DisposableEffect(lifecycleOwner, glView) {
        var resumed = false
        val observer = LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_RESUME -> {
                    if (!resumed) {
                        resumed = true
                        glView.onResume()
                        glView.requestRender()
                    }
                }
                Lifecycle.Event.ON_PAUSE -> {
                    if (resumed) {
                        resumed = false
                        glView.onPause()
                    }
                }
                else -> Unit
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose {
            lifecycleOwner.lifecycle.removeObserver(observer)
            if (resumed) {
                resumed = false
                glView.onPause()
            }
        }
    }

    Box(modifier = Modifier.fillMaxSize()) {
        AndroidView(
            modifier = Modifier.fillMaxSize(),
            factory = { glView },
        )

        // Screen-space crisp pill badges (orange Terrain Parks + Iris POIs) with greedy overlap cull
        val snap = overlaySnapshot
        if (snap != null && snap.width > 0 && snap.height > 0) {
            val placedRects = ArrayList<RectF>()
            val pillH = 26f * density
            val pillMargin = 4f * density

            for (badge in badges) {
                val sp = Terrain3dMatrix.project(badge.world, snap.mvp, snap.width, snap.height)
                if (!sp.visible || sp.x < 12f || sp.x > snap.width - 12f || sp.y < 12f || sp.y > snap.height - 12f) {
                    continue
                }
                val estW = (badge.label.length * 6.5f + 22f) * density
                val rect = RectF(
                    sp.x - estW * 0.5f - pillMargin,
                    sp.y - pillH * 0.5f - pillMargin,
                    sp.x + estW * 0.5f + pillMargin,
                    sp.y + pillH * 0.5f + pillMargin,
                )
                if (placedRects.any { RectF.intersects(it, rect) }) continue
                placedRects.add(rect)

                val bgColor = if (badge.isPark) Color(0xFFEA580C) else Color(0xFF6D4EB3)
                Box(
                    modifier = Modifier
                        .offset {
                            IntOffset(
                                x = (sp.x - estW * 0.5f).roundToInt(),
                                y = (sp.y - pillH * 0.5f).roundToInt(),
                            )
                        }
                        .clip(RoundedCornerShape(999.dp))
                        .background(bgColor)
                        .border(1.5.dp, Color.White, RoundedCornerShape(999.dp))
                        .padding(horizontal = 9.dp, vertical = 4.dp),
                ) {
                    Text(
                        text = badge.label,
                        color = Color.White,
                        fontSize = 11.sp,
                        fontWeight = FontWeight.Medium,
                        maxLines = 1,
                    )
                }
            }
        }
    }
}

private class Terrain3dRenderer(
    private val dem: DemElevationGrid,
    isDark: Boolean,
    private val onSnapshot: (ProjectedOverlaySnapshot) -> Unit,
) : GLSurfaceView.Renderer {
    private val staticLightMesh = Terrain3dMeshBuilder.buildTerrainMesh(
        dem = dem,
        exaggeration = TerrainCameraState.DEFAULT_EXAGGERATION,
        skirtColorRgba = floatArrayOf(0.796f, 0.835f, 0.882f, 1f),
    )
    private val staticDarkSkirt = Terrain3dMeshBuilder.buildTerrainMesh(
        dem = dem,
        exaggeration = TerrainCameraState.DEFAULT_EXAGGERATION,
        skirtColorRgba = floatArrayOf(0.153f, 0.153f, 0.165f, 1f),
    ).skirtVertices

    private val topVertBuf: FloatBuffer = staticLightMesh.topVertices.toDirectFloatBuffer()
    private val topIdxBuf: ShortBuffer = staticLightMesh.topIndices.toDirectShortBuffer()
    private val lightSkirtBuf: FloatBuffer = staticLightMesh.skirtVertices.toDirectFloatBuffer()
    private val darkSkirtBuf: FloatBuffer = staticDarkSkirt.toDirectFloatBuffer()

    private val pendingTexture = AtomicReference<Bitmap?>(null)
    private var activeTextureBitmap: Bitmap? = null
    private var texId: Int = 0

    private val pendingOverlays = AtomicReference<DynamicOverlayData?>(null)
    private var liftsBuf: FloatBuffer? = null
    private var liftsCount: Int = 0
    private var parksBuf: FloatBuffer? = null
    private var parksCount: Int = 0
    private var routeBuf: FloatBuffer? = null
    private var routeCount: Int = 0
    private var markersBuf: FloatBuffer? = null
    private var markersCount: Int = 0

    private var texProgram = 0
    private var texMvpLoc = 0
    private var texPosLoc = 0
    private var texUvLoc = 0
    private var texSamplerLoc = 0

    private var colorProgram = 0
    private var colorMvpLoc = 0
    private var colorPosLoc = 0
    private var colorColLoc = 0

    private var viewportWidth = 1
    private var viewportHeight = 1

    @Volatile
    private var darkMode: Boolean = isDark

    @Volatile
    private var camera: TerrainCameraState = TerrainCameraState.defaultForResort(dem)

    @Volatile
    private var lastSnapshotRef: ProjectedOverlaySnapshot? = null
    private var lastPostedMvp: FloatArray? = null
    private var lastPostedW = 0
    private var lastPostedH = 0

    private val animLock = Any()
    private var animActive = false
    private var animStartCam: TerrainCameraState = camera
    private var animTargetCam: TerrainCameraState = camera
    private var animStartMs = 0L
    private var animDurationMs = 550L

    @Volatile
    private var hostView: GLSurfaceView? = null

    fun attachHostView(view: GLSurfaceView?) {
        hostView = view
    }

    fun currentCamera(): TerrainCameraState = camera
    fun latestSnapshot(): ProjectedOverlaySnapshot? = lastSnapshotRef

    fun setDarkMode(dark: Boolean) {
        darkMode = dark
    }

    fun setPendingTexture(bitmap: Bitmap) {
        val oldPending = pendingTexture.getAndSet(bitmap)
        if (oldPending != null && oldPending !== activeTextureBitmap && !oldPending.isRecycled) {
            oldPending.recycle()
        }
    }

    fun setOverlayData(data: DynamicOverlayData) {
        pendingOverlays.set(data)
    }

    fun setCameraImmediate(next: TerrainCameraState) {
        camera = next.clamped(dem)
    }

    fun animateCameraTo(target: TerrainCameraState, durationMs: Long = 550L) {
        synchronized(animLock) {
            animStartCam = camera
            animTargetCam = target.clamped(dem)
            animStartMs = System.currentTimeMillis()
            animDurationMs = durationMs.coerceAtLeast(100L)
            animActive = true
        }
    }

    fun cancelAnimation() {
        synchronized(animLock) {
            animActive = false
        }
    }

    override fun onSurfaceCreated(gl: GL10?, config: EGLConfig?) {
        GLES20.glEnable(GLES20.GL_DEPTH_TEST)
        GLES20.glDepthFunc(GLES20.GL_LEQUAL)
        GLES20.glEnable(GLES20.GL_BLEND)
        GLES20.glBlendFunc(GLES20.GL_SRC_ALPHA, GLES20.GL_ONE_MINUS_SRC_ALPHA)
        GLES20.glDisable(GLES20.GL_CULL_FACE)

        texProgram = linkProgram(TERRAIN_TEX_VERTEX_SHADER, TERRAIN_TEX_FRAGMENT_SHADER)
        texMvpLoc = GLES20.glGetUniformLocation(texProgram, "uMvp")
        texPosLoc = GLES20.glGetAttribLocation(texProgram, "aPos")
        texUvLoc = GLES20.glGetAttribLocation(texProgram, "aUv")
        texSamplerLoc = GLES20.glGetUniformLocation(texProgram, "uTex")

        colorProgram = linkProgram(COLOR_VERTEX_SHADER, COLOR_FRAGMENT_SHADER)
        colorMvpLoc = GLES20.glGetUniformLocation(colorProgram, "uMvp")
        colorPosLoc = GLES20.glGetAttribLocation(colorProgram, "aPos")
        colorColLoc = GLES20.glGetAttribLocation(colorProgram, "aColor")

        val ids = IntArray(1)
        GLES20.glGenTextures(1, ids, 0)
        texId = ids[0]
        GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, texId)
        GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_MIN_FILTER, GLES20.GL_LINEAR)
        GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_MAG_FILTER, GLES20.GL_LINEAR)
        GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_WRAP_S, GLES20.GL_CLAMP_TO_EDGE)
        GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_WRAP_T, GLES20.GL_CLAMP_TO_EDGE)

        // Re-upload active bitmap after context recreation (e.g. screen lock/unlock)
        val curBmp = activeTextureBitmap
        if (curBmp != null && !curBmp.isRecycled) {
            GLUtils.texImage2D(GLES20.GL_TEXTURE_2D, 0, curBmp, 0)
        }
    }

    override fun onSurfaceChanged(gl: GL10?, width: Int, height: Int) {
        viewportWidth = width.coerceAtLeast(1)
        viewportHeight = height.coerceAtLeast(1)
        GLES20.glViewport(0, 0, viewportWidth, viewportHeight)
    }

    override fun onDrawFrame(gl: GL10?) {
        // Advance smooth camera animation if running
        var stillAnimating = false
        synchronized(animLock) {
            if (animActive) {
                val elapsed = (System.currentTimeMillis() - animStartMs).coerceAtLeast(0L)
                val rawT = (elapsed.toFloat() / animDurationMs.toFloat()).coerceIn(0f, 1f)
                val eased = 1f - (1f - rawT) * (1f - rawT) * (1f - rawT)
                camera = TerrainCameraState.lerp(animStartCam, animTargetCam, eased)
                if (rawT >= 1f) {
                    animActive = false
                } else {
                    stillAnimating = true
                }
            }
        }

        // Upload any newly baked texture safely on GL thread
        val nextBmp = pendingTexture.getAndSet(null)
        if (nextBmp != null && !nextBmp.isRecycled) {
            GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, texId)
            GLUtils.texImage2D(GLES20.GL_TEXTURE_2D, 0, nextBmp, 0)
            val prev = activeTextureBitmap
            activeTextureBitmap = nextBmp
            if (prev != null && prev !== nextBmp && !prev.isRecycled) {
                prev.recycle()
            }
        }

        // Swap any updated overlay geometry buffers safely on GL thread
        val nextOverlays = pendingOverlays.getAndSet(null)
        if (nextOverlays != null) {
            liftsBuf = nextOverlays.liftsVerts.toDirectFloatBufferOrNull()
            liftsCount = nextOverlays.liftsVerts.size / 7
            parksBuf = nextOverlays.parksVerts.toDirectFloatBufferOrNull()
            parksCount = nextOverlays.parksVerts.size / 7
            routeBuf = nextOverlays.routeVerts.toDirectFloatBufferOrNull()
            routeCount = nextOverlays.routeVerts.size / 7
            markersBuf = nextOverlays.markersVerts.toDirectFloatBufferOrNull()
            markersCount = nextOverlays.markersVerts.size / 7
        }

        if (darkMode) {
            GLES20.glClearColor(0.071f, 0.078f, 0.094f, 1f) // #121418
        } else {
            GLES20.glClearColor(0.922f, 0.945f, 0.969f, 1f) // #EBF1F7
        }
        GLES20.glClear(GLES20.GL_COLOR_BUFFER_BIT or GLES20.GL_DEPTH_BUFFER_BIT)

        val mvp = Terrain3dMatrix.buildMvp(camera, viewportWidth, viewportHeight)

        // 1. Textured DEM terrain mesh
        if (activeTextureBitmap != null) {
            GLES20.glUseProgram(texProgram)
            GLES20.glUniformMatrix4fv(texMvpLoc, 1, false, mvp, 0)
            GLES20.glActiveTexture(GLES20.GL_TEXTURE0)
            GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, texId)
            GLES20.glUniform1i(texSamplerLoc, 0)

            topVertBuf.position(0)
            GLES20.glEnableVertexAttribArray(texPosLoc)
            GLES20.glVertexAttribPointer(texPosLoc, 3, GLES20.GL_FLOAT, false, 5 * 4, topVertBuf)

            topVertBuf.position(3)
            GLES20.glEnableVertexAttribArray(texUvLoc)
            GLES20.glVertexAttribPointer(texUvLoc, 2, GLES20.GL_FLOAT, false, 5 * 4, topVertBuf)

            topIdxBuf.position(0)
            GLES20.glDrawElements(
                GLES20.GL_TRIANGLES,
                staticLightMesh.topIndices.size,
                GLES20.GL_UNSIGNED_SHORT,
                topIdxBuf,
            )

            GLES20.glDisableVertexAttribArray(texPosLoc)
            GLES20.glDisableVertexAttribArray(texUvLoc)
        }

        // 2. Vertex-colored 3D geometry layers
        GLES20.glUseProgram(colorProgram)
        GLES20.glUniformMatrix4fv(colorMvpLoc, 1, false, mvp, 0)

        val skirtBuf = if (darkMode) darkSkirtBuf else lightSkirtBuf
        drawColorTriangles(skirtBuf, staticLightMesh.skirtVertices.size / 7)
        liftsBuf?.let { drawColorTriangles(it, liftsCount) }
        parksBuf?.let { drawColorTriangles(it, parksCount) }
        routeBuf?.let { drawColorTriangles(it, routeCount) }
        markersBuf?.let { drawColorTriangles(it, markersCount) }

        val snap = ProjectedOverlaySnapshot(mvp.copyOf(), viewportWidth, viewportHeight)
        lastSnapshotRef = snap
        if (shouldPostSnapshot(mvp, viewportWidth, viewportHeight)) {
            lastPostedMvp = mvp.copyOf()
            lastPostedW = viewportWidth
            lastPostedH = viewportHeight
            onSnapshot(snap)
        }

        if (stillAnimating) {
            hostView?.requestRender()
        }
    }

    private fun shouldPostSnapshot(mvp: FloatArray, w: Int, h: Int): Boolean {
        val prev = lastPostedMvp ?: return true
        if (w != lastPostedW || h != lastPostedH) return true
        for (i in 0 until 16) {
            if (abs(mvp[i] - prev[i]) > 1e-4f) return true
        }
        return false
    }

    private fun drawColorTriangles(buf: FloatBuffer, vertexCount: Int) {
        if (vertexCount <= 0) return
        buf.position(0)
        GLES20.glEnableVertexAttribArray(colorPosLoc)
        GLES20.glVertexAttribPointer(colorPosLoc, 3, GLES20.GL_FLOAT, false, 7 * 4, buf)
        buf.position(3)
        GLES20.glEnableVertexAttribArray(colorColLoc)
        GLES20.glVertexAttribPointer(colorColLoc, 4, GLES20.GL_FLOAT, false, 7 * 4, buf)
        GLES20.glDrawArrays(GLES20.GL_TRIANGLES, 0, vertexCount)
        GLES20.glDisableVertexAttribArray(colorPosLoc)
        GLES20.glDisableVertexAttribArray(colorColLoc)
    }

    private fun compileShader(type: Int, src: String): Int {
        val s = GLES20.glCreateShader(type)
        GLES20.glShaderSource(s, src)
        GLES20.glCompileShader(s)
        return s
    }

    private fun linkProgram(vsSrc: String, fsSrc: String): Int {
        val vs = compileShader(GLES20.GL_VERTEX_SHADER, vsSrc)
        val fs = compileShader(GLES20.GL_FRAGMENT_SHADER, fsSrc)
        val prog = GLES20.glCreateProgram()
        GLES20.glAttachShader(prog, vs)
        GLES20.glAttachShader(prog, fs)
        GLES20.glLinkProgram(prog)
        GLES20.glDeleteShader(vs)
        GLES20.glDeleteShader(fs)
        return prog
    }
}

private fun buildDynamicOverlayData(
    pack: LoadedResortPack,
    status: MergedStatus,
    activeRoute: SkiRoute?,
    gpsFix: GpsFix?,
    issueFlags: List<MapIssueFlag>,
): DynamicOverlayData {
    val dem = pack.demGrid

    val liftsFloats = ArrayList<Float>()
    val openCableRgba = floatArrayOf(0.216f, 0.255f, 0.318f, 0.96f) // #374151
    val closedCableRgba = floatArrayOf(0.580f, 0.639f, 0.722f, 0.65f) // #94A3B8
    val openTowerRgba = floatArrayOf(0.294f, 0.333f, 0.388f, 0.90f) // #4B5563
    val closedTowerRgba = floatArrayOf(0.580f, 0.639f, 0.722f, 0.55f)

    for (edge in pack.graph.liftEdges) {
        if (edge.coords.size < 2) continue
        val key = edge.statusKey ?: edge.liftId ?: ""
        val isOpen = status.isLiftOpen(key)
        val resampled = resampleLatLon(edge.coords, stepM = 36.0)
        val groundZs = resampled.map { dem.latLonToWorld(it.lat, it.lon, zOffsetM = 0f).z }
        val cablePts = resampled.map { dem.latLonToWorld(it.lat, it.lon, zOffsetM = 14f) }
        liftsFloats.addAllArray(
            Terrain3dMeshBuilder.buildRibbonVertices(
                cablePts,
                halfWidthM = 3.2f,
                rgba = if (isOpen) openCableRgba else closedCableRgba,
            )
        )
        liftsFloats.addAllArray(
            Terrain3dMeshBuilder.buildLiftTowersVertices(
                cablePts,
                groundZs,
                halfWidthM = 1.6f,
                rgba = if (isOpen) openTowerRgba else closedTowerRgba,
                spacingM = 140f,
            )
        )
    }

    // Orange terrain parks ribbons + beacon discs
    val parksFloats = ArrayList<Float>()
    val parkOrangeRgba = floatArrayOf(0.976f, 0.451f, 0.086f, 0.96f) // #F97316
    val parkBeaconRgba = floatArrayOf(0.918f, 0.345f, 0.047f, 1.0f) // #EA580C
    val parksArr = JSONObject(pack.parksGeoJson).getJSONArray("features")
    for (i in 0 until parksArr.length()) {
        val geom = parksArr.getJSONObject(i).getJSONObject("geometry")
        val coordsArr = when (geom.getString("type")) {
            "LineString" -> geom.getJSONArray("coordinates")
            "Polygon" -> geom.getJSONArray("coordinates").getJSONArray(0)
            else -> continue
        }
        val pts = ArrayList<LatLon>(coordsArr.length())
        for (j in 0 until coordsArr.length()) {
            val c = coordsArr.getJSONArray(j)
            pts.add(LatLon(c.getDouble(1), c.getDouble(0)))
        }
        if (pts.size >= 2) {
            val resampled = resampleLatLon(pts, stepM = 28.0)
            val worldPts = resampled.map { dem.latLonToWorld(it.lat, it.lon, zOffsetM = 5.5f) }
            parksFloats.addAllArray(
                Terrain3dMeshBuilder.buildRibbonVertices(worldPts, halfWidthM = 7.5f, rgba = parkOrangeRgba)
            )
        }
    }
    for (park in pack.graph.terrainParks.values) {
        val center = dem.latLonToWorld(park.lat, park.lon, zOffsetM = 9f)
        parksFloats.addAllArray(
            Terrain3dMeshBuilder.buildDiscVertices(center, radiusM = 18f, segments = 16, rgba = parkBeaconRgba)
        )
    }

    // Active route: Iris ski ribbons + elevated vivid Red lift cables & red towers
    val routeFloats = ArrayList<Float>()
    if (activeRoute != null) {
        val whiteRgba = floatArrayOf(1f, 1f, 1f, 0.98f)
        val irisRgba = floatArrayOf(0.427f, 0.306f, 0.702f, 1f) // #6D4EB3
        val redLiftRgba = floatArrayOf(0.863f, 0.149f, 0.149f, 1f) // #DC2626
        val redTowerRgba = floatArrayOf(0.702f, 0.196f, 0.196f, 0.96f) // #B33232

        for (seg in RouteGeometry.splitSegments(pack.graph, activeRoute)) {
            if (seg.coords.size < 2) continue
            val resampled = resampleLatLon(seg.coords, stepM = 26.0)
            if (seg.isLift) {
                val groundZs = resampled.map { dem.latLonToWorld(it.lat, it.lon, zOffsetM = 0f).z }
                val casingPts = resampled.map { dem.latLonToWorld(it.lat, it.lon, zOffsetM = 20.5f) }
                val cablePts = resampled.map { dem.latLonToWorld(it.lat, it.lon, zOffsetM = 22.5f) }
                routeFloats.addAllArray(
                    Terrain3dMeshBuilder.buildRibbonVertices(casingPts, halfWidthM = 11.5f, rgba = whiteRgba)
                )
                routeFloats.addAllArray(
                    Terrain3dMeshBuilder.buildRibbonVertices(cablePts, halfWidthM = 7.5f, rgba = redLiftRgba)
                )
                routeFloats.addAllArray(
                    Terrain3dMeshBuilder.buildLiftTowersVertices(
                        cablePts,
                        groundZs,
                        halfWidthM = 2.4f,
                        rgba = redTowerRgba,
                        spacingM = 130f,
                    )
                )
            } else {
                val casingPts = resampled.map { dem.latLonToWorld(it.lat, it.lon, zOffsetM = 7f) }
                val linePts = resampled.map { dem.latLonToWorld(it.lat, it.lon, zOffsetM = 9f) }
                routeFloats.addAllArray(
                    Terrain3dMeshBuilder.buildRibbonVertices(casingPts, halfWidthM = 11f, rgba = whiteRgba)
                )
                routeFloats.addAllArray(
                    Terrain3dMeshBuilder.buildRibbonVertices(linePts, halfWidthM = 6.5f, rgba = irisRgba)
                )
            }
        }
    }

    // Issue flags + GPS puck
    val markersFloats = ArrayList<Float>()
    val flagRgba = floatArrayOf(0.851f, 0.467f, 0.024f, 1f) // #D97706
    for (f in issueFlags) {
        val c = dem.latLonToWorld(f.lat, f.lon, zOffsetM = 10f)
        markersFloats.addAllArray(
            Terrain3dMeshBuilder.buildDiscVertices(c, radiusM = 16f, segments = 14, rgba = flagRgba)
        )
    }
    if (gpsFix != null) {
        val outer = dem.latLonToWorld(gpsFix.lat, gpsFix.lon, zOffsetM = 11.5f)
        val inner = dem.latLonToWorld(gpsFix.lat, gpsFix.lon, zOffsetM = 12.8f)
        markersFloats.addAllArray(
            Terrain3dMeshBuilder.buildDiscVertices(outer, radiusM = 22f, segments = 18, rgba = floatArrayOf(1f, 1f, 1f, 1f))
        )
        markersFloats.addAllArray(
            Terrain3dMeshBuilder.buildDiscVertices(
                inner,
                radiusM = 14f,
                segments = 18,
                rgba = floatArrayOf(0.427f, 0.306f, 0.702f, 1f),
            )
        )
    }

    return DynamicOverlayData(
        liftsVerts = liftsFloats.toFloatArray(),
        parksVerts = parksFloats.toFloatArray(),
        routeVerts = routeFloats.toFloatArray(),
        markersVerts = markersFloats.toFloatArray(),
    )
}

private fun resampleLatLon(coords: List<LatLon>, stepM: Double): List<LatLon> {
    if (coords.size < 2) return coords
    val out = ArrayList<LatLon>(coords.size * 2)
    out.add(coords.first())
    for (i in 0 until coords.size - 1) {
        val a = coords[i]
        val b = coords[i + 1]
        val d = org.ko6lvm.skinav.core.model.GeoMath.haversineM(a, b)
        val steps = (d / stepM).toInt().coerceAtLeast(1)
        for (s in 1..steps) {
            val t = s.toDouble() / steps.toDouble()
            out.add(LatLon(a.lat + (b.lat - a.lat) * t, a.lon + (b.lon - a.lon) * t))
        }
    }
    return out
}

private fun buildOverlayBadges(pack: LoadedResortPack): List<OverlayBadge> {
    val list = ArrayList<OverlayBadge>()
    for (park in pack.graph.terrainParks.values) {
        list.add(
            OverlayBadge(
                id = park.id,
                label = park.name,
                nodeId = park.accessNodeId,
                tapLabel = park.name,
                world = pack.demGrid.latLonToWorld(park.lat, park.lon, zOffsetM = 28f),
                isPark = true,
                priority = 0,
            )
        )
    }
    for (poi in pack.graph.pois.values) {
        val shortLabel = when (poi.id) {
            "poi:day-lodge" -> "Day Lodge"
            "poi:main-parking" -> "Parking"
            "poi:village-shuttle" -> "Shuttle"
            "poi:lodge-restrooms" -> "WC"
            "poi:ski-patrol" -> "Patrol"
            "poi:lodge-dining" -> "Food"
            "poi:mokelumne-summit" -> "Summit"
            else -> poi.name.take(12)
        }
        list.add(
            OverlayBadge(
                id = poi.id,
                label = shortLabel,
                nodeId = poi.nodeId,
                tapLabel = poi.name,
                world = pack.demGrid.latLonToWorld(poi.lat, poi.lon, zOffsetM = 30f),
                isPark = false,
                priority = 1,
            )
        )
    }
    return list.sortedBy { it.priority }
}

private fun buildTapTargets(pack: LoadedResortPack): List<OverlayBadge> {
    val targets = ArrayList<OverlayBadge>(buildOverlayBadges(pack))
    for (lift in pack.graph.lifts.values) {
        val node = pack.graph.nodes[lift.baseNodeId] ?: continue
        targets.add(
            OverlayBadge(
                id = lift.id,
                label = lift.name,
                nodeId = lift.baseNodeId,
                tapLabel = "${lift.name} Base",
                world = pack.demGrid.latLonToWorld(node.lat, node.lon, zOffsetM = 12f),
                isPark = false,
                priority = 2,
            )
        )
    }
    for (trail in pack.graph.trails.values) {
        val node = pack.graph.nodes[trail.topNodeId] ?: continue
        targets.add(
            OverlayBadge(
                id = trail.id,
                label = trail.name,
                nodeId = trail.topNodeId,
                tapLabel = "Top of ${trail.name}",
                world = pack.demGrid.latLonToWorld(node.lat, node.lon, zOffsetM = 8f),
                isPark = false,
                priority = 3,
            )
        )
    }
    return targets
}

private fun ArrayList<Float>.addAllArray(arr: FloatArray) {
    ensureCapacity(size + arr.size)
    for (v in arr) add(v)
}

private fun FloatArray.toDirectFloatBuffer(): FloatBuffer =
    ByteBuffer.allocateDirect(size * 4).order(ByteOrder.nativeOrder()).asFloatBuffer().apply {
        put(this@toDirectFloatBuffer)
        position(0)
    }

private fun FloatArray.toDirectFloatBufferOrNull(): FloatBuffer? =
    if (isEmpty()) null else toDirectFloatBuffer()

private fun ShortArray.toDirectShortBuffer(): ShortBuffer =
    ByteBuffer.allocateDirect(size * 2).order(ByteOrder.nativeOrder()).asShortBuffer().apply {
        put(this@toDirectShortBuffer)
        position(0)
    }
