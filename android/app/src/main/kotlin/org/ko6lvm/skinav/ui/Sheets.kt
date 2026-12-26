package org.ko6lvm.skinav.ui

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import org.ko6lvm.skinav.BuildConfig
import org.ko6lvm.skinav.core.feedback.IssueTag
import org.ko6lvm.skinav.core.feedback.MapIssueFlag
import org.ko6lvm.skinav.core.model.Difficulty
import org.ko6lvm.skinav.core.model.ResortGraph
import org.ko6lvm.skinav.core.nav.NavigatedRunRecord
import org.ko6lvm.skinav.core.routing.*
import org.ko6lvm.skinav.core.status.MergedStatus
import org.ko6lvm.skinav.core.status.StatusFreshness
import org.ko6lvm.skinav.ui.components.*
import org.ko6lvm.skinav.ui.theme.LocalAgyPalette
import org.ko6lvm.skinav.ui.theme.SkiDifficultyPalette
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import kotlin.math.max
import kotlin.math.roundToInt

@Composable
fun DifficultyBadge(difficulty: Difficulty?) {
    val symbol = when (difficulty) {
        Difficulty.GREEN -> "●"
        Difficulty.BLUE -> "■"
        Difficulty.BLACK -> "◆"
        Difficulty.DOUBLE_BLACK -> "◆◆"
        null -> "•"
    }
    Text(
        text = symbol,
        color = SkiDifficultyPalette.OnBadge,
        style = MaterialTheme.typography.labelSmall,
        fontWeight = FontWeight.Medium,
        modifier = Modifier
            .background(SkiDifficultyPalette.colorFor(difficulty), RoundedCornerShape(6.dp))
            .padding(horizontal = 7.dp, vertical = 3.dp),
    )
}

@Composable
fun StatusTag(open: Boolean) {
    val agy = LocalAgyPalette.current
    val bg = if (open) agy.tintGreen else agy.tintRed
    val fg = if (open) agy.green else agy.red
    Text(
        text = if (open) "Open" else "Closed",
        style = MaterialTheme.typography.labelMedium,
        fontWeight = FontWeight.Medium,
        color = fg,
        modifier = Modifier
            .background(bg, RoundedCornerShape(999.dp))
            .border(1.dp, agy.borderSubtle, RoundedCornerShape(999.dp))
            .padding(horizontal = 9.dp, vertical = 3.dp),
    )
}

@Composable
private fun AgyTextField(
    value: String,
    onValueChange: (String) -> Unit,
    placeholder: String,
    modifier: Modifier = Modifier,
    label: String? = null,
) {
    val agy = LocalAgyPalette.current
    TextField(
        value = value,
        onValueChange = onValueChange,
        label = label?.let { { Text(it, style = MaterialTheme.typography.bodySmall) } },
        placeholder = { Text(placeholder, color = agy.textMuted, style = MaterialTheme.typography.bodyMedium) },
        singleLine = true,
        shape = RoundedCornerShape(11.dp),
        colors = TextFieldDefaults.colors(
            focusedContainerColor = agy.bgInput,
            unfocusedContainerColor = agy.bgInput,
            focusedIndicatorColor = Color.Transparent,
            unfocusedIndicatorColor = Color.Transparent,
            focusedTextColor = agy.textPrimary,
            unfocusedTextColor = agy.textPrimary,
            cursorColor = agy.accent,
        ),
        modifier = modifier
            .fillMaxWidth()
            .border(1.dp, agy.border, RoundedCornerShape(11.dp)),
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
    val agy = LocalAgyPalette.current
    var tab by remember { mutableIntStateOf(0) }
    var query by remember { mutableStateOf("") }
    var showStartPicker by remember { mutableStateOf(false) }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .fillMaxHeight(0.88f)
            .navigationBarsPadding()
            .padding(horizontal = 16.dp, vertical = 4.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Text("Pick destination", style = MaterialTheme.typography.headlineSmall, color = agy.textPrimary)
            AgyButton(label = "Close", onClick = onClose, minHeight = 40.dp)
        }

        val startText = customStartNodeId?.let { graph.nodeLabel(it) } ?: "Auto (lift top / GPS / Lodge)"
        AgyToggleTile(
            label = "From: $startText",
            active = showStartPicker,
            onClick = { showStartPicker = !showStartPicker },
            modifier = Modifier.fillMaxWidth(),
            minHeight = 46.dp,
        )

        AnimatedVisibility(
            visible = showStartPicker,
            enter = expandVertically(animationSpec = tween(170)) + fadeIn(animationSpec = tween(140)),
            exit = shrinkVertically(animationSpec = tween(145)) + fadeOut(animationSpec = tween(120)),
        ) {
            val startChoices = remember(graph) {
                buildList {
                    add(null to "Auto (smart default)")
                    graph.pois.values.take(3).forEach { add(it.nodeId to it.name) }
                    graph.lifts.values.take(5).forEach { add(it.baseNodeId to "${it.name} Base") }
                }
            }
            Surface(
                shape = RoundedCornerShape(11.dp),
                color = agy.bgSurface,
                border = BorderStroke(1.dp, agy.border),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column {
                    startChoices.forEachIndexed { idx, (nid, label) ->
                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .background(if (customStartNodeId == nid) agy.tintPurple else agy.bgSurface)
                                .clickable {
                                    onSetCustomStart(nid)
                                    showStartPicker = false
                                }
                                .padding(horizontal = 14.dp, vertical = 12.dp),
                        ) {
                            Text(label, style = MaterialTheme.typography.bodyLarge, color = agy.textPrimary)
                        }
                        if (idx < startChoices.lastIndex) {
                            HorizontalDivider(thickness = 1.dp, color = agy.borderSubtle)
                        }
                    }
                }
            }
        }

        AgyTextField(
            value = query,
            onValueChange = { query = it },
            placeholder = "Search Bear Valley runs, lifts, POIs…",
        )

        Row(horizontalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.fillMaxWidth()) {
            listOf(Difficulty.GREEN, Difficulty.BLUE, Difficulty.BLACK, Difficulty.DOUBLE_BLACK).forEach { d ->
                AgyToggleTile(
                    label = if (d == Difficulty.DOUBLE_BLACK) "All" else d.label.take(4),
                    active = prefs.maxDifficulty == d,
                    onClick = { onUpdatePrefs { it.copy(maxDifficulty = d) } },
                    modifier = Modifier.weight(1f),
                    minHeight = 44.dp,
                )
            }
        }

        val prioIdx = RoutePriority.entries.indexOf(prefs.priority).coerceAtLeast(0)
        AgySegmentedControl(
            options = RoutePriority.entries.map { it.label },
            selectedIndex = prioIdx,
            onSelect = { idx -> onUpdatePrefs { it.copy(priority = RoutePriority.entries[idx]) } },
        )

        Row(horizontalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.fillMaxWidth()) {
            AgyToggleTile(
                label = "No bowls",
                active = prefs.avoidBowls,
                onClick = { onUpdatePrefs { it.copy(avoidBowls = !it.avoidBowls) } },
                modifier = Modifier.weight(1f),
                minHeight = 44.dp,
            )
            AgyToggleTile(
                label = "No glades",
                active = prefs.avoidGlades,
                onClick = { onUpdatePrefs { it.copy(avoidGlades = !it.avoidGlades) } },
                modifier = Modifier.weight(1f),
                minHeight = 44.dp,
            )
            AgyToggleTile(
                label = "Village",
                active = prefs.allowVillageSide,
                onClick = { onUpdatePrefs { it.copy(allowVillageSide = !it.allowVillageSide) } },
                modifier = Modifier.weight(1f),
                minHeight = 44.dp,
                activeBg = agy.tintAmber,
                activeBorder = agy.amber,
            )
        }

        AgySegmentedControl(
            options = listOf("POIs", "Parks", "Lifts", "Runs"),
            selectedIndex = tab,
            onSelect = { tab = it },
        )

        val q = query.trim().lowercase()
        val parkTintBg = if (agy.isDark) Color(0xFF2D1E14) else Color(0xFFFFF1E6)
        val parkAccent = Color(0xFFEA580C)
        Surface(
            modifier = Modifier.fillMaxWidth().weight(1f),
            shape = RoundedCornerShape(11.dp),
            color = agy.bgSurface,
            border = BorderStroke(1.dp, agy.border),
        ) {
            LazyColumn(contentPadding = PaddingValues(bottom = 12.dp)) {
                when (tab) {
                    0 -> {
                        val itemsList = graph.pois.values.filter { q.isEmpty() || it.name.lowercase().contains(q) }
                        itemsIndexed(itemsList) { idx, poi ->
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clickable { onSelectDestination(poi.nodeId, poi.name) }
                                    .padding(horizontal = 14.dp, vertical = 13.dp),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Column(Modifier.weight(1f)) {
                                    Text(poi.name, style = MaterialTheme.typography.titleMedium, color = agy.textPrimary)
                                    Text(poi.description, style = MaterialTheme.typography.bodySmall, color = agy.textSecondary)
                                }
                                Text(poi.category.label, style = MaterialTheme.typography.labelMedium, color = agy.accent)
                            }
                            if (idx < itemsList.lastIndex) {
                                HorizontalDivider(thickness = 1.dp, color = agy.borderSubtle)
                            }
                        }
                    }
                    1 -> {
                        val itemsList = graph.terrainParks.values.filter { q.isEmpty() || it.name.lowercase().contains(q) }
                        itemsIndexed(itemsList) { idx, park ->
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clickable { onSelectDestination(park.accessNodeId, park.name) }
                                    .padding(horizontal = 14.dp, vertical = 12.dp),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.weight(1f)) {
                                    DifficultyBadge(park.difficulty)
                                    Spacer(Modifier.width(10.dp))
                                    Column {
                                        Text(park.name, style = MaterialTheme.typography.titleMedium, color = agy.textPrimary)
                                        Text(park.description, style = MaterialTheme.typography.bodySmall, color = agy.textSecondary)
                                    }
                                }
                                Text(
                                    text = "Park",
                                    style = MaterialTheme.typography.labelMedium,
                                    fontWeight = FontWeight.Medium,
                                    color = parkAccent,
                                    modifier = Modifier
                                        .background(parkTintBg, RoundedCornerShape(999.dp))
                                        .border(1.dp, agy.borderSubtle, RoundedCornerShape(999.dp))
                                        .padding(horizontal = 9.dp, vertical = 3.dp),
                                )
                            }
                            if (idx < itemsList.lastIndex) {
                                HorizontalDivider(thickness = 1.dp, color = agy.borderSubtle)
                            }
                        }
                    }
                    2 -> {
                        val itemsList = graph.lifts.values.filter { q.isEmpty() || it.name.lowercase().contains(q) }
                        itemsIndexed(itemsList) { idx, lift ->
                            val open = status.isLiftOpen(lift.statusKey)
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clickable { onSelectDestination(lift.baseNodeId, "${lift.name} Base") }
                                    .padding(horizontal = 14.dp, vertical = 13.dp),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Column(Modifier.weight(1f)) {
                                    Text(lift.name, style = MaterialTheme.typography.titleMedium, color = agy.textPrimary)
                                    Text(
                                        "${lift.type.label} · ${(lift.verticalM * 3.28084).roundToInt()} ft vert",
                                        style = MaterialTheme.typography.bodySmall,
                                        color = agy.textSecondary,
                                    )
                                }
                                StatusTag(open = open)
                            }
                            if (idx < itemsList.lastIndex) {
                                HorizontalDivider(thickness = 1.dp, color = agy.borderSubtle)
                            }
                        }
                    }
                    else -> {
                        val itemsList = graph.trails.values.filter { q.isEmpty() || it.name.lowercase().contains(q) }
                        itemsIndexed(itemsList) { idx, trail ->
                            val open = status.isTrailOpen(trail.statusKey)
                            val groomed = trail.statusKey in status.groomedTrails
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clickable { onSelectDestination(trail.topNodeId, "Top of ${trail.name}") }
                                    .padding(horizontal = 14.dp, vertical = 11.dp),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.weight(1f)) {
                                    DifficultyBadge(trail.difficulty)
                                    Spacer(Modifier.width(10.dp))
                                    Column {
                                        Text(trail.name, style = MaterialTheme.typography.titleMedium, color = agy.textPrimary)
                                        val meta = buildList {
                                            add("${trail.lengthM.roundToInt()} m")
                                            if (groomed) add("Groomed")
                                            if (trail.isVillageSide) add("Village Side")
                                            if (trail.isBowl) add("Bowl")
                                            if (trail.isGlade) add("Glade")
                                        }.joinToString(" · ")
                                        Text(meta, style = MaterialTheme.typography.bodySmall, color = agy.textSecondary)
                                    }
                                }
                                StatusTag(open = open)
                            }
                            if (idx < itemsList.lastIndex) {
                                HorizontalDivider(thickness = 1.dp, color = agy.borderSubtle)
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
fun RoutePreviewSheet(
    route: SkiRoute,
    onGo: () -> Unit,
    onSimulate: () -> Unit,
    onCancel: () -> Unit,
) {
    val agy = LocalAgyPalette.current
    Column(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 10.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Column {
            Text(route.destinationLabel, style = MaterialTheme.typography.headlineSmall, color = agy.textPrimary)
            Text("From ${route.startLabel}", style = MaterialTheme.typography.bodyMedium, color = agy.textSecondary)
        }

        Row(horizontalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            val mins = max(1, (route.totalDurationSec / 60.0).roundToInt())
            MetricChip(label = "~$mins min", modifier = Modifier.weight(1f), highlight = true)
            MetricChip(label = "${route.liftCount} lift${if (route.liftCount == 1) "" else "s"}", modifier = Modifier.weight(1f))
            MetricChip(label = "${String.format("%.2f", route.totalDistanceM / 1000.0)} km", modifier = Modifier.weight(1f))
            route.maxDifficulty?.let { DifficultyBadge(it) }
        }

        if (route.usesVillageSide) {
            AgyStatusBanner(
                text = "Uses Village Side terrain (no chairlift return — shuttle/walk out)",
                dotColor = agy.amber,
                backgroundColor = agy.tintAmber,
            )
        }

        if (route.closingWarning.level != ClosingWarningLevel.NONE) {
            val isMissed = route.closingWarning.level == ClosingWarningLevel.MISSED
            AgyStatusBanner(
                text = route.closingWarning.message,
                dotColor = if (isMissed) agy.red else agy.amber,
                backgroundColor = if (isMissed) agy.tintRed else agy.tintAmber,
            )
        }

        val visibleSteps = remember(route) { route.steps.filter { it.action != NavAction.ARRIVE } }
        Surface(
            modifier = Modifier.fillMaxWidth().heightIn(max = 180.dp),
            shape = RoundedCornerShape(11.dp),
            color = agy.bgSurface,
            border = BorderStroke(1.dp, agy.border),
        ) {
            LazyColumn {
                itemsIndexed(visibleSteps) { idx, step ->
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 10.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(Modifier.weight(1f)) {
                            Text(step.title, style = MaterialTheme.typography.titleMedium, color = agy.textPrimary)
                            Text(step.subtitle, style = MaterialTheme.typography.bodySmall, color = agy.textSecondary)
                        }
                        if (step.action == NavAction.BOARD_LIFT) {
                            Text(
                                text = "Lift",
                                style = MaterialTheme.typography.labelMedium,
                                fontWeight = FontWeight.Medium,
                                color = agy.red,
                                modifier = Modifier
                                    .background(agy.tintRed, RoundedCornerShape(999.dp))
                                    .border(1.dp, agy.borderSubtle, RoundedCornerShape(999.dp))
                                    .padding(horizontal = 9.dp, vertical = 3.dp),
                            )
                        } else {
                            step.difficulty?.let { DifficultyBadge(it) }
                        }
                    }
                    if (idx < visibleSteps.lastIndex) {
                        HorizontalDivider(thickness = 1.dp, color = agy.borderSubtle)
                    }
                }
            }
        }

        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth().padding(bottom = 8.dp)) {
            AgyButton(label = "Cancel", onClick = onCancel, minHeight = 48.dp)
            if (BuildConfig.DEBUG) {
                AgyButton(
                    label = "Simulate",
                    onClick = onSimulate,
                    minHeight = 48.dp,
                    containerColor = agy.tintPurple,
                    contentColor = agy.accent,
                    borderColor = agy.accent,
                )
            }
            AgyButton(label = "Go", onClick = onGo, primary = true, modifier = Modifier.weight(1f), minHeight = 48.dp)
        }
    }
}

@Composable
private fun MetricChip(label: String, modifier: Modifier = Modifier, highlight: Boolean = false) {
    val agy = LocalAgyPalette.current
    Surface(
        modifier = modifier,
        shape = RoundedCornerShape(8.dp),
        color = if (highlight) agy.tintPurple else agy.bgSidebar,
        border = BorderStroke(1.dp, if (highlight) agy.accent else agy.border),
    ) {
        Box(modifier = Modifier.padding(horizontal = 8.dp, vertical = 7.dp), contentAlignment = Alignment.Center) {
            Text(
                label,
                style = MaterialTheme.typography.labelMedium.copy(fontFamily = FontFamily.Monospace),
                color = if (highlight) agy.accent else agy.textPrimary,
                maxLines = 1,
            )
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
    val agy = LocalAgyPalette.current
    var urlDraft by remember(workerUrl) { mutableStateOf(workerUrl) }
    val liftsList = remember(graph) { graph.lifts.values.toList() }
    val trailsList = remember(graph) { graph.trails.values.toList() }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .fillMaxHeight(0.88f)
            .navigationBarsPadding()
            .padding(horizontal = 16.dp, vertical = 4.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Row(
            Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text("Closures & settings", style = MaterialTheme.typography.headlineSmall, color = agy.textPrimary)
            AgyButton(label = "Done", onClick = onClose, primary = true, minHeight = 40.dp)
        }

        val (freshText, freshDot, freshBg) = when (status.freshness) {
            StatusFreshness.FRESH -> Triple("Live Icecoast status is fresh", agy.green, agy.tintGreen)
            StatusFreshness.STALE -> Triple("Status stale (>12h or prior day) — remote closures expired", agy.amber, agy.tintAmber)
            StatusFreshness.NONE -> Triple("Offline manual mode (no cached remote status)", agy.textMuted, agy.bgSidebar)
        }
        AgyStatusBanner(text = freshText, dotColor = freshDot, backgroundColor = freshBg)

        AgyTextField(
            value = urlDraft,
            onValueChange = { urlDraft = it; onSaveWorkerUrl(it) },
            label = "Status Worker URL",
            placeholder = "https://skinav-api.ko6lvm.org",
        )

        Row(horizontalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.fillMaxWidth()) {
            AgyButton(
                label = if (isRefreshing) "Syncing…" else "Sync status",
                onClick = onRefresh,
                primary = true,
                enabled = !isRefreshing,
                modifier = Modifier.weight(1.2f),
                minHeight = 44.dp,
            )
            AgyButton(
                label = "Reset",
                onClick = onClearManual,
                modifier = Modifier.weight(0.75f),
                minHeight = 44.dp,
            )
            AgyToggleTile(
                label = if (voiceEnabled) "Voice on" else "Voice off",
                active = voiceEnabled,
                onClick = onToggleVoice,
                modifier = Modifier.weight(0.95f),
                minHeight = 44.dp,
            )
        }
        statusMessage?.let {
            Text(it, style = MaterialTheme.typography.bodySmall, color = agy.textSecondary)
        }

        val crowdIdx = CrowdLevel.entries.indexOf(prefs.crowdLevel).coerceAtLeast(0)
        AgySegmentedControl(
            options = CrowdLevel.entries.map { it.label },
            selectedIndex = crowdIdx,
            onSelect = { idx -> onUpdateCrowd(CrowdLevel.entries[idx]) },
        )

        LazyColumn(modifier = Modifier.weight(1f), contentPadding = PaddingValues(bottom = 16.dp)) {
            item {
                Text(
                    "Lifts (manual toggles reset next morning)",
                    style = MaterialTheme.typography.labelMedium,
                    color = agy.textSecondary,
                    modifier = Modifier.padding(top = 6.dp, bottom = 6.dp),
                )
            }
            itemsIndexed(liftsList) { idx, lift ->
                val isOpen = status.isLiftOpen(lift.statusKey)
                val shape = when {
                    liftsList.size == 1 -> RoundedCornerShape(11.dp)
                    idx == 0 -> RoundedCornerShape(topStart = 11.dp, topEnd = 11.dp)
                    idx == liftsList.lastIndex -> RoundedCornerShape(bottomStart = 11.dp, bottomEnd = 11.dp)
                    else -> RoundedCornerShape(0.dp)
                }
                Surface(
                    shape = shape,
                    color = agy.bgSurface,
                    border = BorderStroke(1.dp, agy.borderSubtle),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 14.dp, vertical = 8.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(Modifier.weight(1f)) {
                            Text(lift.name, style = MaterialTheme.typography.titleMedium, color = agy.textPrimary)
                            val reason = status.liftReasons[lift.statusKey]
                            if (reason != null) {
                                Text(reason, style = MaterialTheme.typography.bodySmall, color = agy.textSecondary)
                            }
                        }
                        Switch(checked = isOpen, onCheckedChange = { onToggleLift(lift.statusKey, it) })
                    }
                }
            }
            item {
                Text(
                    "Runs",
                    style = MaterialTheme.typography.labelMedium,
                    color = agy.textSecondary,
                    modifier = Modifier.padding(top = 14.dp, bottom = 6.dp),
                )
            }
            itemsIndexed(trailsList) { idx, trail ->
                val isOpen = status.isTrailOpen(trail.statusKey)
                val shape = when {
                    trailsList.size == 1 -> RoundedCornerShape(11.dp)
                    idx == 0 -> RoundedCornerShape(topStart = 11.dp, topEnd = 11.dp)
                    idx == trailsList.lastIndex -> RoundedCornerShape(bottomStart = 11.dp, bottomEnd = 11.dp)
                    else -> RoundedCornerShape(0.dp)
                }
                Surface(
                    shape = shape,
                    color = agy.bgSurface,
                    border = BorderStroke(1.dp, agy.borderSubtle),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 14.dp, vertical = 6.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.weight(1f)) {
                            DifficultyBadge(trail.difficulty)
                            Spacer(Modifier.width(10.dp))
                            Text(trail.name, style = MaterialTheme.typography.bodyLarge, color = agy.textPrimary)
                        }
                        Switch(checked = isOpen, onCheckedChange = { onToggleTrail(trail.statusKey, it) })
                    }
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
    val agy = LocalAgyPalette.current
    var selectedTag by remember { mutableStateOf(IssueTag.FLAT) }
    var note by remember { mutableStateOf("") }
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .navigationBarsPadding()
            .padding(horizontal = 16.dp, vertical = 6.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Row(
            Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text("Flag map issue", style = MaterialTheme.typography.headlineSmall, color = agy.textPrimary)
            AgyButton(label = "Close", onClick = onClose, minHeight = 40.dp)
        }
        Text(
            "Saves your current GPS + nearest trail locally for GeoJSON export.",
            style = MaterialTheme.typography.bodySmall,
            color = agy.textSecondary,
        )

        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            IssueTag.entries.forEach { tag ->
                AgyToggleTile(
                    label = tag.label,
                    active = selectedTag == tag,
                    onClick = { selectedTag = tag },
                    minHeight = 44.dp,
                )
            }
        }

        AgyTextField(
            value = note,
            onValueChange = { note = it },
            label = "Optional note",
            placeholder = "Describe the flat spot, signage, or closure…",
        )

        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth().padding(bottom = 12.dp)) {
            AgyButton(
                label = "Save pin",
                onClick = {
                    onSaveFlag(selectedTag, note)
                    note = ""
                },
                primary = true,
                modifier = Modifier.weight(1f),
                minHeight = 48.dp,
            )
            AgyButton(
                label = "Export (${flags.size})",
                onClick = onExport,
                minHeight = 48.dp,
            )
        }
    }
}

@Composable
fun RunsHistorySheet(
    runs: List<NavigatedRunRecord>,
    onClose: () -> Unit,
) {
    val agy = LocalAgyPalette.current
    val fmt = remember {
        DateTimeFormatter.ofPattern("MMM d · HH:mm").withZone(ZoneId.of("America/Los_Angeles"))
    }
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .fillMaxHeight(0.68f)
            .navigationBarsPadding()
            .padding(horizontal = 16.dp, vertical = 6.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Row(
            Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text("Navigated runs", style = MaterialTheme.typography.headlineSmall, color = agy.textPrimary)
            AgyButton(label = "Close", onClick = onClose, minHeight = 40.dp)
        }
        Text(
            "Lightweight point-to-point log only (run alongside Slopes for full telemetry).",
            style = MaterialTheme.typography.bodySmall,
            color = agy.textSecondary,
        )
        Surface(
            modifier = Modifier.fillMaxWidth().weight(1f),
            shape = RoundedCornerShape(11.dp),
            color = agy.bgSurface,
            border = BorderStroke(1.dp, agy.border),
        ) {
            if (runs.isEmpty()) {
                Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    Text("No navigated runs yet", style = MaterialTheme.typography.bodyMedium, color = agy.textSecondary)
                }
            } else {
                LazyColumn {
                    itemsIndexed(runs) { idx, r ->
                        Column(Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                            Text(
                                "Navigated Run: ${r.startLabel} → ${r.destinationLabel}",
                                style = MaterialTheme.typography.titleMedium,
                                color = agy.textPrimary,
                            )
                            if (r.viaSummary.isNotBlank()) {
                                Text("Via ${r.viaSummary}", style = MaterialTheme.typography.bodySmall, color = agy.textSecondary)
                            }
                            Text(
                                fmt.format(Instant.ofEpochMilli(r.endedAtMs)),
                                style = MaterialTheme.typography.labelSmall,
                                color = agy.textMuted,
                            )
                        }
                        if (idx < runs.lastIndex) {
                            HorizontalDivider(thickness = 1.dp, color = agy.borderSubtle)
                        }
                    }
                }
            }
        }
    }
}
