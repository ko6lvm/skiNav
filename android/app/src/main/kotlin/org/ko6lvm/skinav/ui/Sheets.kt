package org.ko6lvm.skinav.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import org.ko6lvm.skinav.BuildConfig
import org.ko6lvm.skinav.core.feedback.IssueTag
import org.ko6lvm.skinav.core.feedback.MapIssueFlag
import org.ko6lvm.skinav.core.model.Difficulty
import org.ko6lvm.skinav.core.model.ResortGraph
import org.ko6lvm.skinav.core.nav.NavigatedRunRecord
import org.ko6lvm.skinav.core.routing.*
import org.ko6lvm.skinav.core.status.MergedStatus
import org.ko6lvm.skinav.core.status.StatusFreshness
import org.ko6lvm.skinav.ui.theme.SkiColors
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import kotlin.math.max
import kotlin.math.roundToInt

@Composable
fun DifficultyBadge(difficulty: Difficulty?) {
    val (symbol, bg) = when (difficulty) {
        Difficulty.GREEN -> "●" to SkiColors.DiffGreen
        Difficulty.BLUE -> "■" to SkiColors.DiffBlue
        Difficulty.BLACK -> "◆" to SkiColors.DiffBlack
        Difficulty.DOUBLE_BLACK -> "◆◆" to SkiColors.DiffDoubleBlack
        null -> "•" to SkiColors.Primary
    }
    Text(
        text = symbol,
        color = Color.White,
        fontSize = 11.sp,
        fontWeight = FontWeight.Medium,
        modifier = Modifier
            .background(bg, RoundedCornerShape(6.dp))
            .padding(horizontal = 7.dp, vertical = 2.dp),
    )
}

@Composable
fun DestinationPickerSheet(
    graph: ResortGraph,
    prefs: RoutePreferences,
    status: MergedStatus,
    customStartNodeId: String?,
    onSelectDestination: (String, String) -> Unit,
    onUpdatePrefs: ((RoutePreferences) -> RoutePreferences) -> Unit,
    onSetCustomStart: (String?) -> Unit,
    onClose: () -> Unit,
) {
    var tab by remember { mutableIntStateOf(0) }
    var query by remember { mutableStateOf("") }
    var showStartPicker by remember { mutableStateOf(false) }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .fillMaxHeight(0.86f)
            .padding(horizontal = 16.dp, vertical = 8.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Text("Pick Destination", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Medium)
            TextButton(onClick = onClose) { Text("Close") }
        }

        // Start point selector pill
        OutlinedButton(
            onClick = { showStartPicker = !showStartPicker },
            modifier = Modifier.fillMaxWidth().padding(bottom = 8.dp),
        ) {
            val startText = customStartNodeId?.let { graph.nodeLabel(it) } ?: "Auto (lift top / GPS / Day Lodge)"
            Text("From: $startText", maxLines = 1)
        }

        if (showStartPicker) {
            Surface(
                shape = RoundedCornerShape(10.dp),
                border = BorderStroke(1.dp, SkiColors.Border),
                modifier = Modifier.fillMaxWidth().padding(bottom = 8.dp),
            ) {
                Column(modifier = Modifier.padding(8.dp)) {
                    TextButton(onClick = { onSetCustomStart(null); showStartPicker = false }) {
                        Text("Auto (smart default)")
                    }
                    graph.pois.values.take(3).forEach { poi ->
                        TextButton(onClick = { onSetCustomStart(poi.nodeId); showStartPicker = false }) {
                            Text(poi.name)
                        }
                    }
                    graph.lifts.values.forEach { lift ->
                        TextButton(onClick = { onSetCustomStart(lift.baseNodeId); showStartPicker = false }) {
                            Text("${lift.name} Base")
                        }
                    }
                }
            }
        }

        OutlinedTextField(
            value = query,
            onValueChange = { query = it },
            placeholder = { Text("Search Bear Valley runs, lifts, POIs…") },
            singleLine = true,
            modifier = Modifier.fillMaxWidth().padding(bottom = 8.dp),
        )

        // Compact routing filter strip
        Row(horizontalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.fillMaxWidth().padding(bottom = 6.dp)) {
            listOf(Difficulty.GREEN, Difficulty.BLUE, Difficulty.BLACK, Difficulty.DOUBLE_BLACK).forEach { d ->
                FilterChip(
                    selected = prefs.maxDifficulty == d,
                    onClick = { onUpdatePrefs { it.copy(maxDifficulty = d) } },
                    label = { Text(if (d == Difficulty.DOUBLE_BLACK) "All" else d.label.take(4), fontSize = 12.sp) },
                )
            }
        }

        Row(horizontalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.fillMaxWidth().padding(bottom = 6.dp)) {
            RoutePriority.entries.forEach { p ->
                FilterChip(
                    selected = prefs.priority == p,
                    onClick = { onUpdatePrefs { it.copy(priority = p) } },
                    label = { Text(p.label, fontSize = 12.sp) },
                )
            }
        }

        Row(horizontalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.fillMaxWidth().padding(bottom = 8.dp)) {
            FilterChip(
                selected = prefs.avoidBowls,
                onClick = { onUpdatePrefs { it.copy(avoidBowls = !it.avoidBowls) } },
                label = { Text("No Bowls", fontSize = 12.sp) },
            )
            FilterChip(
                selected = prefs.avoidGlades,
                onClick = { onUpdatePrefs { it.copy(avoidGlades = !it.avoidGlades) } },
                label = { Text("No Glades", fontSize = 12.sp) },
            )
            FilterChip(
                selected = prefs.allowVillageSide,
                onClick = { onUpdatePrefs { it.copy(allowVillageSide = !it.allowVillageSide) } },
                label = { Text("Village Side", fontSize = 12.sp) },
            )
        }

        TabRow(selectedTabIndex = tab) {
            Tab(selected = tab == 0, onClick = { tab = 0 }, text = { Text("POIs") })
            Tab(selected = tab == 1, onClick = { tab = 1 }, text = { Text("Lifts") })
            Tab(selected = tab == 2, onClick = { tab = 2 }, text = { Text("Runs") })
        }

        val q = query.trim().lowercase()
        LazyColumn(modifier = Modifier.weight(1f).padding(top = 8.dp)) {
            when (tab) {
                0 -> items(graph.pois.values.filter { q.isEmpty() || it.name.lowercase().contains(q) }) { poi ->
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable { onSelectDestination(poi.nodeId, poi.name) }
                            .padding(vertical = 14.dp, horizontal = 4.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(Modifier.weight(1f)) {
                            Text(poi.name, style = MaterialTheme.typography.titleMedium)
                            Text(poi.description, style = MaterialTheme.typography.bodySmall, color = SkiColors.TextSecondary)
                        }
                        Text(poi.category.label, color = SkiColors.Primary, fontSize = 12.sp)
                    }
                    HorizontalDivider(color = SkiColors.Border)
                }
                1 -> items(graph.lifts.values.filter { q.isEmpty() || it.name.lowercase().contains(q) }) { lift ->
                    val open = status.isLiftOpen(lift.statusKey)
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable { onSelectDestination(lift.baseNodeId, "${lift.name} Base") }
                            .padding(vertical = 14.dp, horizontal = 4.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(Modifier.weight(1f)) {
                            Text(lift.name, style = MaterialTheme.typography.titleMedium)
                            Text("${lift.type.label} · ${lift.verticalM.roundToInt()} m vert", style = MaterialTheme.typography.bodySmall, color = SkiColors.TextSecondary)
                        }
                        StatusTag(open = open)
                    }
                    HorizontalDivider(color = SkiColors.Border)
                }
                else -> items(graph.trails.values.filter { q.isEmpty() || it.name.lowercase().contains(q) }) { trail ->
                    val open = status.isTrailOpen(trail.statusKey)
                    val groomed = trail.statusKey in status.groomedTrails
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable { onSelectDestination(trail.topNodeId, "Top of ${trail.name}") }
                            .padding(vertical = 12.dp, horizontal = 4.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.weight(1f)) {
                            DifficultyBadge(trail.difficulty)
                            Spacer(Modifier.width(10.dp))
                            Column {
                                Text(trail.name, style = MaterialTheme.typography.titleMedium)
                                val meta = buildList {
                                    add("${trail.lengthM.roundToInt()} m")
                                    if (groomed) add("Groomed")
                                    if (trail.isVillageSide) add("Village Side · no lift return")
                                    if (trail.isBowl) add("Bowl")
                                    if (trail.isGlade) add("Glade")
                                }.joinToString(" · ")
                                Text(meta, style = MaterialTheme.typography.bodySmall, color = SkiColors.TextSecondary)
                            }
                        }
                        StatusTag(open = open)
                    }
                    HorizontalDivider(color = SkiColors.Border)
                }
            }
        }
    }
}

@Composable
fun StatusTag(open: Boolean) {
    Text(
        text = if (open) "Open" else "Closed",
        fontSize = 12.sp,
        color = if (open) SkiColors.OkFg else SkiColors.DangerFg,
        modifier = Modifier
            .background(if (open) SkiColors.OkBg else SkiColors.DangerBg, RoundedCornerShape(6.dp))
            .padding(horizontal = 8.dp, vertical = 3.dp),
    )
}

@Composable
fun RoutePreviewSheet(
    route: SkiRoute,
    onGo: () -> Unit,
    onSimulate: () -> Unit,
    onCancel: () -> Unit,
) {
    Column(modifier = Modifier.fillMaxWidth().padding(16.dp)) {
        Text(route.destinationLabel, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Medium)
        Text("From ${route.startLabel}", color = SkiColors.TextSecondary, style = MaterialTheme.typography.bodyMedium)
        Spacer(Modifier.height(10.dp))

        Row(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
            val mins = max(1, (route.totalDurationSec / 60.0).roundToInt())
            Text("~$mins min", style = MaterialTheme.typography.titleMedium, color = SkiColors.Primary)
            Text("${route.liftCount} lift${if (route.liftCount == 1) "" else "s"}", style = MaterialTheme.typography.bodyMedium)
            Text("${(route.totalDistanceM / 1000.0).let { String.format("%.2f", it) }} km", style = MaterialTheme.typography.bodyMedium)
            route.maxDifficulty?.let { DifficultyBadge(it) }
        }

        if (route.usesVillageSide) {
            Spacer(Modifier.height(8.dp))
            Surface(color = SkiColors.WarnBg, shape = RoundedCornerShape(8.dp), modifier = Modifier.fillMaxWidth()) {
                Text(
                    "Uses Village Side terrain (no chairlift return — shuttle/walk out)",
                    color = SkiColors.WarnFg,
                    modifier = Modifier.padding(10.dp),
                    style = MaterialTheme.typography.bodySmall,
                )
            }
        }

        if (route.closingWarning.level != ClosingWarningLevel.NONE) {
            Spacer(Modifier.height(8.dp))
            val isMissed = route.closingWarning.level == ClosingWarningLevel.MISSED
            Surface(
                color = if (isMissed) SkiColors.DangerBg else SkiColors.WarnBg,
                shape = RoundedCornerShape(8.dp),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Text(
                    route.closingWarning.message,
                    color = if (isMissed) SkiColors.DangerFg else SkiColors.WarnFg,
                    modifier = Modifier.padding(10.dp),
                    style = MaterialTheme.typography.bodyMedium,
                )
            }
        }

        Spacer(Modifier.height(12.dp))
        LazyColumn(modifier = Modifier.heightIn(max = 200.dp)) {
            items(route.steps.filter { it.action != NavAction.ARRIVE }) { step ->
                Row(
                    modifier = Modifier.fillMaxWidth().padding(vertical = 6.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Column(Modifier.weight(1f)) {
                        Text(step.title, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium)
                        Text(step.subtitle, style = MaterialTheme.typography.bodySmall, color = SkiColors.TextSecondary)
                    }
                    step.difficulty?.let { DifficultyBadge(it) }
                }
            }
        }

        Spacer(Modifier.height(12.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp), modifier = Modifier.fillMaxWidth()) {
            OutlinedButton(onClick = onCancel, modifier = Modifier.height(54.dp)) { Text("Cancel") }
            if (BuildConfig.DEBUG) {
                OutlinedButton(onClick = onSimulate, modifier = Modifier.height(54.dp)) { Text("Simulate") }
            }
            Button(
                onClick = onGo,
                modifier = Modifier.weight(1f).height(54.dp),
            ) {
                Text("Go", fontSize = 18.sp)
            }
        }
    }
}

@Composable
fun ClosuresSheet(
    graph: ResortGraph,
    prefs: RoutePreferences,
    status: MergedStatus,
    workerUrl: String,
    isRefreshing: Boolean,
    statusMessage: String?,
    voiceEnabled: Boolean,
    onToggleLift: (String, Boolean) -> Unit,
    onToggleTrail: (String, Boolean) -> Unit,
    onClearManual: () -> Unit,
    onUpdateCrowd: (CrowdLevel) -> Unit,
    onSaveWorkerUrl: (String) -> Unit,
    onRefresh: () -> Unit,
    onToggleVoice: () -> Unit,
    onClose: () -> Unit,
) {
    var urlDraft by remember(workerUrl) { mutableStateOf(workerUrl) }
    Column(modifier = Modifier.fillMaxWidth().fillMaxHeight(0.86f).padding(16.dp)) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
            Text("Closures & Settings", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Medium)
            TextButton(onClick = onClose) { Text("Done") }
        }

        val freshnessText = when (status.freshness) {
            StatusFreshness.FRESH -> "Live Icecoast status is fresh"
            StatusFreshness.STALE -> "Status stale (>12h or prior day) — remote closures expired"
            StatusFreshness.NONE -> "Offline manual mode (no cached remote status)"
        }
        Surface(
            color = if (status.freshness == StatusFreshness.STALE) SkiColors.WarnBg else SkiColors.SurfaceSubtle,
            shape = RoundedCornerShape(8.dp),
            modifier = Modifier.fillMaxWidth().padding(bottom = 8.dp),
        ) {
            Text(
                freshnessText,
                color = if (status.freshness == StatusFreshness.STALE) SkiColors.WarnFg else SkiColors.TextPrimary,
                modifier = Modifier.padding(10.dp),
                style = MaterialTheme.typography.bodySmall,
            )
        }

        OutlinedTextField(
            value = urlDraft,
            onValueChange = { urlDraft = it; onSaveWorkerUrl(it) },
            label = { Text("Status Worker URL (optional)") },
            placeholder = { Text("https://skinav-api.ko6lvm.org") },
            singleLine = true,
            modifier = Modifier.fillMaxWidth(),
        )
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.padding(vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Button(onClick = onRefresh, enabled = !isRefreshing) {
                Text(if (isRefreshing) "Syncing…" else "Sync Status")
            }
            OutlinedButton(onClick = onClearManual) { Text("Reset Manual") }
            FilterChip(
                selected = voiceEnabled,
                onClick = onToggleVoice,
                label = { Text(if (voiceEnabled) "Voice On" else "Voice Off", fontSize = 12.sp) },
            )
        }
        statusMessage?.let {
            Text(it, style = MaterialTheme.typography.bodySmall, color = SkiColors.TextSecondary, modifier = Modifier.padding(bottom = 6.dp))
        }

        Text("Lift Crowd Level", style = MaterialTheme.typography.labelLarge, modifier = Modifier.padding(top = 4.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.padding(vertical = 6.dp)) {
            CrowdLevel.entries.forEach { c ->
                FilterChip(
                    selected = prefs.crowdLevel == c,
                    onClick = { onUpdateCrowd(c) },
                    label = { Text(c.label, fontSize = 12.sp) },
                )
            }
        }

        LazyColumn(modifier = Modifier.weight(1f)) {
            item {
                Text("Lifts (manual overrides reset next morning)", style = MaterialTheme.typography.labelLarge, modifier = Modifier.padding(vertical = 8.dp))
            }
            items(graph.lifts.values.toList()) { lift ->
                val isOpen = status.isLiftOpen(lift.statusKey)
                Row(
                    modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(Modifier.weight(1f)) {
                        Text(lift.name, style = MaterialTheme.typography.bodyLarge)
                        val reason = status.liftReasons[lift.statusKey]
                        if (reason != null) Text(reason, style = MaterialTheme.typography.bodySmall, color = SkiColors.TextSecondary)
                    }
                    Switch(checked = isOpen, onCheckedChange = { onToggleLift(lift.statusKey, it) })
                }
            }
            item {
                Text("Runs", style = MaterialTheme.typography.labelLarge, modifier = Modifier.padding(vertical = 8.dp))
            }
            items(graph.trails.values.toList()) { trail ->
                val isOpen = status.isTrailOpen(trail.statusKey)
                Row(
                    modifier = Modifier.fillMaxWidth().padding(vertical = 2.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.weight(1f)) {
                        DifficultyBadge(trail.difficulty)
                        Spacer(Modifier.width(8.dp))
                        Text(trail.name, style = MaterialTheme.typography.bodyMedium)
                    }
                    Switch(checked = isOpen, onCheckedChange = { onToggleTrail(trail.statusKey, it) })
                }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun FlagIssueSheet(
    flags: List<MapIssueFlag>,
    onSaveFlag: (IssueTag, String) -> Unit,
    onExport: () -> Unit,
    onClose: () -> Unit,
) {
    var selectedTag by remember { mutableStateOf(IssueTag.FLAT) }
    var note by remember { mutableStateOf("") }
    Column(modifier = Modifier.fillMaxWidth().padding(16.dp)) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
            Text("Flag Map Issue", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Medium)
            TextButton(onClick = onClose) { Text("Close") }
        }
        Text("Saves your current GPS + nearest trail locally for GeoJSON export.", style = MaterialTheme.typography.bodySmall, color = SkiColors.TextSecondary)
        Spacer(Modifier.height(10.dp))

        FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            IssueTag.entries.forEach { tag ->
                FilterChip(
                    selected = selectedTag == tag,
                    onClick = { selectedTag = tag },
                    label = { Text(tag.label) },
                )
            }
        }
        OutlinedTextField(
            value = note,
            onValueChange = { note = it },
            label = { Text("Optional note") },
            modifier = Modifier.fillMaxWidth().padding(vertical = 8.dp),
        )
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
            Button(
                onClick = { onSaveFlag(selectedTag, note); note = "" },
                modifier = Modifier.weight(1f).height(52.dp),
            ) {
                Text("Save Pin")
            }
            OutlinedButton(onClick = onExport, modifier = Modifier.height(52.dp)) {
                Text("Export (${flags.size})")
            }
        }
    }
}

@Composable
fun RunsHistorySheet(
    runs: List<NavigatedRunRecord>,
    onClose: () -> Unit,
) {
    val fmt = remember {
        DateTimeFormatter.ofPattern("MMM d · HH:mm").withZone(ZoneId.of("America/Los_Angeles"))
    }
    Column(modifier = Modifier.fillMaxWidth().fillMaxHeight(0.65f).padding(16.dp)) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
            Text("Navigated Runs", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Medium)
            TextButton(onClick = onClose) { Text("Close") }
        }
        Text(
            "Lightweight point-to-point log only (run alongside Slopes for full telemetry).",
            style = MaterialTheme.typography.bodySmall,
            color = SkiColors.TextSecondary,
            modifier = Modifier.padding(bottom = 8.dp),
        )
        if (runs.isEmpty()) {
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                Text("No navigated runs yet", color = SkiColors.TextSecondary)
            }
        } else {
            LazyColumn {
                items(runs) { r ->
                    Surface(
                        shape = RoundedCornerShape(10.dp),
                        border = BorderStroke(1.dp, SkiColors.Border),
                        modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp),
                    ) {
                        Column(Modifier.padding(12.dp)) {
                            Text("Navigated Run: ${r.startLabel} → ${r.destinationLabel}", fontWeight = FontWeight.Medium)
                            if (r.viaSummary.isNotBlank()) {
                                Text("Via ${r.viaSummary}", style = MaterialTheme.typography.bodySmall, color = SkiColors.TextSecondary)
                            }
                            Text(fmt.format(Instant.ofEpochMilli(r.endedAtMs)), style = MaterialTheme.typography.labelSmall, color = SkiColors.TextSecondary)
                        }
                    }
                }
            }
        }
    }
}
