package org.ko6lvm.skinav.state

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import androidx.core.content.ContextCompat
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import org.ko6lvm.skinav.BuildConfig
import org.ko6lvm.skinav.core.feedback.IssueTag
import org.ko6lvm.skinav.core.feedback.MapIssueFlag
import org.ko6lvm.skinav.core.model.Difficulty
import org.ko6lvm.skinav.core.model.GeoMath
import org.ko6lvm.skinav.core.model.LatLon
import org.ko6lvm.skinav.core.nav.*
import org.ko6lvm.skinav.core.routing.*
import org.ko6lvm.skinav.core.sim.RouteSimulator
import org.ko6lvm.skinav.core.status.*
import org.ko6lvm.skinav.data.AssetPackLoader
import org.ko6lvm.skinav.data.LoadedResortPack
import org.ko6lvm.skinav.data.LocalStore
import org.ko6lvm.skinav.data.MapThemeMode
import org.ko6lvm.skinav.data.StatusApiClient
import org.ko6lvm.skinav.nav.NavigationForegroundService
import org.ko6lvm.skinav.nav.VoiceAnnouncer
import java.util.UUID

data class InspectedFeature(
    val kind: String,
    val id: String,
    val title: String,
    val subtitle: String,
    val routeNodeId: String,
    val routeLabel: String,
    val statusKey: String? = null,
    val isLift: Boolean = false,
    val isOpen: Boolean = true,
    val difficulty: Difficulty? = null,
    val badgeLabel: String? = null,
)

data class SkiNavUiState(
    val pack: LoadedResortPack,
    val prefs: RoutePreferences,
    val status: MergedStatus,
    val workerUrl: String,
    val isRefreshingStatus: Boolean = false,
    val statusMessage: String? = null,
    val voiceEnabled: Boolean = false,
    val headingUp: Boolean = false,
    val is3dView: Boolean = true,
    val mapThemeMode: MapThemeMode = MapThemeMode.AUTO,
    val inspectedFeature: InspectedFeature? = null,
    val customStartNodeId: String? = null,
    val previewRoute: SkiRoute? = null,
    val activeNav: NavUpdate? = null,
    val lastGpsFix: GpsFix? = null,
    val runs: List<NavigatedRunRecord> = emptyList(),
    val issueFlags: List<MapIssueFlag> = emptyList(),
    val snackbarMessage: String? = null,
)

class AppController(private val appContext: Context) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val store = LocalStore(appContext)
    private val statusApi = StatusApiClient()
    private val voice = VoiceAnnouncer(appContext)

    val pack: LoadedResortPack = AssetPackLoader.loadPack(appContext, "bear-valley")
    private val graph = pack.graph
    private val engine = NavigationEngine(graph)

    private var remoteSnapshot: RemoteStatusSnapshot? = store.loadRemoteStatusSnapshot()
    private var manualLifts: MutableMap<String, ManualOverride> = store.loadManualOverrides("lifts").toMutableMap()
    private var manualTrails: MutableMap<String, ManualOverride> = store.loadManualOverrides("trails").toMutableMap()
    private var simJob: Job? = null
    private var isSimulating: Boolean = false

    private val _state = MutableStateFlow(
        SkiNavUiState(
            pack = pack,
            prefs = store.loadPreferences(),
            status = mergeNow(),
            workerUrl = store.loadWorkerUrl(),
            voiceEnabled = store.loadVoiceEnabled(),
            is3dView = store.loadIs3dView(),
            mapThemeMode = store.loadMapThemeMode(),
            runs = store.loadNavigatedRuns(),
            issueFlags = store.loadIssueFlags(),
        )
    )
    val state: StateFlow<SkiNavUiState> = _state.asStateFlow()

    init {
        NavigationForegroundService.onLocationFix = { fix -> onGpsFix(fix) }
        refreshRemoteStatus(silent = true)
    }

    private fun mergeNow(): MergedStatus = StatusMerger.merge(
        timezone = graph.manifest.timezone,
        remote = remoteSnapshot,
        manualLifts = manualLifts,
        manualTrails = manualTrails,
        nowEpochMs = System.currentTimeMillis(),
    )

    fun updatePreferences(transform: (RoutePreferences) -> RoutePreferences) {
        val next = transform(_state.value.prefs)
        store.savePreferences(next)
        _state.update { it.copy(prefs = next) }
        _state.value.previewRoute?.let { prev ->
            previewRouteTo(prev.destinationNodeId, prev.destinationLabel)
        }
    }

    fun setCustomStart(nodeId: String?) {
        _state.update { it.copy(customStartNodeId = nodeId) }
        _state.value.previewRoute?.let { prev ->
            previewRouteTo(prev.destinationNodeId, prev.destinationLabel)
        }
    }

    fun toggleVoice() {
        val next = !_state.value.voiceEnabled
        store.saveVoiceEnabled(next)
        _state.update { it.copy(voiceEnabled = next, snackbarMessage = if (next) "Voice cues on" else "Voice cues muted") }
    }

    fun toggleHeadingUp() {
        _state.update { it.copy(headingUp = !it.headingUp) }
    }

    fun toggle3dView() {
        val next = !_state.value.is3dView
        store.saveIs3dView(next)
        _state.update { it.copy(is3dView = next) }
    }

    fun setMapThemeMode(mode: MapThemeMode) {
        store.saveMapThemeMode(mode)
        _state.update { it.copy(mapThemeMode = mode) }
    }

    fun inspectFeature(kind: String, id: String) {
        val st = _state.value.status
        val inspected = when (kind) {
            "poi" -> graph.pois[id]?.let { poi ->
                InspectedFeature(
                    kind = "poi",
                    id = poi.id,
                    title = poi.name,
                    subtitle = poi.description,
                    routeNodeId = poi.nodeId,
                    routeLabel = poi.name,
                    badgeLabel = poi.category.label,
                )
            }
            "park" -> graph.terrainParks[id]?.let { park ->
                InspectedFeature(
                    kind = "park",
                    id = park.id,
                    title = park.name,
                    subtitle = park.description,
                    routeNodeId = park.accessNodeId,
                    routeLabel = park.name,
                    difficulty = park.difficulty,
                    badgeLabel = "Park",
                )
            }
            "lift" -> graph.lifts[id]?.let { lift ->
                val open = st.isLiftOpen(lift.statusKey)
                InspectedFeature(
                    kind = "lift",
                    id = lift.id,
                    title = lift.name,
                    subtitle = "${lift.type.label} · ${kotlin.math.round(lift.verticalM * 3.28084).toInt()} ft vert · ${if (open) "Open" else "Closed"}",
                    routeNodeId = lift.baseNodeId,
                    routeLabel = "${lift.name} Base",
                    statusKey = lift.statusKey,
                    isLift = true,
                    isOpen = open,
                    badgeLabel = "Lift",
                )
            }
            else -> graph.trails[id]?.let { trail ->
                val open = st.isTrailOpen(trail.statusKey)
                val groomed = trail.statusKey in st.groomedTrails
                val meta = buildList {
                    add(trail.difficulty.label)
                    add(if (open) "Open" else "Closed")
                    if (groomed) add("Groomed")
                    if (trail.isVillageSide) add("Village Side")
                    add("${kotlin.math.round(trail.lengthM).toInt()} m")
                }.joinToString(" · ")
                InspectedFeature(
                    kind = "trail",
                    id = trail.id,
                    title = trail.name,
                    subtitle = meta,
                    routeNodeId = trail.topNodeId,
                    routeLabel = "Top of ${trail.name}",
                    statusKey = trail.statusKey,
                    isLift = false,
                    isOpen = open,
                    difficulty = trail.difficulty,
                )
            }
        }
        _state.update { it.copy(inspectedFeature = inspected) }
    }

    fun dismissInspect() {
        _state.update { it.copy(inspectedFeature = null) }
    }

    fun routeToInspected() {
        val f = _state.value.inspectedFeature ?: return
        _state.update { it.copy(inspectedFeature = null) }
        previewRouteTo(f.routeNodeId, f.routeLabel)
    }

    fun toggleInspectedClosed() {
        val f = _state.value.inspectedFeature ?: return
        val key = f.statusKey ?: return
        val nextOpen = !f.isOpen
        if (f.isLift) {
            toggleLiftManual(key, nextOpen)
        } else {
            toggleTrailManual(key, nextOpen)
        }
        inspectFeature(f.kind, f.id)
    }

    fun previewBackToLodge() {
        val lodge = graph.manifest.primaryLodgePoiId
        previewRouteTo(lodge, graph.pois[lodge]?.name ?: "Day Lodge")
    }

    fun previewRouteTo(destinationNodeId: String, destLabel: String? = null) {
        val st = _state.value
        val startId = st.customStartNodeId ?: SkiRouter.resolveDefaultStart(
            graph = graph,
            gpsPoint = st.lastGpsFix?.point,
            activeLiftId = st.activeNav?.activeLiftId,
        )
        val merged = mergeNow()
        val route = SkiRouter.findRoute(
            graph = graph,
            startNodeId = startId,
            destinationNodeId = destinationNodeId,
            prefs = st.prefs,
            status = merged,
            nowEpochMs = System.currentTimeMillis(),
            destinationLabelOverride = destLabel,
        )
        _state.update {
            it.copy(
                status = merged,
                inspectedFeature = null,
                previewRoute = route,
                snackbarMessage = if (route == null) "No open route matches current filters" else null,
            )
        }
    }

    fun dismissPreview() {
        _state.update { it.copy(previewRoute = null) }
    }

    fun hasLocationPermission(): Boolean =
        ContextCompat.checkSelfPermission(appContext, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED ||
            ContextCompat.checkSelfPermission(appContext, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED

    fun startNavigation(route: SkiRoute, simulate: Boolean = false): Boolean {
        if (!simulate && !hasLocationPermission()) {
            _state.update { it.copy(snackbarMessage = "Grant location permission to start navigation") }
            return false
        }
        stopSimulation()
        val now = System.currentTimeMillis()
        engine.start(route, now)
        val firstStep = route.steps.firstOrNull()
        val initialUpdate = NavUpdate(
            route = route,
            motionState = NavMotionState.SKIING,
            currentStep = firstStep ?: NavStep(0, NavAction.DEPART, "Start", "", emptyList(), 0.0, 0.0, null, null, route.polyline.firstOrNull() ?: LatLon(38.49259, -120.04425)),
            nextStep = route.steps.getOrNull(1),
            distanceToNextStepM = firstStep?.distanceM ?: 0.0,
            remainingDurationSec = route.totalDurationSec,
            activeLiftId = null,
            liftEtaSec = null,
            useLowPowerGps = false,
            didReroute = false,
            voiceCue = null,
            completedRecord = null,
        )
        _state.update { it.copy(previewRoute = null, inspectedFeature = null, activeNav = initialUpdate) }
        if (simulate && BuildConfig.DEBUG) {
            startSimulation(route)
        } else {
            NavigationForegroundService.start(
                appContext,
                initialUpdate.currentStep.title,
                initialUpdate.currentStep.subtitle,
            )
        }
        return true
    }

    fun stopNavigation() {
        val wasSimulating = isSimulating
        stopSimulation()
        engine.stop()
        if (!wasSimulating) {
            NavigationForegroundService.stop(appContext)
        }
        _state.update { it.copy(activeNav = null) }
    }

    fun forceReroute() {
        val nav = _state.value.activeNav ?: return
        val fix = _state.value.lastGpsFix ?: return
        val nearest = graph.nearestNode(fix.lat, fix.lon, 500.0)?.first ?: return
        val merged = mergeNow()
        val next = SkiRouter.findRoute(
            graph = graph,
            startNodeId = nearest.id,
            destinationNodeId = nav.route.destinationNodeId,
            prefs = _state.value.prefs,
            status = merged,
            nowEpochMs = System.currentTimeMillis(),
            startLabelOverride = "Current location",
            destinationLabelOverride = nav.route.destinationLabel,
        )
        if (next != null) {
            engine.start(next, System.currentTimeMillis())
            _state.update {
                it.copy(
                    status = merged,
                    activeNav = nav.copy(
                        route = next,
                        currentStep = next.steps.first(),
                        nextStep = next.steps.getOrNull(1),
                        remainingDurationSec = next.totalDurationSec,
                        didReroute = true,
                    ),
                    snackbarMessage = "Route updated",
                )
            }
        }
    }

    fun markCurrentSegmentClosedAndReroute() {
        val nav = _state.value.activeNav ?: return
        val cur = nav.currentStep
        val now = System.currentTimeMillis()
        if (cur.liftId != null) {
            manualLifts[cur.liftId!!] = ManualOverride(isOpen = false, setAtEpochMs = now)
            store.saveManualOverrides("lifts", manualLifts)
        } else {
            val edge = cur.edgeIds.firstOrNull()?.let { graph.edgesById[it] }
            val key = edge?.statusKey ?: edge?.trailId
            if (key != null) {
                manualTrails[key] = ManualOverride(isOpen = false, setAtEpochMs = now)
                store.saveManualOverrides("trails", manualTrails)
            }
        }
        _state.update { it.copy(status = mergeNow()) }
        forceReroute()
    }

    fun toggleLiftManual(statusKey: String, isOpen: Boolean) {
        manualLifts[statusKey] = ManualOverride(isOpen = isOpen, setAtEpochMs = System.currentTimeMillis())
        store.saveManualOverrides("lifts", manualLifts)
        _state.update { it.copy(status = mergeNow()) }
    }

    fun toggleTrailManual(statusKey: String, isOpen: Boolean) {
        manualTrails[statusKey] = ManualOverride(isOpen = isOpen, setAtEpochMs = System.currentTimeMillis())
        store.saveManualOverrides("trails", manualTrails)
        _state.update { it.copy(status = mergeNow()) }
    }

    fun clearManualOverrides() {
        manualLifts.clear()
        manualTrails.clear()
        store.saveManualOverrides("lifts", manualLifts)
        store.saveManualOverrides("trails", manualTrails)
        _state.update { it.copy(status = mergeNow(), snackbarMessage = "Manual overrides cleared") }
    }

    fun saveWorkerUrl(url: String) {
        store.saveWorkerUrl(url)
        _state.update { it.copy(workerUrl = url.trim()) }
    }

    fun refreshRemoteStatus(silent: Boolean = false) {
        val url = _state.value.workerUrl.trim()
        if (url.isEmpty()) {
            if (!silent) {
                _state.update { it.copy(statusMessage = "Set a Status Worker URL to sync live Icecoast status") }
            }
            return
        }
        if (!silent) {
            _state.update { it.copy(isRefreshingStatus = true, statusMessage = null) }
        }
        scope.launch {
            try {
                val (rawJson, snapshot) = withContext(Dispatchers.IO) {
                    statusApi.fetchStatus(url, graph.manifest.resortId)
                }
                store.saveRemoteStatusJson(rawJson)
                remoteSnapshot = snapshot
                val merged = mergeNow()
                _state.update {
                    it.copy(
                        isRefreshingStatus = false,
                        status = merged,
                        statusMessage = if (silent) it.statusMessage else "Synced ${snapshot.lifts.size} lifts, ${snapshot.trails.size} trails",
                    )
                }
            } catch (e: Exception) {
                _state.update {
                    it.copy(
                        isRefreshingStatus = false,
                        statusMessage = if (silent) it.statusMessage else "Sync failed: ${e.message ?: "offline"}",
                    )
                }
            }
        }
    }

    fun addIssueFlag(tag: IssueTag, note: String) {
        val fix = _state.value.lastGpsFix
        val pt = fix?.point ?: LatLon(38.49259, -120.04425)
        val ele = fix?.eleM ?: 2370.0
        val nearestEdge = graph.edges.minByOrNull { GeoMath.projectToPolyline(pt, it.coords).distanceM }
        val flag = MapIssueFlag(
            id = UUID.randomUUID().toString(),
            resortId = graph.manifest.resortId,
            lat = pt.lat,
            lon = pt.lon,
            eleM = ele,
            nearestEdgeId = nearestEdge?.id,
            nearestName = nearestEdge?.name,
            tag = tag,
            note = note.trim(),
            createdAtEpochMs = System.currentTimeMillis(),
        )
        val next = listOf(flag) + _state.value.issueFlags
        store.saveIssueFlags(next)
        _state.update { it.copy(issueFlags = next, snackbarMessage = "Saved flag: ${tag.label}") }
    }

    fun exportIssueFlags() {
        val flags = _state.value.issueFlags
        if (flags.isEmpty()) {
            _state.update { it.copy(snackbarMessage = "No map flags saved yet") }
            return
        }
        runCatching { store.shareIssueFlagsGeoJson(flags) }
            .onFailure { _state.update { s -> s.copy(snackbarMessage = "Export failed: ${it.message}") } }
    }

    fun consumeSnackbar() {
        _state.update { it.copy(snackbarMessage = null) }
    }

    private fun onGpsFix(fix: GpsFix) {
        val merged = mergeNow()
        val update = engine.update(fix, _state.value.prefs, merged)
        if (update != null) {
            val cue = update.voiceCue
            if (_state.value.voiceEnabled && cue != null) {
                voice.speak(cue.text)
            }
            val completed = update.completedRecord
            if (completed != null) {
                val runs = listOf(completed) + _state.value.runs
                store.saveNavigatedRuns(runs)
                val wasSimulating = isSimulating
                stopSimulation()
                if (!wasSimulating) {
                    NavigationForegroundService.stop(appContext)
                }
                _state.update {
                    it.copy(
                        lastGpsFix = fix,
                        status = merged,
                        activeNav = null,
                        runs = runs,
                        snackbarMessage = "Arrived at ${completed.destinationLabel}",
                    )
                }
            } else {
                if (!isSimulating) {
                    NavigationForegroundService.update(
                        appContext,
                        update.currentStep.title,
                        update.currentStep.subtitle,
                        update.useLowPowerGps,
                    )
                }
                _state.update { it.copy(lastGpsFix = fix, status = merged, activeNav = update) }
            }
        } else {
            _state.update { it.copy(lastGpsFix = fix, status = merged) }
        }
    }

    private fun startSimulation(route: SkiRoute) {
        if (!BuildConfig.DEBUG) return
        isSimulating = true
        simJob = scope.launch {
            val fixes = RouteSimulator.generateFixes(graph, route, System.currentTimeMillis(), skiSpeedMps = 18.0, liftSpeedMps = 9.0)
            for (fix in fixes) {
                onGpsFix(fix)
                if (_state.value.activeNav == null) break
                delay(350L)
            }
            isSimulating = false
        }
    }

    private fun stopSimulation() {
        simJob?.cancel()
        simJob = null
        isSimulating = false
    }

    fun destroy() {
        stopSimulation()
        NavigationForegroundService.onLocationFix = null
        voice.shutdown()
        scope.cancel()
    }
}
