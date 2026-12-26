package org.ko6lvm.skinav.ui

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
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
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.IntSize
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
    val state by controller.state.collectAsState()
    var sheet by remember { mutableStateOf(ActiveSheet.NONE) }
    var pullDownExpanded by remember { mutableStateOf(false) }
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
        targetValue = if (pullDownExpanded && state.activeNav == null) 0.32f else 0f,
        animationSpec = expressiveAlphaSpring(),
        label = "pullDownScrim",
    )

    Box(modifier = Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background)) {
        // Full-bleed edge-to-edge map (with optional API 31+ RenderEffect blur when quick panel opens)
        Box(
            modifier = Modifier
                .fillMaxSize()
                .expressiveBackdropBlur(enabled = pullDownExpanded && state.activeNav == null),
        ) {
            SkiMapCanvas(
                pack = state.pack,
                status = state.status,
                activeRoute = state.activeNav?.route ?: state.previewRoute,
                gpsFix = state.lastGpsFix,
                issueFlags = state.issueFlags,
                headingUp = state.headingUp,
                onFeatureTap = { nodeId, label ->
                    if (!pullDownExpanded) {
                        controller.previewRouteTo(nodeId, label)
                    }
                },
            )
        }

        // Pull-down scrim overlay (tap anywhere to collapse)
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

        // TOP OVERLAY: Active-nav glanceable turn card OR M3E Pull-Down Quick Panel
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
            ExpressivePullDownPanel(
                modifier = Modifier
                    .align(Alignment.TopCenter)
                    .fillMaxWidth(),
                expanded = pullDownExpanded,
                onExpandedChange = { pullDownExpanded = it },
                statusFreshness = state.status.freshness,
                isRefreshing = state.isRefreshingStatus,
                headingUp = state.headingUp,
                voiceEnabled = state.voiceEnabled,
                allowVillageSide = state.prefs.allowVillageSide,
                crowdLevel = state.prefs.crowdLevel,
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
                onOpenAllClosures = {
                    pullDownExpanded = false
                    sheet = ActiveSheet.CLOSURES
                },
            )
        }

        // BOTTOM OVERLAY: Inline Route Preview Sheet OR floating M3E toolbar dock
        val preview = state.previewRoute
        if (preview != null && active == null) {
            Surface(
                color = MaterialTheme.colorScheme.surfaceContainerLow,
                shape = RoundedCornerShape(topStart = 28.dp, topEnd = 28.dp),
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .fillMaxWidth(),
            ) {
                Column(modifier = Modifier.navigationBarsPadding()) {
                    Box(
                        modifier = Modifier.fillMaxWidth().padding(top = 12.dp, bottom = 4.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        ExpressiveDragHandle()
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
            FloatingBottomToolbar(
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .navigationBarsPadding()
                    .padding(horizontal = 16.dp, vertical = 14.dp),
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

        // Snackbar positioned above the floating toolbar / preview sheet
        SnackbarHost(
            hostState = snackbarHostState,
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .navigationBarsPadding()
                .padding(bottom = if (preview != null && active == null) 280.dp else 92.dp, start = 16.dp, end = 16.dp),
        )
    }

    if (sheet != ActiveSheet.NONE) {
        ModalBottomSheet(
            onDismissRequest = { sheet = ActiveSheet.NONE },
            shape = RoundedCornerShape(topStart = 28.dp, topEnd = 28.dp),
            containerColor = MaterialTheme.colorScheme.surfaceContainerLow,
            scrimColor = MaterialTheme.colorScheme.scrim.copy(alpha = 0.32f),
            dragHandle = {
                BottomSheetDefaults.DragHandle(
                    width = 32.dp,
                    height = 4.dp,
                    color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.4f),
                )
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
private fun ExpressivePullDownPanel(
    modifier: Modifier = Modifier,
    expanded: Boolean,
    onExpandedChange: (Boolean) -> Unit,
    statusFreshness: StatusFreshness,
    isRefreshing: Boolean,
    headingUp: Boolean,
    voiceEnabled: Boolean,
    allowVillageSide: Boolean,
    crowdLevel: CrowdLevel,
    onBackToLodge: () -> Unit,
    onToggleHeadingUp: () -> Unit,
    onToggleVoice: () -> Unit,
    onSyncStatus: () -> Unit,
    onToggleVillageSide: () -> Unit,
    onSelectCrowd: (CrowdLevel) -> Unit,
    onOpenAllClosures: () -> Unit,
) {
    val bottomCorner by animateDpAsState(
        targetValue = if (expanded) 28.dp else 24.dp,
        animationSpec = expressiveSpatialDpSpring(),
        label = "panelCorner",
    )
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
        color = MaterialTheme.colorScheme.surfaceContainerHigh.copy(alpha = if (expanded) 0.98f else 0.92f),
        shape = RoundedCornerShape(bottomStart = bottomCorner, bottomEnd = bottomCorner),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .statusBarsPadding()
                .padding(horizontal = 14.dp, vertical = 10.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            // Always-visible compact top row: status chip + 1-tap Back to Lodge
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                val (statusLabel, statusBg, statusFg) = when (statusFreshness) {
                    StatusFreshness.FRESH -> Triple(
                        "Bear Valley · Live",
                        MaterialTheme.colorScheme.secondaryContainer,
                        MaterialTheme.colorScheme.onSecondaryContainer,
                    )
                    StatusFreshness.STALE -> Triple(
                        "Status stale",
                        MaterialTheme.colorScheme.tertiaryContainer,
                        MaterialTheme.colorScheme.onTertiaryContainer,
                    )
                    StatusFreshness.NONE -> Triple(
                        "Bear Valley · Offline",
                        MaterialTheme.colorScheme.surfaceContainerHighest,
                        MaterialTheme.colorScheme.onSurface,
                    )
                }
                ExpressiveMorphingTile(
                    label = statusLabel,
                    active = expanded,
                    onClick = { onExpandedChange(!expanded) },
                    minHeight = 48.dp,
                    inactiveRadius = 24.dp,
                    activeRadius = 14.dp,
                    inactiveContainerColor = statusBg,
                    inactiveContentColor = statusFg,
                    activeContainerColor = MaterialTheme.colorScheme.primaryContainer,
                    activeContentColor = MaterialTheme.colorScheme.onPrimaryContainer,
                )

                ExpressiveMorphingTile(
                    label = "Back to Lodge",
                    active = true,
                    onClick = onBackToLodge,
                    minHeight = 48.dp,
                    inactiveRadius = 24.dp,
                    activeRadius = 24.dp,
                    activeContainerColor = MaterialTheme.colorScheme.primary,
                    activeContentColor = MaterialTheme.colorScheme.onPrimary,
                )
            }

            // Spring-expanded Quick Panel shade
            AnimatedVisibility(
                visible = expanded,
                enter = expandVertically(
                    animationSpec = spring<IntSize>(
                        dampingRatio = Spring.DampingRatioLowBouncy,
                        stiffness = Spring.StiffnessMediumLow,
                    ),
                ) + fadeIn(animationSpec = expressiveAlphaSpring()),
                exit = shrinkVertically(
                    animationSpec = spring<IntSize>(
                        dampingRatio = Spring.DampingRatioLowBouncy,
                        stiffness = Spring.StiffnessMediumLow,
                    ),
                ) + fadeOut(animationSpec = expressiveAlphaSpring()),
            ) {
                Column(
                    modifier = Modifier.fillMaxWidth().padding(top = 6.dp, bottom = 4.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Text(
                        text = "Quick Controls",
                        style = MaterialTheme.typography.headlineSmall,
                        color = MaterialTheme.colorScheme.onSurface,
                        modifier = Modifier.padding(horizontal = 4.dp),
                    )

                    // 2x2 morphing pill action tiles
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        ExpressiveMorphingTile(
                            label = if (headingUp) "Heading-Up" else "North-Up",
                            subtitle = "Map orientation",
                            active = headingUp,
                            onClick = onToggleHeadingUp,
                            modifier = Modifier.weight(1f),
                            minHeight = 62.dp,
                        )
                        ExpressiveMorphingTile(
                            label = if (voiceEnabled) "Voice On" else "Voice Muted",
                            subtitle = "Optional audio",
                            active = voiceEnabled,
                            onClick = onToggleVoice,
                            modifier = Modifier.weight(1f),
                            minHeight = 62.dp,
                        )
                    }
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        ExpressiveMorphingTile(
                            label = if (isRefreshing) "Syncing…" else "Sync Live",
                            subtitle = "Icecoast feed",
                            active = isRefreshing,
                            onClick = onSyncStatus,
                            modifier = Modifier.weight(1f),
                            minHeight = 62.dp,
                        )
                        ExpressiveMorphingTile(
                            label = "Village Side",
                            subtitle = if (allowVillageSide) "Included" else "Excluded",
                            active = allowVillageSide,
                            onClick = onToggleVillageSide,
                            modifier = Modifier.weight(1f),
                            minHeight = 62.dp,
                            activeContainerColor = MaterialTheme.colorScheme.tertiaryContainer,
                            activeContentColor = MaterialTheme.colorScheme.onTertiaryContainer,
                        )
                    }

                    // Crowd level pill group
                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text(
                            text = "Lift Queues",
                            style = MaterialTheme.typography.labelLarge,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.padding(horizontal = 4.dp),
                        )
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            CrowdLevel.entries.forEach { level ->
                                ExpressiveMorphingTile(
                                    label = level.label.substringBefore(" "),
                                    subtitle = level.label.substringAfter(" ").trim('(', ')'),
                                    active = crowdLevel == level,
                                    onClick = { onSelectCrowd(level) },
                                    modifier = Modifier.weight(1f),
                                    minHeight = 52.dp,
                                    activeContainerColor = MaterialTheme.colorScheme.secondaryContainer,
                                    activeContentColor = MaterialTheme.colorScheme.onSecondaryContainer,
                                )
                            }
                        }
                    }

                    ExpressiveMorphingTile(
                        label = "All Closures & Settings",
                        active = false,
                        onClick = onOpenAllClosures,
                        modifier = Modifier.fillMaxWidth(),
                        minHeight = 50.dp,
                        inactiveContainerColor = MaterialTheme.colorScheme.surfaceContainerHighest,
                        inactiveContentColor = MaterialTheme.colorScheme.onSurface,
                    )
                }
            }

            // Centered M3E drag handle indicator (tap or swipe)
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(18.dp)
                    .clickable(
                        interactionSource = remember { MutableInteractionSource() },
                        indication = null,
                        onClick = { onExpandedChange(!expanded) },
                    ),
                contentAlignment = Alignment.Center,
            ) {
                ExpressiveDragHandle()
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
    Column(modifier = modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Surface(
            color = MaterialTheme.colorScheme.primaryContainer,
            contentColor = MaterialTheme.colorScheme.onPrimaryContainer,
            shape = ShapeDefaults.ExtraLarge,
            modifier = Modifier.fillMaxWidth(),
        ) {
            Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(14.dp),
                ) {
                    Surface(
                        color = MaterialTheme.colorScheme.primary,
                        contentColor = MaterialTheme.colorScheme.onPrimary,
                        shape = CircleShape,
                        modifier = Modifier.size(56.dp),
                    ) {
                        Box(contentAlignment = Alignment.Center) {
                            Text(arrow, fontSize = 28.sp, fontWeight = FontWeight.Bold)
                        }
                    }
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = metricLabel,
                            style = MaterialTheme.typography.headlineMedium,
                            color = MaterialTheme.colorScheme.onPrimaryContainer,
                        )
                        Text(
                            text = activeStepTitle,
                            style = MaterialTheme.typography.titleMedium,
                            color = MaterialTheme.colorScheme.onPrimaryContainer,
                        )
                        if (nextStepTitle != null) {
                            Text(
                                text = "Next: $nextStepTitle",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onPrimaryContainer.copy(alpha = 0.78f),
                            )
                        }
                    }
                }
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    ExpressiveMorphingTile(
                        label = "Closed",
                        active = false,
                        onClick = onMarkClosed,
                        modifier = Modifier.weight(1f),
                        minHeight = 48.dp,
                        inactiveContainerColor = MaterialTheme.colorScheme.surfaceContainerLowest,
                        inactiveContentColor = MaterialTheme.colorScheme.onSurface,
                    )
                    ExpressiveMorphingTile(
                        label = "Reroute",
                        active = false,
                        onClick = onReroute,
                        modifier = Modifier.weight(1f),
                        minHeight = 48.dp,
                        inactiveContainerColor = MaterialTheme.colorScheme.surfaceContainerLowest,
                        inactiveContentColor = MaterialTheme.colorScheme.onSurface,
                    )
                    ExpressiveMorphingTile(
                        label = if (voiceEnabled) "Audio" else "Muted",
                        active = voiceEnabled,
                        onClick = onToggleVoice,
                        modifier = Modifier.weight(1f),
                        minHeight = 48.dp,
                        activeContainerColor = MaterialTheme.colorScheme.primary,
                        activeContentColor = MaterialTheme.colorScheme.onPrimary,
                        inactiveContainerColor = MaterialTheme.colorScheme.surfaceContainerLowest,
                        inactiveContentColor = MaterialTheme.colorScheme.onSurface,
                    )
                    ExpressiveMorphingTile(
                        label = "End",
                        active = true,
                        onClick = onEnd,
                        minHeight = 48.dp,
                        activeRadius = 24.dp,
                        activeContainerColor = MaterialTheme.colorScheme.errorContainer,
                        activeContentColor = MaterialTheme.colorScheme.onErrorContainer,
                    )
                }
            }
        }

        if (closingWarningLevel != ClosingWarningLevel.NONE) {
            val isMissed = closingWarningLevel == ClosingWarningLevel.MISSED
            Surface(
                color = if (isMissed) MaterialTheme.colorScheme.errorContainer else MaterialTheme.colorScheme.tertiaryContainer,
                contentColor = if (isMissed) MaterialTheme.colorScheme.onErrorContainer else MaterialTheme.colorScheme.onTertiaryContainer,
                shape = RoundedCornerShape(20.dp),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Text(
                    text = closingWarningMessage,
                    style = MaterialTheme.typography.labelLarge,
                    modifier = Modifier.padding(horizontal = 16.dp, vertical = 12.dp),
                )
            }
        }
    }
}

@Composable
private fun FloatingBottomToolbar(
    modifier: Modifier = Modifier,
    runCount: Int,
    onWhereTo: () -> Unit,
    onFlag: () -> Unit,
    onRuns: () -> Unit,
) {
    Surface(
        modifier = modifier.fillMaxWidth(),
        shape = RoundedCornerShape(28.dp),
        color = MaterialTheme.colorScheme.surfaceContainerHigh,
    ) {
        Row(
            modifier = Modifier.padding(6.dp),
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            ExpressiveMorphingTile(
                label = "Where to?",
                active = true,
                onClick = onWhereTo,
                modifier = Modifier.weight(1.4f),
                minHeight = 54.dp,
                activeRadius = 24.dp,
                activeContainerColor = MaterialTheme.colorScheme.primary,
                activeContentColor = MaterialTheme.colorScheme.onPrimary,
            )
            ExpressiveMorphingTile(
                label = "Flag",
                active = false,
                onClick = onFlag,
                modifier = Modifier.weight(0.8f),
                minHeight = 54.dp,
                inactiveContainerColor = MaterialTheme.colorScheme.surfaceContainerLowest,
                inactiveContentColor = MaterialTheme.colorScheme.onSurface,
            )
            ExpressiveMorphingTile(
                label = "Runs ($runCount)",
                active = false,
                onClick = onRuns,
                modifier = Modifier.weight(0.95f),
                minHeight = 54.dp,
                inactiveContainerColor = MaterialTheme.colorScheme.surfaceContainerLowest,
                inactiveContentColor = MaterialTheme.colorScheme.onSurface,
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
