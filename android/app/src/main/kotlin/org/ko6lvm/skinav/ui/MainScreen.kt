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
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import org.ko6lvm.skinav.core.nav.NavMotionState
import org.ko6lvm.skinav.core.routing.ClosingWarningLevel
import org.ko6lvm.skinav.core.routing.CrowdLevel
import org.ko6lvm.skinav.core.routing.NavAction
import org.ko6lvm.skinav.core.status.StatusFreshness
import org.ko6lvm.skinav.state.AppController
import org.ko6lvm.skinav.ui.components.*
import org.ko6lvm.skinav.ui.map.SkiMapCanvas
import org.ko6lvm.skinav.ui.map.SkiTerrain3dCanvas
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
fun MainScreen(controller: AppController) {
    val agy = LocalAgyPalette.current
    val state by controller.state.collectAsState()
    var sheet by remember { mutableStateOf(ActiveSheet.NONE) }
    var pullDownExpanded by remember { mutableStateOf(false) }
    var recenterToken by remember { mutableIntStateOf(0) }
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

    Box(modifier = Modifier.fillMaxSize().background(agy.bgCanvas)) {
        if (state.is3dView) {
            SkiTerrain3dCanvas(
                pack = state.pack,
                status = state.status,
                activeRoute = activeRoute,
                gpsFix = state.lastGpsFix,
                issueFlags = state.issueFlags,
                headingUp = state.headingUp,
                isPreviewSheetVisible = isPreviewSheetVisible,
                recenterToken = recenterToken,
                onFeatureTap = { nodeId, label ->
                    if (!pullDownExpanded) {
                        controller.previewRouteTo(nodeId, label)
                    }
                },
            )
        } else {
            SkiMapCanvas(
                pack = state.pack,
                status = state.status,
                activeRoute = activeRoute,
                gpsFix = state.lastGpsFix,
                issueFlags = state.issueFlags,
                headingUp = state.headingUp,
                isPreviewSheetVisible = isPreviewSheetVisible,
                recenterToken = recenterToken,
                onFeatureTap = { nodeId, label ->
                    if (!pullDownExpanded) {
                        controller.previewRouteTo(nodeId, label)
                    }
                },
            )
        }

        // Right-edge AgyRemote map controls (3D/2D toggle + Fit route)
        Column(
            modifier = Modifier
                .align(Alignment.BottomEnd)
                .navigationBarsPadding()
                .padding(
                    end = 12.dp,
                    bottom = if (isPreviewSheetVisible) 316.dp else 88.dp,
                ),
            verticalArrangement = Arrangement.spacedBy(6.dp),
            horizontalAlignment = Alignment.End,
        ) {
            if (activeRoute != null) {
                AgyButton(
                    label = "Fit",
                    onClick = { recenterToken++ },
                    modifier = Modifier.width(64.dp),
                    minHeight = 48.dp,
                )
            }
            AgyToggleTile(
                label = if (state.is3dView) "3D" else "2D",
                active = state.is3dView,
                onClick = controller::toggle3dView,
                modifier = Modifier.width(64.dp),
                minHeight = 48.dp,
            )
        }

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
                    .fillMaxWidth(),
                expanded = pullDownExpanded,
                onExpandedChange = { pullDownExpanded = it },
                statusFreshness = state.status.freshness,
                isRefreshing = state.isRefreshingStatus,
                headingUp = state.headingUp,
                is3dView = state.is3dView,
                voiceEnabled = state.voiceEnabled,
                allowVillageSide = state.prefs.allowVillageSide,
                crowdLevel = state.prefs.crowdLevel,
                onBackToLodge = {
                    pullDownExpanded = false
                    controller.previewBackToLodge()
                },
                onToggleHeadingUp = controller::toggleHeadingUp,
                onToggle3dView = controller::toggle3dView,
                onToggleVoice = controller::toggleVoice,
                onSyncStatus = controller::refreshRemoteStatus,
                onToggleVillageSide = {
                    controller.updatePreferences { it.copy(allowVillageSide = !it.allowVillageSide) }
                },
                onSelectCrowd = { c ->
                    controller.updatePreferences { it.copy(crowdLevel = c) }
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
                    .fillMaxWidth(),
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
                        onGo = { controller.startNavigation(preview, simulate = false) },
                        onSimulate = { controller.startNavigation(preview, simulate = true) },
                        onCancel = controller::dismissPreview,
                    )
                }
            }
        } else {
            AgyBottomDock(
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .navigationBarsPadding()
                    .padding(horizontal = 12.dp, vertical = 12.dp),
                runCount = state.runs.size,
                onWhereTo = {
                    pullDownExpanded = false
                    sheet = ActiveSheet.DESTINATIONS
                },
                onFlag = {
                    pullDownExpanded = false
                    sheet = ActiveSheet.FLAG_ISSUE
                },
                onRuns = {
                    pullDownExpanded = false
                    sheet = ActiveSheet.RUNS
                },
            )
        }

        SnackbarHost(
            hostState = snackbarHostState,
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .navigationBarsPadding()
                .padding(bottom = if (preview != null && active == null) 280.dp else 86.dp, start = 14.dp, end = 14.dp),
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
private fun AgyPullDownPanel(
    modifier: Modifier = Modifier,
    expanded: Boolean,
    onExpandedChange: (Boolean) -> Unit,
    statusFreshness: StatusFreshness,
    isRefreshing: Boolean,
    headingUp: Boolean,
    is3dView: Boolean,
    voiceEnabled: Boolean,
    allowVillageSide: Boolean,
    crowdLevel: CrowdLevel,
    onBackToLodge: () -> Unit,
    onToggleHeadingUp: () -> Unit,
    onToggle3dView: () -> Unit,
    onToggleVoice: () -> Unit,
    onSyncStatus: () -> Unit,
    onToggleVillageSide: () -> Unit,
    onSelectCrowd: (CrowdLevel) -> Unit,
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
                        .defaultMinSize(minHeight = 44.dp)
                        .clip(CircleShape)
                        .clickable {
                            view.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK)
                            onExpandedChange(!expanded)
                        },
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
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
                    }
                }

                AgyButton(
                    label = "Back to Lodge",
                    onClick = onBackToLodge,
                    primary = true,
                    pill = true,
                    minHeight = 44.dp,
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

                    AgyToggleTile(
                        label = "3D terrain",
                        subtitle = if (is3dView) "3D elevation" else "2D flat",
                        active = is3dView,
                        onClick = onToggle3dView,
                        modifier = Modifier.fillMaxWidth(),
                        minHeight = 52.dp,
                    )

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

                    AgyButton(
                        label = "All closures & settings",
                        onClick = onOpenAllClosures,
                        modifier = Modifier.fillMaxWidth(),
                        minHeight = 46.dp,
                        containerColor = agy.bgSidebar,
                    )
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
                // 3.dp Iris left accent stripe echoing AgyRemote's .plan-mode-banner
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
    modifier: Modifier = Modifier,
    runCount: Int,
    onWhereTo: () -> Unit,
    onFlag: () -> Unit,
    onRuns: () -> Unit,
) {
    val agy = LocalAgyPalette.current
    Surface(
        modifier = modifier.fillMaxWidth(),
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
                modifier = Modifier.weight(1.4f),
                minHeight = 48.dp,
            )
            AgyButton(
                label = "Flag",
                onClick = onFlag,
                modifier = Modifier.weight(0.75f),
                minHeight = 48.dp,
            )
            AgyButton(
                label = "Runs ($runCount)",
                onClick = onRuns,
                modifier = Modifier.weight(0.95f),
                minHeight = 48.dp,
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
