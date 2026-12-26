package org.ko6lvm.skinav.ui

import android.view.HapticFeedbackConstants
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectVerticalDragGestures
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.view.WindowCompat
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import org.ko6lvm.skinav.core.nav.NavMotionState
import org.ko6lvm.skinav.core.routing.ClosingWarningLevel
import org.ko6lvm.skinav.core.routing.CrowdLevel
import org.ko6lvm.skinav.core.routing.NavAction
import org.ko6lvm.skinav.core.status.StatusFreshness
import org.ko6lvm.skinav.data.MapThemeMode
import org.ko6lvm.skinav.state.AppController
import org.ko6lvm.skinav.state.InspectedFeature
import org.ko6lvm.skinav.ui.components.*
import org.ko6lvm.skinav.ui.map.SkiWebMapCanvas
import org.ko6lvm.skinav.ui.theme.LocalAgyPalette
import kotlin.math.max
import kotlin.math.roundToInt

private enum class ActiveSheet {
    NONE,
    DESTINATIONS,
    CLOSURES,
    FLAG_ISSUE,
    RUNS,
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun MainScreen(
    controller: AppController,
    onRequestLocationPermission: () -> Unit = {},
) {
    val agy = LocalAgyPalette.current
    val density = LocalDensity.current
    val view = LocalView.current
    val state by controller.state.collectAsStateWithLifecycle()
    var sheet by remember { mutableStateOf(ActiveSheet.NONE) }
    var pullDownExpanded by remember { mutableStateOf(false) }
    var fitRouteToken by remember { mutableIntStateOf(0) }
    var compassToken by remember { mutableIntStateOf(0) }
    var locateToken by remember { mutableIntStateOf(0) }
    var liveBearingDeg by remember { mutableDoubleStateOf(202.0) }
    var topOverlayHeightDp by remember { mutableFloatStateOf(96f) }
    var bottomOverlayHeightDp by remember { mutableFloatStateOf(92f) }
    val snackbarHostState = remember { SnackbarHostState() }

    LaunchedEffect(state.snackbarMessage) {
        val msg = state.snackbarMessage ?: return@LaunchedEffect
        snackbarHostState.showSnackbar(msg)
        controller.consumeSnackbar()
    }

    LaunchedEffect(state.activeNav) {
        if (state.activeNav != null) {
            pullDownExpanded = false
        }
    }

    val scrimAlpha by animateFloatAsState(
        targetValue = if (pullDownExpanded && state.activeNav == null) 0.24f else 0f,
        animationSpec = tween(durationMillis = 160),
        label = "agyScrim",
    )

    val activeRoute = state.activeNav?.route ?: state.previewRoute
    val isPreviewSheetVisible = state.previewRoute != null && state.activeNav == null
    val inspected = state.inspectedFeature
    val effectiveMapDark = when (state.mapThemeMode) {
        MapThemeMode.AUTO -> agy.isDark
        MapThemeMode.DAY -> false
        MapThemeMode.DUSK -> true
    }
    val openLifts = state.pack.graph.lifts.values.count { state.status.isLiftOpen(it.statusKey) }
    val totalLifts = state.pack.graph.lifts.size

    SideEffect {
        val window = (view.context as? android.app.Activity)?.window ?: return@SideEffect
        val lightIcons = if (state.activeNav != null) !effectiveMapDark else !agy.isDark
        WindowCompat.getInsetsController(window, view).isAppearanceLightStatusBars = lightIcons
    }

    Box(modifier = Modifier.fillMaxSize().background(agy.bgCanvas)) {
        SkiWebMapCanvas(
            pack = state.pack,
            status = state.status,
            activeRoute = activeRoute,
            gpsFix = state.lastGpsFix,
            issueFlags = state.issueFlags,
            headingUp = state.headingUp,
            isNavigating = state.activeNav != null,
            is3dView = state.is3dView,
            isDarkMap = effectiveMapDark,
            allowVillageSide = state.prefs.allowVillageSide,
            topPaddingDp = topOverlayHeightDp,
            bottomPaddingDp = bottomOverlayHeightDp,
            fitRouteToken = fitRouteToken,
            compassToken = compassToken,
            locateToken = locateToken,
            onFeatureTap = { kind, id ->
                if (!pullDownExpanded && !isPreviewSheetVisible) {
                    controller.inspectFeature(kind, id)
                }
            },
            onBlankTap = {
                if (!pullDownExpanded && !isPreviewSheetVisible) {
                    controller.dismissInspect()
                }
            },
            onCameraBearing = { b -> liveBearingDeg = b },
        )

        if (scrimAlpha > 0.01f) {
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .background(MaterialTheme.colorScheme.scrim.copy(alpha = scrimAlpha))
                    .clickable(
                        interactionSource = remember { MutableInteractionSource() },
                        indication = null,
                        onClick = { pullDownExpanded = false },
                    ),
            )
        }

        val active = state.activeNav
        if (active != null) {
            ActiveNavTopCard(
                modifier = Modifier
                    .align(Alignment.TopCenter)
                    .onGloballyPositioned { coords ->
                        topOverlayHeightDp = with(density) { coords.size.height.toDp().value }
                    }
                    .statusBarsPadding()
                    .padding(horizontal = 12.dp, vertical = 10.dp),
                activeStepTitle = active.currentStep.title,
                nextStepTitle = active.nextStep?.title,
                arrow = navArrowSymbol(active.currentStep.action),
                metricLabel = when (active.motionState) {
                    NavMotionState.RIDING_LIFT -> {
                        val etaMin = max(1, ((active.liftEtaSec ?: 60.0) / 60.0).roundToInt())
                        "On lift · ~$etaMin min"
                    }
                    NavMotionState.OFF_ROUTE_PENDING -> "Off trail — rechecking…"
                    else -> "${active.distanceToNextStepM.roundToInt()} m"
                },
                voiceEnabled = state.voiceEnabled,
                closingWarningLevel = active.route.closingWarning.level,
                closingWarningMessage = active.route.closingWarning.message,
                onMarkClosed = controller::markCurrentSegmentClosedAndReroute,
                onReroute = controller::forceReroute,
                onToggleVoice = controller::toggleVoice,
                onEnd = controller::stopNavigation,
            )
        } else {
            AgyPullDownPanel(
                modifier = Modifier
                    .align(Alignment.TopCenter)
                    .fillMaxWidth()
                    .onGloballyPositioned { coords ->
                        if (!pullDownExpanded) {
                            topOverlayHeightDp = with(density) { coords.size.height.toDp().value }
                        }
                    },
                expanded = pullDownExpanded,
                onExpandedChange = { pullDownExpanded = it },
                statusFreshness = state.status.freshness,
                isRefreshing = state.isRefreshingStatus,
                headingUp = state.headingUp,
                voiceEnabled = state.voiceEnabled,
                allowVillageSide = state.prefs.allowVillageSide,
                crowdLevel = state.prefs.crowdLevel,
                mapThemeMode = state.mapThemeMode,
                onBackToLodge = {
                    pullDownExpanded = false
                    controller.previewBackToLodge()
                },
                onToggleHeadingUp = controller::toggleHeadingUp,
                onToggleVoice = controller::toggleVoice,
                onSyncStatus = controller::refreshRemoteStatus,
                onToggleVillageSide = {
                    controller.updatePreferences { it.copy(allowVillageSide = !it.allowVillageSide) }
                },
                onSelectCrowd = { c ->
                    controller.updatePreferences { it.copy(crowdLevel = c) }
                },
                onSelectMapTheme = controller::setMapThemeMode,
                onOpenFlagIssue = {
                    pullDownExpanded = false
                    sheet = ActiveSheet.FLAG_ISSUE
                },
                onOpenAllClosures = {
                    pullDownExpanded = false
                    sheet = ActiveSheet.CLOSURES
                },
            )
        }

        val preview = state.previewRoute
        if (preview != null && active == null) {
            Surface(
                color = agy.bgCanvas,
                shape = RoundedCornerShape(topStart = 16.dp, topEnd = 16.dp),
                border = BorderStroke(1.dp, agy.border),
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .fillMaxWidth()
                    .onGloballyPositioned { coords ->
                        bottomOverlayHeightDp = with(density) { coords.size.height.toDp().value }
                    },
            ) {
                Column(modifier = Modifier.navigationBarsPadding()) {
                    Box(
                        modifier = Modifier.fillMaxWidth().padding(top = 10.dp, bottom = 4.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        AgyDragHandle()
                    }
                    RoutePreviewSheet(
                        route = preview,
                        onGo = {
                            if (!controller.startNavigation(preview, simulate = false)) {
                                onRequestLocationPermission()
                            }
                        },
                        onSimulate = { controller.startNavigation(preview, simulate = true) },
                        onCancel = controller::dismissPreview,
                    )
                }
            }
        } else {
            Column(
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .fillMaxWidth()
                    .onGloballyPositioned { coords ->
                        bottomOverlayHeightDp = with(density) { coords.size.height.toDp().value }
                    }
                    .then(
                        if (inspected != null && active == null) {
                            Modifier.clickable(
                                interactionSource = remember { MutableInteractionSource() },
                                indication = null,
                                onClick = {},
                            )
                        } else {
                            Modifier
                        },
                    )
                    .navigationBarsPadding()
                    .padding(horizontal = 12.dp, vertical = 12.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                if (inspected != null && active == null) {
                    FeatureInspectCard(
                        feature = inspected,
                        onRouteHere = controller::routeToInspected,
                        onToggleClosed = controller::toggleInspectedClosed,
                        onDismiss = controller::dismissInspect,
                    )
                }
                AgyBottomDock(
                    openLifts = openLifts,
                    totalLifts = totalLifts,
                    runCount = state.runs.size,
                    onWhereTo = {
                        pullDownExpanded = false
                        controller.dismissInspect()
                        sheet = ActiveSheet.DESTINATIONS
                    },
                    onLifts = {
                        pullDownExpanded = false
                        controller.dismissInspect()
                        sheet = ActiveSheet.CLOSURES
                    },
                    onRuns = {
                        pullDownExpanded = false
                        controller.dismissInspect()
                        sheet = ActiveSheet.RUNS
                    },
                )
            }
        }

        // Right-edge AgyRemote map rail placed above bottom overlays using live measured height
        Column(
            modifier = Modifier
                .align(Alignment.BottomEnd)
                .padding(end = 12.dp, bottom = (bottomOverlayHeightDp + 10f).dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
            horizontalAlignment = Alignment.End,
        ) {
            CompassButton(
                bearingDeg = liveBearingDeg,
                onClick = { compassToken++ },
            )
            AgyToggleTile(
                label = if (state.is3dView) "3D" else "2D",
                active = state.is3dView,
                onClick = controller::toggle3dView,
                modifier = Modifier.width(64.dp),
                minHeight = 48.dp,
            )
            AgyButton(
                label = if (activeRoute != null) "Fit" else "◎",
                onClick = {
                    if (activeRoute != null) fitRouteToken++ else locateToken++
                },
                modifier = Modifier.width(64.dp),
                minHeight = 48.dp,
            )
        }

        SnackbarHost(
            hostState = snackbarHostState,
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .padding(bottom = (bottomOverlayHeightDp + 8f).dp, start = 14.dp, end = 14.dp),
        )
    }

    if (sheet != ActiveSheet.NONE) {
        ModalBottomSheet(
            onDismissRequest = { sheet = ActiveSheet.NONE },
            shape = RoundedCornerShape(topStart = 16.dp, topEnd = 16.dp),
            containerColor = agy.bgCanvas,
            scrimColor = MaterialTheme.colorScheme.scrim.copy(alpha = 0.28f),
            dragHandle = {
                Box(modifier = Modifier.padding(top = 10.dp, bottom = 6.dp)) {
                    AgyDragHandle()
                }
            },
        ) {
            when (sheet) {
                ActiveSheet.DESTINATIONS -> DestinationPickerSheet(
                    graph = state.pack.graph,
                    prefs = state.prefs,
                    status = state.status,
                    customStartNodeId = state.customStartNodeId,
                    onSelectDestination = { nodeId, label ->
                        sheet = ActiveSheet.NONE
                        controller.previewRouteTo(nodeId, label)
                    },
                    onUpdatePrefs = controller::updatePreferences,
                    onSetCustomStart = controller::setCustomStart,
                    onClose = { sheet = ActiveSheet.NONE },
                )
                ActiveSheet.CLOSURES -> ClosuresSheet(
                    graph = state.pack.graph,
                    prefs = state.prefs,
                    status = state.status,
                    workerUrl = state.workerUrl,
                    isRefreshing = state.isRefreshingStatus,
                    statusMessage = state.statusMessage,
                    voiceEnabled = state.voiceEnabled,
                    onToggleLift = controller::toggleLiftManual,
                    onToggleTrail = controller::toggleTrailManual,
                    onClearManual = controller::clearManualOverrides,
                    onUpdateCrowd = { c -> controller.updatePreferences { it.copy(crowdLevel = c) } },
                    onSaveWorkerUrl = controller::saveWorkerUrl,
                    onRefresh = controller::refreshRemoteStatus,
                    onToggleVoice = controller::toggleVoice,
                    onClose = { sheet = ActiveSheet.NONE },
                )
                ActiveSheet.FLAG_ISSUE -> FlagIssueSheet(
                    flags = state.issueFlags,
                    onSaveFlag = controller::addIssueFlag,
                    onExport = controller::exportIssueFlags,
                    onClose = { sheet = ActiveSheet.NONE },
                )
                ActiveSheet.RUNS -> RunsHistorySheet(
                    runs = state.runs,
                    onClose = { sheet = ActiveSheet.NONE },
                )
                ActiveSheet.NONE -> Unit
            }
        }
    }
}

@Composable
private fun CompassButton(
    bearingDeg: Double,
    onClick: () -> Unit,
) {
    val agy = LocalAgyPalette.current
    val view = LocalView.current
    Surface(
        modifier = Modifier
            .size(width = 64.dp, height = 48.dp)
            .clip(RoundedCornerShape(11.dp))
            .clickable {
                view.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK)
                onClick()
            },
        shape = RoundedCornerShape(11.dp),
        color = agy.bgSurface,
        border = BorderStroke(1.dp, agy.border),
    ) {
        Box(contentAlignment = Alignment.Center) {
            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                modifier = Modifier.graphicsLayer {
                    rotationZ = (-bearingDeg).toFloat()
                },
            ) {
                Text(
                    text = "N",
                    color = agy.accent,
                    fontSize = 9.sp,
                    lineHeight = 9.sp,
                    fontWeight = FontWeight.Medium,
                )
                Text(
                    text = "↑",
                    color = agy.textPrimary,
                    fontSize = 14.sp,
                    lineHeight = 14.sp,
                    fontWeight = FontWeight.Medium,
                )
            }
        }
    }
}

@Composable
private fun FeatureInspectCard(
    feature: InspectedFeature,
    onRouteHere: () -> Unit,
    onToggleClosed: () -> Unit,
    onDismiss: () -> Unit,
) {
    val agy = LocalAgyPalette.current
    val parkBg = if (agy.isDark) Color(0xFF2D1E14) else Color(0xFFFFF1E6)
    val parkFg = Color(0xFFEA580C)

    Surface(
        color = agy.bgSurface,
        shape = RoundedCornerShape(14.dp),
        border = BorderStroke(1.dp, agy.border),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(
            modifier = Modifier.padding(horizontal = 14.dp, vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                if (feature.difficulty != null) {
                    DifficultyBadge(feature.difficulty)
                }
                if (feature.badgeLabel != null) {
                    val (bg, fg) = when (feature.kind) {
                        "park" -> parkBg to parkFg
                        "lift" -> agy.tintRed to agy.red
                        else -> agy.tintPurple to agy.accent
                    }
                    Text(
                        text = feature.badgeLabel,
                        style = MaterialTheme.typography.labelMedium,
                        fontWeight = FontWeight.Medium,
                        color = fg,
                        modifier = Modifier
                            .background(bg, RoundedCornerShape(999.dp))
                            .border(1.dp, agy.borderSubtle, RoundedCornerShape(999.dp))
                            .padding(horizontal = 8.dp, vertical = 2.dp),
                    )
                }
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = feature.title,
                        style = MaterialTheme.typography.titleMedium,
                        color = agy.textPrimary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Text(
                        text = feature.subtitle,
                        style = MaterialTheme.typography.bodySmall,
                        color = agy.textSecondary,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                AgyButton(
                    label = "×",
                    onClick = onDismiss,
                    minHeight = 40.dp,
                    modifier = Modifier.width(44.dp),
                )
            }
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                AgyButton(
                    label = "Route here",
                    onClick = onRouteHere,
                    primary = true,
                    modifier = Modifier.weight(1.2f),
                    minHeight = 44.dp,
                )
                if (feature.statusKey != null) {
                    AgyButton(
                        label = if (feature.isOpen) "Mark closed" else "Reopen",
                        onClick = onToggleClosed,
                        danger = feature.isOpen,
                        modifier = Modifier.weight(1f),
                        minHeight = 44.dp,
                    )
                }
            }
        }
    }
}

@Composable
private fun AgyPullDownPanel(
    modifier: Modifier = Modifier,
    expanded: Boolean,
    onExpandedChange: (Boolean) -> Unit,
    statusFreshness: StatusFreshness,
    isRefreshing: Boolean,
    headingUp: Boolean,
    voiceEnabled: Boolean,
    allowVillageSide: Boolean,
    crowdLevel: CrowdLevel,
    mapThemeMode: MapThemeMode,
    onBackToLodge: () -> Unit,
    onToggleHeadingUp: () -> Unit,
    onToggleVoice: () -> Unit,
    onSyncStatus: () -> Unit,
    onToggleVillageSide: () -> Unit,
    onSelectCrowd: (CrowdLevel) -> Unit,
    onSelectMapTheme: (MapThemeMode) -> Unit,
    onOpenFlagIssue: () -> Unit,
    onOpenAllClosures: () -> Unit,
) {
    val agy = LocalAgyPalette.current
    val view = LocalView.current
    var dragAccum by remember { mutableFloatStateOf(0f) }

    Surface(
        modifier = modifier
            .pointerInput(expanded) {
                detectVerticalDragGestures(
                    onDragStart = { dragAccum = 0f },
                    onVerticalDrag = { _, dragAmount -> dragAccum += dragAmount },
                    onDragEnd = {
                        if (!expanded && dragAccum > 36f) onExpandedChange(true)
                        else if (expanded && dragAccum < -36f) onExpandedChange(false)
                        dragAccum = 0f
                    },
                )
            },
        color = agy.bgSurface,
        shape = RoundedCornerShape(bottomStart = 16.dp, bottomEnd = 16.dp),
        border = BorderStroke(1.dp, agy.border),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .statusBarsPadding()
                .padding(horizontal = 12.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                val (statusLabel, dotColor, chipBg) = when (statusFreshness) {
                    StatusFreshness.FRESH -> Triple("Bear Valley · Live", agy.green, agy.tintGreen)
                    StatusFreshness.STALE -> Triple("Status stale", agy.amber, agy.tintAmber)
                    StatusFreshness.NONE -> Triple("Bear Valley · Offline", agy.textMuted, agy.bgSidebar)
                }
                Surface(
                    shape = CircleShape,
                    color = if (expanded) agy.tintPurple else chipBg,
                    border = BorderStroke(1.dp, if (expanded) agy.accent else agy.border),
                    modifier = Modifier
                        .defaultMinSize(minHeight = 48.dp)
                        .clip(CircleShape)
                        .clickable {
                            view.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK)
                            onExpandedChange(!expanded)
                        },
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 13.dp, vertical = 11.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Box(
                            modifier = Modifier
                                .size(8.dp)
                                .clip(CircleShape)
                                .background(dotColor),
                        )
                        Text(
                            text = statusLabel,
                            style = MaterialTheme.typography.labelLarge,
                            fontWeight = FontWeight.Medium,
                            color = agy.textPrimary,
                        )
                        Text(
                            text = if (expanded) "▴" else "▾",
                            style = MaterialTheme.typography.labelMedium,
                            color = agy.textSecondary,
                        )
                    }
                }

                AgyButton(
                    label = "Back to Lodge",
                    onClick = onBackToLodge,
                    primary = true,
                    pill = true,
                    minHeight = 48.dp,
                )
            }

            AnimatedVisibility(
                visible = expanded,
                enter = expandVertically(animationSpec = tween(170)) + fadeIn(animationSpec = tween(140)),
                exit = shrinkVertically(animationSpec = tween(145)) + fadeOut(animationSpec = tween(120)),
            ) {
                Column(
                    modifier = Modifier.fillMaxWidth().padding(top = 4.dp, bottom = 2.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Text(
                        text = "Quick controls",
                        style = MaterialTheme.typography.headlineSmall,
                        color = agy.textPrimary,
                        modifier = Modifier.padding(horizontal = 2.dp),
                    )

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        AgyToggleTile(
                            label = if (headingUp) "Heading-up" else "North-up",
                            subtitle = "Map orientation",
                            active = headingUp,
                            onClick = onToggleHeadingUp,
                            modifier = Modifier.weight(1f),
                            minHeight = 56.dp,
                        )
                        AgyToggleTile(
                            label = if (voiceEnabled) "Voice on" else "Voice muted",
                            subtitle = "Optional audio",
                            active = voiceEnabled,
                            onClick = onToggleVoice,
                            modifier = Modifier.weight(1f),
                            minHeight = 56.dp,
                        )
                    }
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        AgyToggleTile(
                            label = if (isRefreshing) "Syncing…" else "Sync live",
                            subtitle = "Icecoast feed",
                            active = isRefreshing,
                            onClick = onSyncStatus,
                            modifier = Modifier.weight(1f),
                            minHeight = 56.dp,
                        )
                        AgyToggleTile(
                            label = "Village Side",
                            subtitle = if (allowVillageSide) "Included" else "Excluded",
                            active = allowVillageSide,
                            onClick = onToggleVillageSide,
                            modifier = Modifier.weight(1f),
                            minHeight = 56.dp,
                            activeBg = agy.tintAmber,
                            activeBorder = agy.amber,
                        )
                    }

                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text(
                            text = "Map appearance",
                            style = MaterialTheme.typography.labelMedium,
                            color = agy.textSecondary,
                            modifier = Modifier.padding(horizontal = 2.dp),
                        )
                        val modeIdx = MapThemeMode.entries.indexOf(mapThemeMode).coerceAtLeast(0)
                        AgySegmentedControl(
                            options = MapThemeMode.entries.map { it.label },
                            selectedIndex = modeIdx,
                            onSelect = { idx -> onSelectMapTheme(MapThemeMode.entries[idx]) },
                        )
                    }

                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text(
                            text = "Lift queues",
                            style = MaterialTheme.typography.labelMedium,
                            color = agy.textSecondary,
                            modifier = Modifier.padding(horizontal = 2.dp),
                        )
                        val crowdIdx = CrowdLevel.entries.indexOf(crowdLevel).coerceAtLeast(0)
                        AgySegmentedControl(
                            options = CrowdLevel.entries.map { it.label.substringBefore(" ") },
                            selectedIndex = crowdIdx,
                            onSelect = { idx -> onSelectCrowd(CrowdLevel.entries[idx]) },
                        )
                    }

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        AgyButton(
                            label = "All closures & settings",
                            onClick = onOpenAllClosures,
                            modifier = Modifier.weight(1.3f),
                            minHeight = 46.dp,
                            containerColor = agy.bgSidebar,
                        )
                        AgyButton(
                            label = "Flag issue",
                            onClick = onOpenFlagIssue,
                            modifier = Modifier.weight(0.75f),
                            minHeight = 46.dp,
                            containerColor = agy.bgSidebar,
                        )
                    }
                }
            }

            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(14.dp)
                    .clickable(
                        interactionSource = remember { MutableInteractionSource() },
                        indication = null,
                        onClick = { onExpandedChange(!expanded) },
                    ),
                contentAlignment = Alignment.Center,
            ) {
                AgyDragHandle()
            }
        }
    }
}

@Composable
private fun ActiveNavTopCard(
    modifier: Modifier = Modifier,
    activeStepTitle: String,
    nextStepTitle: String?,
    arrow: String,
    metricLabel: String,
    voiceEnabled: Boolean,
    closingWarningLevel: ClosingWarningLevel,
    closingWarningMessage: String,
    onMarkClosed: () -> Unit,
    onReroute: () -> Unit,
    onToggleVoice: () -> Unit,
    onEnd: () -> Unit,
) {
    val agy = LocalAgyPalette.current
    Column(modifier = modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Surface(
            color = agy.bgSurface,
            contentColor = agy.textPrimary,
            shape = RoundedCornerShape(16.dp),
            border = BorderStroke(1.dp, agy.border),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Row(modifier = Modifier.height(IntrinsicSize.Min)) {
                Box(
                    modifier = Modifier
                        .width(3.dp)
                        .fillMaxHeight()
                        .background(agy.accent),
                )
                Column(
                    modifier = Modifier.weight(1f).padding(14.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        Surface(
                            color = agy.tintPurple,
                            contentColor = agy.accent,
                            shape = RoundedCornerShape(11.dp),
                            border = BorderStroke(1.dp, agy.border),
                            modifier = Modifier.size(48.dp),
                        ) {
                            Box(contentAlignment = Alignment.Center) {
                                Text(arrow, fontSize = 24.sp, fontWeight = FontWeight.Medium)
                            }
                        }
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = metricLabel,
                                style = MaterialTheme.typography.headlineMedium.copy(fontFamily = FontFamily.Monospace),
                                fontWeight = FontWeight.Medium,
                                color = agy.textPrimary,
                            )
                            Text(
                                text = activeStepTitle,
                                style = MaterialTheme.typography.titleMedium,
                                fontWeight = FontWeight.Medium,
                                color = agy.textPrimary,
                            )
                            if (nextStepTitle != null) {
                                Text(
                                    text = "Next: $nextStepTitle",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = agy.textSecondary,
                                )
                            }
                        }
                    }
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        AgyButton(
                            label = "Closed",
                            onClick = onMarkClosed,
                            modifier = Modifier.weight(1f),
                            minHeight = 44.dp,
                            containerColor = agy.bgSidebar,
                        )
                        AgyButton(
                            label = "Reroute",
                            onClick = onReroute,
                            modifier = Modifier.weight(1f),
                            minHeight = 44.dp,
                            containerColor = agy.bgSidebar,
                        )
                        AgyButton(
                            label = if (voiceEnabled) "Audio" else "Muted",
                            onClick = onToggleVoice,
                            modifier = Modifier.weight(1f),
                            minHeight = 44.dp,
                            containerColor = if (voiceEnabled) agy.tintPurple else agy.bgSidebar,
                            contentColor = if (voiceEnabled) agy.accent else agy.textPrimary,
                            borderColor = if (voiceEnabled) agy.accent else agy.border,
                        )
                        AgyButton(
                            label = "End",
                            onClick = onEnd,
                            danger = true,
                            minHeight = 44.dp,
                        )
                    }
                }
            }
        }

        if (closingWarningLevel != ClosingWarningLevel.NONE) {
            val isMissed = closingWarningLevel == ClosingWarningLevel.MISSED
            AgyStatusBanner(
                text = closingWarningMessage,
                dotColor = if (isMissed) agy.red else agy.amber,
                backgroundColor = if (isMissed) agy.tintRed else agy.tintAmber,
            )
        }
    }
}

@Composable
private fun AgyBottomDock(
    openLifts: Int,
    totalLifts: Int,
    runCount: Int,
    onWhereTo: () -> Unit,
    onLifts: () -> Unit,
    onRuns: () -> Unit,
) {
    val agy = LocalAgyPalette.current
    Surface(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(16.dp),
        color = agy.bgSurface,
        border = BorderStroke(1.dp, agy.border),
    ) {
        Row(
            modifier = Modifier.padding(6.dp),
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            AgyButton(
                label = "Where to?",
                onClick = onWhereTo,
                primary = true,
                modifier = Modifier.weight(1.15f),
                minHeight = 48.dp,
                horizontalPadding = 8.dp,
            )
            AgyButton(
                label = "Lifts ($openLifts/$totalLifts)",
                onClick = onLifts,
                modifier = Modifier.weight(1.05f),
                minHeight = 48.dp,
                horizontalPadding = 8.dp,
            )
            AgyButton(
                label = "Runs ($runCount)",
                onClick = onRuns,
                modifier = Modifier.weight(0.95f),
                minHeight = 48.dp,
                horizontalPadding = 8.dp,
            )
        }
    }
}

private fun navArrowSymbol(action: NavAction): String = when (action) {
    NavAction.TURN_LEFT -> "←"
    NavAction.BEAR_LEFT -> "↖"
    NavAction.TURN_RIGHT -> "→"
    NavAction.BEAR_RIGHT -> "↗"
    NavAction.BOARD_LIFT -> "⇪"
    NavAction.EXIT_LIFT -> "↘"
    NavAction.WALK -> "⋯"
    NavAction.ARRIVE -> "◎"
    else -> "↓"
}
