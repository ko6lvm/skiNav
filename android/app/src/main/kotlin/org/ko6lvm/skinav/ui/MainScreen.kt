package org.ko6lvm.skinav.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import org.ko6lvm.skinav.core.nav.NavMotionState
import org.ko6lvm.skinav.core.routing.ClosingWarningLevel
import org.ko6lvm.skinav.core.routing.NavAction
import org.ko6lvm.skinav.core.status.StatusFreshness
import org.ko6lvm.skinav.state.AppController
import org.ko6lvm.skinav.ui.map.SkiMapCanvas
import org.ko6lvm.skinav.ui.theme.SkiColors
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
    val snackbarHostState = remember { SnackbarHostState() }

    LaunchedEffect(state.snackbarMessage) {
        val msg = state.snackbarMessage ?: return@LaunchedEffect
        snackbarHostState.showSnackbar(msg)
        controller.consumeSnackbar()
    }

    Scaffold(
        snackbarHost = { SnackbarHost(snackbarHostState) },
    ) { padding ->
        Box(modifier = Modifier.fillMaxSize().padding(padding)) {
            SkiMapCanvas(
                pack = state.pack,
                status = state.status,
                activeRoute = state.activeNav?.route ?: state.previewRoute,
                gpsFix = state.lastGpsFix,
                issueFlags = state.issueFlags,
                headingUp = state.headingUp,
                onFeatureTap = { nodeId, label ->
                    controller.previewRouteTo(nodeId, label)
                },
            )

            // TOP OVERLAY: Active-nav glanceable turn card OR status + "Back to Lodge" pill
            Column(
                modifier = Modifier
                    .align(Alignment.TopCenter)
                    .fillMaxWidth()
                    .padding(12.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                val active = state.activeNav
                if (active != null) {
                    val arrow = when (active.currentStep.action) {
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
                    Surface(
                        color = SkiColors.Primary,
                        contentColor = Color.White,
                        shape = RoundedCornerShape(16.dp),
                        shadowElevation = 6.dp,
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Column(Modifier.padding(14.dp)) {
                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                                Text(arrow, fontSize = 30.sp, fontWeight = FontWeight.Medium)
                                Column(Modifier.weight(1f)) {
                                    Text(
                                        if (active.motionState == NavMotionState.RIDING_LIFT) {
                                            val etaMin = max(1, ((active.liftEtaSec ?: 60.0) / 60.0).roundToInt())
                                            "On lift · ~$etaMin min"
                                        } else if (active.motionState == NavMotionState.OFF_ROUTE_PENDING) {
                                            "Off trail — rechecking…"
                                        } else {
                                            "${active.distanceToNextStepM.roundToInt()} m"
                                        },
                                        fontSize = 13.sp,
                                        color = Color(0xFFBAE6FD),
                                    )
                                    Text(active.currentStep.title, fontSize = 20.sp, fontWeight = FontWeight.Medium)
                                    active.nextStep?.let { next ->
                                        Text("Next: ${next.title}", fontSize = 13.sp, color = Color(0xFFE0F2FE))
                                    }
                                }
                            }
                            Spacer(Modifier.height(10.dp))
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                FilledTonalButton(
                                    onClick = { controller.markCurrentSegmentClosedAndReroute() },
                                    modifier = Modifier.height(42.dp),
                                ) { Text("Closed", fontSize = 13.sp) }
                                FilledTonalButton(
                                    onClick = { controller.forceReroute() },
                                    modifier = Modifier.height(42.dp),
                                ) { Text("Reroute", fontSize = 13.sp) }
                                FilledTonalButton(
                                    onClick = { controller.toggleVoice() },
                                    modifier = Modifier.height(42.dp),
                                ) { Text(if (state.voiceEnabled) "Audio" else "Muted", fontSize = 13.sp) }
                                Spacer(Modifier.weight(1f))
                                Button(
                                    onClick = { controller.stopNavigation() },
                                    colors = ButtonDefaults.buttonColors(containerColor = SkiColors.DangerFg),
                                    modifier = Modifier.height(42.dp),
                                ) { Text("End", fontSize = 13.sp) }
                            }
                        }
                    }
                    if (active.route.closingWarning.level != ClosingWarningLevel.NONE) {
                        val missed = active.route.closingWarning.level == ClosingWarningLevel.MISSED
                        Surface(
                            color = if (missed) SkiColors.DangerBg else SkiColors.WarnBg,
                            shape = RoundedCornerShape(10.dp),
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Text(
                                active.route.closingWarning.message,
                                color = if (missed) SkiColors.DangerFg else SkiColors.WarnFg,
                                modifier = Modifier.padding(10.dp),
                                fontSize = 13.sp,
                                fontWeight = FontWeight.Medium,
                            )
                        }
                    }
                } else {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Surface(
                            onClick = { sheet = ActiveSheet.CLOSURES },
                            shape = RoundedCornerShape(20.dp),
                            color = when (state.status.freshness) {
                                StatusFreshness.FRESH -> SkiColors.OkBg
                                StatusFreshness.STALE -> SkiColors.WarnBg
                                StatusFreshness.NONE -> SkiColors.Surface
                            },
                            border = BorderStroke(1.dp, SkiColors.Border),
                            shadowElevation = 2.dp,
                        ) {
                            val label = when (state.status.freshness) {
                                StatusFreshness.FRESH -> "Bear Valley · Live"
                                StatusFreshness.STALE -> "Status stale"
                                StatusFreshness.NONE -> "Bear Valley · Offline"
                            }
                            Text(
                                label,
                                color = when (state.status.freshness) {
                                    StatusFreshness.FRESH -> SkiColors.OkFg
                                    StatusFreshness.STALE -> SkiColors.WarnFg
                                    StatusFreshness.NONE -> SkiColors.TextPrimary
                                },
                                fontSize = 13.sp,
                                modifier = Modifier.padding(horizontal = 14.dp, vertical = 9.dp),
                            )
                        }

                        Button(
                            onClick = { controller.previewBackToLodge() },
                            shape = RoundedCornerShape(24.dp),
                            modifier = Modifier.height(48.dp),
                        ) {
                            Text("Back to Lodge", fontWeight = FontWeight.Medium)
                        }
                    }
                }
            }

            // BOTTOM OVERLAY: Preview sheet OR glove-friendly main controls
            val preview = state.previewRoute
            if (preview != null && state.activeNav == null) {
                Surface(
                    color = SkiColors.Surface,
                    shape = RoundedCornerShape(topStart = 20.dp, topEnd = 20.dp),
                    shadowElevation = 10.dp,
                    modifier = Modifier.align(Alignment.BottomCenter).fillMaxWidth(),
                ) {
                    RoutePreviewSheet(
                        route = preview,
                        onGo = { controller.startNavigation(preview, simulate = false) },
                        onSimulate = { controller.startNavigation(preview, simulate = true) },
                        onCancel = { controller.dismissPreview() },
                    )
                }
            } else {
                Row(
                    modifier = Modifier
                        .align(Alignment.BottomCenter)
                        .fillMaxWidth()
                        .padding(12.dp),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Button(
                        onClick = { sheet = ActiveSheet.DESTINATIONS },
                        shape = RoundedCornerShape(14.dp),
                        modifier = Modifier.weight(1f).height(54.dp),
                    ) {
                        Text("Where to?", fontSize = 16.sp)
                    }
                    Surface(
                        onClick = { controller.toggleHeadingUp() },
                        shape = RoundedCornerShape(14.dp),
                        color = if (state.headingUp) SkiColors.Primary else SkiColors.Surface,
                        border = BorderStroke(1.dp, SkiColors.Border),
                        shadowElevation = 3.dp,
                        modifier = Modifier.height(54.dp),
                    ) {
                        Box(Modifier.padding(horizontal = 12.dp), contentAlignment = Alignment.Center) {
                            Text(if (state.headingUp) "HDG" else "N↑", color = if (state.headingUp) Color.White else SkiColors.TextPrimary, fontWeight = FontWeight.Medium)
                        }
                    }
                    Surface(
                        onClick = { sheet = ActiveSheet.FLAG_ISSUE },
                        shape = RoundedCornerShape(14.dp),
                        color = SkiColors.Surface,
                        border = BorderStroke(1.dp, SkiColors.Border),
                        shadowElevation = 3.dp,
                        modifier = Modifier.height(54.dp),
                    ) {
                        Box(Modifier.padding(horizontal = 12.dp), contentAlignment = Alignment.Center) {
                            Text("Flag", color = SkiColors.TextPrimary, fontWeight = FontWeight.Medium)
                        }
                    }
                    Surface(
                        onClick = { sheet = ActiveSheet.RUNS },
                        shape = RoundedCornerShape(14.dp),
                        color = SkiColors.Surface,
                        border = BorderStroke(1.dp, SkiColors.Border),
                        shadowElevation = 3.dp,
                        modifier = Modifier.height(54.dp),
                    ) {
                        Box(Modifier.padding(horizontal = 12.dp), contentAlignment = Alignment.Center) {
                            Text("Runs (${state.runs.size})", color = SkiColors.TextPrimary, fontWeight = FontWeight.Medium)
                        }
                    }
                }
            }
        }
    }

    if (sheet != ActiveSheet.NONE) {
        ModalBottomSheet(onDismissRequest = { sheet = ActiveSheet.NONE }) {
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
                ActiveSheet.NONE -> {}
            }
        }
    }
}
