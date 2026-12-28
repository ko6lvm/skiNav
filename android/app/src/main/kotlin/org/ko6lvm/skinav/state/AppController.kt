package org.ko6lvm.skinav.state

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.os.Looper
import androidx.core.content.ContextCompat
import com.google.android.gms.location.FusedLocationProviderClient
import com.google.android.gms.location.LocationCallback
import com.google.android.gms.location.LocationRequest
import com.google.android.gms.location.LocationResult
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.Priority
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import org.ko6lvm.skinav.BuildConfig
import org.ko6lvm.skinav.core.feedback.IssueTag
import org.ko6lvm.skinav.core.feedback.MapIssueFlag
import org.ko6lvm.skinav.core.model.Difficulty
import org.ko6lvm.skinav.core.model.ElevationProfile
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
import kotlin.math.roundToInt

enum class CompassMode {
    RESORT_UP,
    NORTH_UP,
    HEADING_UP,
}

enum class UndoKind {
    STOP_NAV,
    MARK_CLOSED,
}

data class UndoAction(
    val kind: UndoKind,
    val label: String,
    val cta: String,
    val expiresAtMs: Long,
)

data class InspectedFeature(
    val kind: String,
    val id: String,
    val title: String,
    val subtitle: String,
    val routeNodeId: String,
    val routeLabel: String,
    val lat: Double = 0.0,
    val lon: Double = 0.0,
    val statusKey: String? = null,
    val isLift: Boolean = false,
    val isOpen: Boolean = true,
    val operatingStatus: String = "open",
    val reason: String? = null,
    val bottomNodeId: String? = null,
    val isGroomed: Boolean = false,
    val difficulty: Difficulty? = null,
    val badgeLabel: String? = null,
    val exceedsDifficultyFilter: Boolean = false,
    val verticalM: Double? = null,
    val lengthM: Double? = null,
    val durationSec: Double? = null,
    val avgGradeDeg: Double? = null,
    val maxGradeDeg: Double? = null,
    val flatM: Double? = null,
    val flatPct: Int? = null,
    val isCatTrack: Boolean = false,
    val isNarrow: Boolean = false,
    val note: String? = null,
    val profile: ElevationProfile? = null,
)

data class PreviewTarget(
    val destNodeId: String,
    val destLabel: String,
    val viaStop: RouteViaStop? = null,
    val overrideStartId: String? = null,
)

data class ArrivalInfo(
    val destinationNodeId: String,
    val destinationLabel: String,
    val lat: Double,
    val lon: Double,
)

data class SkiNavUiState(
    val pack: LoadedResortPack,
    val prefs: RoutePreferences,
    val status: MergedStatus,
    val workerUrl: String,
    val isRefreshingStatus: Boolean = false,
    val statusMessage: String? = null,
    val voiceEnabled: Boolean = false,
    val compassMode: CompassMode = CompassMode.RESORT_UP,
    val is3dView: Boolean = true,
    val mapThemeMode: MapThemeMode = MapThemeMode.AUTO,
    val inspectedFeature: InspectedFeature? = null,
    val customStartNodeId: String? = null,
    val previewTarget: PreviewTarget? = null,
    val previewError: String? = null,
    val previewRoute: SkiRoute? = null,
    val previewAlternates: List<RouteAlternativeSummary> = emptyList(),
    val selectedAltIdx: Int = 0,
    val activeNav: NavUpdate? = null,
    val arrivalInfo: ArrivalInfo? = null,
    val lastGpsFix: GpsFix? = null,
    val recentDestinations: List<Pair<String, String>> = emptyList(),
    val runs: List<NavigatedRunRecord> = emptyList(),
    val issueFlags: List<MapIssueFlag> = emptyList(),
    val undoAction: UndoAction? = null,
    val snackbarMessage: String? = null,
)

private sealed interface PendingUndo {
    val expiresAtMs: Long

    data class StopNav(
        val route: SkiRoute,
        val wasSimulating: Boolean,
        override val expiresAtMs: Long,
    ) : PendingUndo

    data class MarkClosed(
        val isLift: Boolean,
        val statusKey: String,
        val previousOverride: ManualOverride?,
        val prevRoute: SkiRoute,
        val wasSimulating: Boolean,
        override val expiresAtMs: Long,
    ) : PendingUndo
}

class AppController(private val appContext: Context) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val store = LocalStore(appContext)
    private val statusApi = StatusApiClient()
    private val voice = VoiceAnnouncer(appContext)
    private val fusedClient: FusedLocationProviderClient = LocationServices.getFusedLocationProviderClient(appContext)
    private var foregroundLocActive: Boolean = false
    private val foregroundLocCallback = object : LocationCallback() {
        override fun onLocationResult(result: LocationResult) {
            val loc = result.lastLocation ?: return
            if (isSimulating || _state.value.activeNav != null) return
            val fix = GpsFix(
                lat = loc.latitude,
                lon = loc.longitude,
                eleM = if (loc.hasAltitude()) loc.altitude else 2350.0,
                speedMps = if (loc.hasSpeed()) loc.speed.toDouble() else 0.0,
                bearingDeg = if (loc.hasBearing()) loc.bearing.toDouble() else 0.0,
                accuracyM = if (loc.hasAccuracy()) loc.accuracy else 15f,
                timestampMs = loc.time.takeIf { it > 0L } ?: System.currentTimeMillis(),
            )
            _state.update { it.copy(lastGpsFix = fix) }
        }
    }

    val pack: LoadedResortPack = AssetPackLoader.loadPack(appContext, "bear-valley")
    private val graph = pack.graph
    private val engine = NavigationEngine(graph)

    private var remoteSnapshot: RemoteStatusSnapshot? = store.loadRemoteStatusSnapshot()
    private var manualLifts: MutableMap<String, ManualOverride> = store.loadManualOverrides("lifts").toMutableMap()
    private var manualTrails: MutableMap<String, ManualOverride> = store.loadManualOverrides("trails").toMutableMap()
    private var simJob: Job? = null
    private var undoClearJob: Job? = null
    private var pendingUndo: PendingUndo? = null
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
            recentDestinations = store.loadRecentDestinations(),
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
        val prevPrefs = _state.value.prefs
        val next = transform(prevPrefs)
        store.savePreferences(next)
        _state.update { s ->
            val updatedInspect = s.inspectedFeature?.let { f ->
                f.copy(exceedsDifficultyFilter = f.difficulty != null && f.difficulty.rank > next.maxDifficulty.rank)
            }
            s.copy(prefs = next, inspectedFeature = updatedInspect)
        }
        _state.value.previewTarget?.let { tgt ->
            previewRouteTo(tgt.destNodeId, tgt.destLabel, preserveSelection = (next.priority == prevPrefs.priority), viaStop = tgt.viaStop, overrideStartId = tgt.overrideStartId)
        } ?: _state.value.previewRoute?.let { prev ->
            previewRouteTo(prev.destinationNodeId, prev.destinationLabel, preserveSelection = (next.priority == prevPrefs.priority), viaStop = prev.viaStop)
        }
    }

    fun updatePreferencesFromPatch(
        maxDifficultyWire: String? = null,
        avoidMoguls: Boolean? = null,
        avoidGlades: Boolean? = null,
        avoidBowls: Boolean? = null,
        allowVillageSide: Boolean? = null,
        priorityName: String? = null,
        crowdLevelName: String? = null,
        riderModeName: String? = null,
    ) {
        val parsedDiff = maxDifficultyWire?.trim()?.lowercase()?.takeIf { it.isNotEmpty() }?.let { wire ->
            Difficulty.entries.firstOrNull { it.wire == wire }
        }
        val parsedPriority = priorityName?.trim()?.takeIf { it.isNotEmpty() }?.let { name ->
            RoutePriority.entries.firstOrNull { it.name.equals(name, ignoreCase = true) }
        }
        val parsedCrowd = crowdLevelName?.trim()?.takeIf { it.isNotEmpty() }?.let { name ->
            CrowdLevel.entries.firstOrNull { it.name.equals(name, ignoreCase = true) }
        }
        val parsedRider = riderModeName?.trim()?.takeIf { it.isNotEmpty() }?.let { name ->
            RiderMode.entries.firstOrNull { it.name.equals(name, ignoreCase = true) }
        }
        updatePreferences { current ->
            current.copy(
                maxDifficulty = parsedDiff ?: current.maxDifficulty,
                avoidMoguls = avoidMoguls ?: current.avoidMoguls,
                avoidGlades = avoidGlades ?: current.avoidGlades,
                avoidBowls = avoidBowls ?: current.avoidBowls,
                allowVillageSide = allowVillageSide ?: current.allowVillageSide,
                priority = parsedPriority ?: current.priority,
                crowdLevel = parsedCrowd ?: current.crowdLevel,
                riderMode = parsedRider ?: current.riderMode,
            )
        }
    }

    fun setCustomStart(nodeId: String?) {
        _state.update { it.copy(customStartNodeId = nodeId) }
        _state.value.previewTarget?.let { tgt ->
            previewRouteTo(tgt.destNodeId, tgt.destLabel, preserveSelection = true, viaStop = tgt.viaStop, overrideStartId = null)
        } ?: _state.value.previewRoute?.let { prev ->
            previewRouteTo(prev.destinationNodeId, prev.destinationLabel, preserveSelection = true, viaStop = prev.viaStop, overrideStartId = null)
        }
    }

    @SuppressLint("MissingPermission")
    fun startForegroundLocation() {
        if (!hasLocationPermission() || foregroundLocActive) return
        foregroundLocActive = true
        runCatching {
            fusedClient.lastLocation.addOnSuccessListener { loc ->
                if (loc != null && !isSimulating && _state.value.activeNav == null) {
                    val fix = GpsFix(
                        lat = loc.latitude,
                        lon = loc.longitude,
                        eleM = if (loc.hasAltitude()) loc.altitude else 2350.0,
                        speedMps = if (loc.hasSpeed()) loc.speed.toDouble() else 0.0,
                        bearingDeg = if (loc.hasBearing()) loc.bearing.toDouble() else 0.0,
                        accuracyM = if (loc.hasAccuracy()) loc.accuracy else 15f,
                        timestampMs = loc.time.takeIf { it > 0L } ?: System.currentTimeMillis(),
                    )
                    _state.update { it.copy(lastGpsFix = fix) }
                }
            }
            val req = LocationRequest.Builder(Priority.PRIORITY_HIGH_ACCURACY, 2_500L)
                .setMinUpdateIntervalMillis(1_200L)
                .build()
            fusedClient.requestLocationUpdates(req, foregroundLocCallback, Looper.getMainLooper())
        }.onFailure {
            foregroundLocActive = false
        }
    }

    fun stopForegroundLocation() {
        if (!foregroundLocActive) return
        foregroundLocActive = false
        runCatching { fusedClient.removeLocationUpdates(foregroundLocCallback) }
    }

    @SuppressLint("MissingPermission")
    fun requestSingleLocationFix(): Boolean {
        if (!hasLocationPermission()) return false
        startForegroundLocation()
        runCatching {
            fusedClient.getCurrentLocation(Priority.PRIORITY_HIGH_ACCURACY, null)
                .addOnSuccessListener { loc ->
                    if (loc == null || isSimulating) return@addOnSuccessListener
                    val fix = GpsFix(
                        lat = loc.latitude,
                        lon = loc.longitude,
                        eleM = if (loc.hasAltitude()) loc.altitude else 2350.0,
                        speedMps = if (loc.hasSpeed()) loc.speed.toDouble() else 0.0,
                        bearingDeg = if (loc.hasBearing()) loc.bearing.toDouble() else 0.0,
                        accuracyM = if (loc.hasAccuracy()) loc.accuracy else 15f,
                        timestampMs = loc.time.takeIf { it > 0L } ?: System.currentTimeMillis(),
                    )
                    val inResort = graph.manifest.bbox.contains(fix.lat, fix.lon, padDeg = 0.015)
                    _state.update {
                        it.copy(
                            lastGpsFix = fix,
                            snackbarMessage = if (inResort) it.snackbarMessage else "GPS active — outside Bear Valley",
                        )
                    }
                }
        }
        return true
    }

    fun toggleVoice() {
        val next = !_state.value.voiceEnabled
        store.saveVoiceEnabled(next)
        _state.update { it.copy(voiceEnabled = next, snackbarMessage = if (next) "Voice cues on" else "Voice cues muted") }
    }

    fun cycleCompassMode() {
        _state.update { s ->
            val next = when (s.compassMode) {
                CompassMode.RESORT_UP -> CompassMode.NORTH_UP
                CompassMode.NORTH_UP -> CompassMode.HEADING_UP
                CompassMode.HEADING_UP -> CompassMode.RESORT_UP
            }
            s.copy(compassMode = next)
        }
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

    fun hasFreshInResortGps(nowMs: Long = System.currentTimeMillis()): Boolean {
        val fix = _state.value.lastGpsFix ?: return false
        return (nowMs - fix.timestampMs) in 0..120_000L &&
            graph.manifest.bbox.contains(fix.lat, fix.lon, padDeg = 0.015)
    }

    private fun buildInspectedFeature(
        kind: String,
        id: String,
        st: MergedStatus,
        prefs: RoutePreferences,
    ): InspectedFeature? = when (kind) {
        "poi" -> graph.pois[id]?.let { poi ->
            InspectedFeature(
                kind = "poi",
                id = poi.id,
                title = poi.name,
                subtitle = poi.description,
                routeNodeId = poi.nodeId,
                routeLabel = poi.name,
                lat = poi.lat,
                lon = poi.lon,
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
                lat = park.lat,
                lon = park.lon,
                difficulty = park.difficulty,
                badgeLabel = "Park",
                exceedsDifficultyFilter = park.difficulty.rank > prefs.maxDifficulty.rank,
            )
        }
        "lift" -> graph.lifts[id]?.let { lift ->
            val open = st.isLiftOpen(lift.statusKey)
            val opStatus = st.lifts[lift.statusKey] ?: if (open) OperatingStatus.OPEN else OperatingStatus.CLOSED
            val statusText = when (opStatus) {
                OperatingStatus.ON_HOLD -> "On Hold"
                OperatingStatus.DELAYED -> "Delayed"
                OperatingStatus.SCHEDULED -> "Scheduled"
                OperatingStatus.CLOSED -> "Closed"
                OperatingStatus.OPEN -> "Open"
                OperatingStatus.UNKNOWN -> if (open) "Open" else "Closed"
            }
            val baseNode = graph.nodes[lift.baseNodeId]
            InspectedFeature(
                kind = "lift",
                id = lift.id,
                title = lift.name,
                subtitle = "${lift.type.label} · $statusText",
                routeNodeId = lift.baseNodeId,
                routeLabel = "${lift.name} Base",
                lat = baseNode?.lat ?: 0.0,
                lon = baseNode?.lon ?: 0.0,
                statusKey = lift.statusKey,
                isLift = true,
                isOpen = open,
                operatingStatus = opStatus.wire,
                reason = st.liftReasons[lift.statusKey],
                badgeLabel = "Lift",
                verticalM = lift.verticalM,
                lengthM = lift.lengthM,
                durationSec = lift.durationSec,
            )
        }
        else -> graph.trails[id]?.let { trail ->
            val open = st.isTrailOpen(trail.statusKey)
            val opStatus = st.trails[trail.statusKey] ?: if (open) OperatingStatus.OPEN else OperatingStatus.CLOSED
            val statusText = when (opStatus) {
                OperatingStatus.ON_HOLD -> "On Hold"
                OperatingStatus.DELAYED -> "Delayed"
                OperatingStatus.SCHEDULED -> "Scheduled"
                OperatingStatus.CLOSED -> "Closed"
                OperatingStatus.OPEN -> "Open"
                OperatingStatus.UNKNOWN -> if (open) "Open" else "Closed"
            }
            val groomed = trail.statusKey in st.groomedTrails
            val topNode = graph.nodes[trail.topNodeId]
            val meta = buildList {
                add(trail.difficulty.label)
                add(statusText)
                if (groomed) add("Groomed")
                if (trail.isVillageSide) add("Village Side")
                if (trail.isBowl) add("Bowl")
                if (trail.isGlade) add("Glade")
                if (trail.isMogul) add("Moguls")
            }.joinToString(" · ")
            val flatM = if (prefs.riderMode == RiderMode.BOARD) trail.flatBoardM else trail.flatSkiM
            val flatPct = if (trail.lengthM > 1.0) ((flatM / trail.lengthM) * 100.0).roundToInt().coerceIn(0, 100) else 0
            InspectedFeature(
                kind = "trail",
                id = trail.id,
                title = trail.name,
                subtitle = meta,
                routeNodeId = trail.topNodeId,
                routeLabel = "Top of ${trail.name}",
                lat = topNode?.lat ?: 0.0,
                lon = topNode?.lon ?: 0.0,
                statusKey = trail.statusKey,
                isLift = false,
                isOpen = open,
                operatingStatus = opStatus.wire,
                reason = st.trailReasons[trail.statusKey],
                bottomNodeId = trail.bottomNodeId,
                isGroomed = groomed,
                difficulty = trail.difficulty,
                exceedsDifficultyFilter = trail.difficulty.rank > prefs.maxDifficulty.rank,
                verticalM = (trail.topEleM - trail.bottomEleM).coerceAtLeast(0.0),
                lengthM = trail.lengthM,
                avgGradeDeg = trail.avgGradeDeg,
                maxGradeDeg = trail.maxGradeDeg,
                flatM = flatM,
                flatPct = flatPct,
                isCatTrack = trail.isCatTrack,
                isNarrow = trail.isNarrow,
                note = trail.note,
                profile = trail.profile,
            )
        }
    }

    fun inspectFeature(kind: String, id: String) {
        val current = _state.value
        val inspected = buildInspectedFeature(kind, id, current.status, current.prefs)
        _state.update { it.copy(inspectedFeature = inspected, arrivalInfo = null) }
    }

    fun selectCatalogItem(kind: String, id: String) {
        val current = _state.value
        val inspected = buildInspectedFeature(kind, id, current.status, current.prefs) ?: return
        val nextRecents = (listOf(kind to id) + current.recentDestinations.filterNot { it.first == kind && it.second == id })
            .take(MAX_RECENTS)
        store.saveRecentDestinations(nextRecents)
        _state.update { it.copy(recentDestinations = nextRecents, inspectedFeature = inspected, arrivalInfo = null) }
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
        previewRouteTo(lodge, graph.pois[lodge]?.name ?: "Day Lodge", preserveSelection = false, viaStop = null)
    }

    fun skiFullRun(trailId: String) {
        val trail = graph.trails[trailId] ?: return
        val via = RouteViaStop(nodeId = trail.topNodeId, label = trail.name, trailId = trail.id)
        previewRouteTo(trail.bottomNodeId, "Bottom of ${trail.name}", preserveSelection = false, viaStop = via)
    }

    fun setViaStop(viaStop: RouteViaStop) {
        val tgt = _state.value.previewTarget ?: _state.value.previewRoute?.let {
            PreviewTarget(it.destinationNodeId, it.destinationLabel, it.viaStop)
        } ?: return
        previewRouteTo(tgt.destNodeId, tgt.destLabel, preserveSelection = false, viaStop = viaStop, overrideStartId = tgt.overrideStartId)
    }

    fun clearViaStop() {
        val tgt = _state.value.previewTarget ?: _state.value.previewRoute?.let {
            PreviewTarget(it.destinationNodeId, it.destinationLabel, it.viaStop)
        } ?: return
        previewRouteTo(tgt.destNodeId, tgt.destLabel, preserveSelection = false, viaStop = null, overrideStartId = tgt.overrideStartId)
    }

    fun dismissArrival() {
        _state.update { it.copy(arrivalInfo = null) }
    }

    fun previewRouteTo(
        destinationNodeId: String,
        destLabel: String? = null,
        preserveSelection: Boolean = true,
        viaStop: RouteViaStop? = null,
        overrideStartId: String? = null,
    ) {
        val st = _state.value
        val prevRoute = st.previewRoute
        val effLabel = destLabel ?: graph.nodeLabel(destinationNodeId)
        val prevSelectedId = if (preserveSelection && prevRoute != null && prevRoute.destinationNodeId == destinationNodeId) {
            prevRoute.routeId.takeIf { it.isNotEmpty() }
        } else {
            null
        }
        val startId = overrideStartId ?: st.customStartNodeId ?: SkiRouter.resolveDefaultStart(
            graph = graph,
            gpsPoint = st.lastGpsFix?.point,
            activeLiftId = st.activeNav?.activeLiftId,
        )
        val startLabel = when {
            overrideStartId != null -> graph.nodeLabel(overrideStartId)
            st.customStartNodeId != null -> graph.nodeLabel(st.customStartNodeId)
            hasFreshInResortGps() -> "Current location"
            else -> "Auto (Day Lodge)"
        }
        val merged = mergeNow()
        val alts = SkiRouter.findAlternatives(
            graph = graph,
            startNodeId = startId,
            destinationNodeId = destinationNodeId,
            prefs = st.prefs,
            status = merged,
            nowEpochMs = System.currentTimeMillis(),
            maxRoutes = 3,
            destinationLabelOverride = effLabel,
            viaStop = viaStop,
        )
        val idx = if (prevSelectedId != null) {
            alts.indexOfFirst { it.id == prevSelectedId }.takeIf { it >= 0 } ?: 0
        } else {
            0
        }
        val selected = alts.getOrNull(idx)?.route
        val errMsg = if (selected == null) {
            if (startId == destinationNodeId && viaStop == null) {
                "Start and destination are the same ($effLabel). Change start to plan a route."
            } else {
                "No open route from $startLabel to $effLabel with current filters or closures."
            }
        } else {
            null
        }
        _state.update {
            it.copy(
                status = merged,
                inspectedFeature = null,
                arrivalInfo = null,
                previewTarget = PreviewTarget(destinationNodeId, effLabel, viaStop, overrideStartId),
                previewError = errMsg,
                previewRoute = selected,
                previewAlternates = alts,
                selectedAltIdx = idx,
            )
        }
    }

    fun selectAlternate(idx: Int) {
        val st = _state.value
        if (idx !in st.previewAlternates.indices) return
        val chosen = st.previewAlternates[idx]
        _state.update {
            it.copy(
                selectedAltIdx = idx,
                previewRoute = chosen.route,
            )
        }
    }

    fun dismissPreview() {
        _state.update {
            it.copy(
                previewRoute = null,
                previewTarget = null,
                previewError = null,
                previewAlternates = emptyList(),
                selectedAltIdx = 0,
            )
        }
    }

    fun hasLocationPermission(): Boolean =
        ContextCompat.checkSelfPermission(appContext, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED ||
            ContextCompat.checkSelfPermission(appContext, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED

    fun startNavigationTo(
        destNodeId: String,
        destLabel: String,
        simulate: Boolean = false,
        viaStop: RouteViaStop? = null,
    ): Boolean {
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
            destinationNodeId = destNodeId,
            prefs = st.prefs,
            status = merged,
            nowEpochMs = System.currentTimeMillis(),
            destinationLabelOverride = destLabel,
            viaStop = viaStop,
        )
        if (route == null) {
            previewRouteTo(destNodeId, destLabel, preserveSelection = false, viaStop = viaStop)
            return false
        }
        _state.update { it.copy(status = merged) }
        return startNavigation(route, simulate)
    }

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
            remainingDistanceM = route.totalDistanceM,
            remainingDurationSec = route.totalDurationSec,
            activeLiftId = null,
            liftEtaSec = null,
            useLowPowerGps = false,
            didReroute = false,
            voiceCue = null,
            completedRecord = null,
        )
        _state.update {
            it.copy(
                previewRoute = null,
                previewTarget = null,
                previewError = null,
                previewAlternates = emptyList(),
                selectedAltIdx = 0,
                arrivalInfo = null,
                inspectedFeature = null,
                activeNav = initialUpdate,
            )
        }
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
        val prevNav = _state.value.activeNav
        val wasSimulating = isSimulating
        stopSimulation()
        engine.stop()
        if (!wasSimulating) {
            NavigationForegroundService.stop(appContext)
        }
        if (prevNav != null) {
            val expiresAt = System.currentTimeMillis() + UNDO_TTL_MS
            val undo = UndoAction(UndoKind.STOP_NAV, "Navigation ended", "Resume", expiresAt)
            scheduleUndo(PendingUndo.StopNav(prevNav.route, wasSimulating, expiresAt), undo)
            _state.update { it.copy(activeNav = null, undoAction = undo) }
        } else {
            _state.update { it.copy(activeNav = null) }
        }
    }

    fun undoStopNavigation() {
        val pending = pendingUndo as? PendingUndo.StopNav ?: return
        val now = System.currentTimeMillis()
        consumeUndo()
        if (now > pending.expiresAtMs) return
        startNavigation(pending.route, simulate = pending.wasSimulating && BuildConfig.DEBUG)
    }

    fun forceReroute() {
        val nav = _state.value.activeNav ?: return
        val fix = _state.value.lastGpsFix ?: return
        val nearest = graph.nearestNode(fix.lat, fix.lon, 500.0)?.first ?: return
        val merged = mergeNow()
        val keepVia = nav.route.viaStop?.takeIf { !engine.isViaPassed() }
        val next = SkiRouter.findRoute(
            graph = graph,
            startNodeId = nearest.id,
            destinationNodeId = nav.route.destinationNodeId,
            prefs = _state.value.prefs,
            status = merged,
            nowEpochMs = System.currentTimeMillis(),
            startLabelOverride = "Current location",
            destinationLabelOverride = nav.route.destinationLabel,
            viaStop = keepVia,
        )
        if (next != null) {
            engine.start(next, System.currentTimeMillis())
            val firstStep = next.steps.first()
            _state.update {
                it.copy(
                    status = merged,
                    activeNav = nav.copy(
                        route = next,
                        currentStep = firstStep,
                        nextStep = next.steps.getOrNull(1),
                        distanceToNextStepM = firstStep.distanceM,
                        remainingDistanceM = next.totalDistanceM,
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
        val wasSimulating = isSimulating
        val prevRoute = nav.route

        val undoRecord: PendingUndo.MarkClosed? = if (cur.liftId != null) {
            val key = cur.liftId!!
            val prevOverride = manualLifts[key]
            manualLifts[key] = ManualOverride(isOpen = false, setAtEpochMs = now)
            store.saveManualOverrides("lifts", manualLifts)
            PendingUndo.MarkClosed(
                isLift = true,
                statusKey = key,
                previousOverride = prevOverride,
                prevRoute = prevRoute,
                wasSimulating = wasSimulating,
                expiresAtMs = now + UNDO_TTL_MS,
            )
        } else {
            val edge = cur.edgeIds.firstOrNull()?.let { graph.edgesById[it] }
            val key = edge?.statusKey ?: edge?.trailId
            if (key != null) {
                val prevOverride = manualTrails[key]
                manualTrails[key] = ManualOverride(isOpen = false, setAtEpochMs = now)
                store.saveManualOverrides("trails", manualTrails)
                PendingUndo.MarkClosed(
                    isLift = false,
                    statusKey = key,
                    previousOverride = prevOverride,
                    prevRoute = prevRoute,
                    wasSimulating = wasSimulating,
                    expiresAtMs = now + UNDO_TTL_MS,
                )
            } else {
                null
            }
        }

        val merged = mergeNow()
        if (undoRecord != null) {
            val undo = UndoAction(UndoKind.MARK_CLOSED, "Marked closed", "Undo", undoRecord.expiresAtMs)
            scheduleUndo(undoRecord, undo)
            _state.update { it.copy(status = merged, undoAction = undo) }
        } else {
            _state.update { it.copy(status = merged) }
        }
        forceReroute()
    }

    fun undoLastClosure() {
        val pending = pendingUndo as? PendingUndo.MarkClosed ?: return
        val now = System.currentTimeMillis()
        consumeUndo()
        if (now > pending.expiresAtMs) return

        if (pending.isLift) {
            if (pending.previousOverride != null) {
                manualLifts[pending.statusKey] = pending.previousOverride
            } else {
                manualLifts.remove(pending.statusKey)
            }
            store.saveManualOverrides("lifts", manualLifts)
        } else {
            if (pending.previousOverride != null) {
                manualTrails[pending.statusKey] = pending.previousOverride
            } else {
                manualTrails.remove(pending.statusKey)
            }
            store.saveManualOverrides("trails", manualTrails)
        }

        val merged = mergeNow()
        _state.update { it.copy(status = merged) }

        val fix = _state.value.lastGpsFix
        val nearest = fix?.let { graph.nearestNode(it.lat, it.lon, 500.0)?.first }
        val rerouted = if (nearest != null) {
            SkiRouter.findRoute(
                graph = graph,
                startNodeId = nearest.id,
                destinationNodeId = pending.prevRoute.destinationNodeId,
                prefs = _state.value.prefs,
                status = merged,
                nowEpochMs = now,
                startLabelOverride = "Current location",
                destinationLabelOverride = pending.prevRoute.destinationLabel,
            )
        } else {
            null
        }
        val targetRoute = rerouted ?: pending.prevRoute
        startNavigation(targetRoute, simulate = pending.wasSimulating && BuildConfig.DEBUG)
    }

    fun consumeUndo() {
        undoClearJob?.cancel()
        undoClearJob = null
        pendingUndo = null
        _state.update { if (it.undoAction != null) it.copy(undoAction = null) else it }
    }

    private fun scheduleUndo(pending: PendingUndo, action: UndoAction) {
        undoClearJob?.cancel()
        pendingUndo = pending
        undoClearJob = scope.launch {
            delay(UNDO_TTL_MS)
            if (pendingUndo === pending) {
                pendingUndo = null
                _state.update { if (it.undoAction == action) it.copy(undoAction = null) else it }
            }
        }
    }

    fun toggleLiftManual(statusKey: String, isOpen: Boolean) {
        manualLifts[statusKey] = ManualOverride(isOpen = isOpen, setAtEpochMs = System.currentTimeMillis())
        store.saveManualOverrides("lifts", manualLifts)
        _state.update { it.copy(status = mergeNow()) }
        refreshActivePreview()
    }

    fun toggleTrailManual(statusKey: String, isOpen: Boolean) {
        manualTrails[statusKey] = ManualOverride(isOpen = isOpen, setAtEpochMs = System.currentTimeMillis())
        store.saveManualOverrides("trails", manualTrails)
        _state.update { it.copy(status = mergeNow()) }
        refreshActivePreview()
    }

    fun clearManualOverrides() {
        manualLifts.clear()
        manualTrails.clear()
        store.saveManualOverrides("lifts", manualLifts)
        store.saveManualOverrides("trails", manualTrails)
        _state.update { it.copy(status = mergeNow(), snackbarMessage = "Manual overrides cleared") }
        refreshActivePreview()
    }

    private fun refreshActivePreview() {
        _state.value.previewTarget?.let { tgt ->
            previewRouteTo(tgt.destNodeId, tgt.destLabel, preserveSelection = true, viaStop = tgt.viaStop, overrideStartId = tgt.overrideStartId)
        } ?: _state.value.previewRoute?.let { prev ->
            previewRouteTo(prev.destinationNodeId, prev.destinationLabel, preserveSelection = true, viaStop = prev.viaStop)
        }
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
                refreshActivePreview()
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
                val destNode = graph.nodes[update.route.destinationNodeId]
                _state.update {
                    it.copy(
                        lastGpsFix = fix,
                        status = merged,
                        activeNav = null,
                        arrivalInfo = ArrivalInfo(
                            destinationNodeId = update.route.destinationNodeId,
                            destinationLabel = completed.destinationLabel,
                            lat = destNode?.lat ?: fix.lat,
                            lon = destNode?.lon ?: fix.lon,
                        ),
                        runs = runs,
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
        undoClearJob?.cancel()
        undoClearJob = null
        stopForegroundLocation()
        stopSimulation()
        NavigationForegroundService.onLocationFix = null
        voice.shutdown()
        scope.cancel()
    }

    companion object {
        private const val UNDO_TTL_MS = 8_000L
        private const val MAX_RECENTS = 8
    }
}
