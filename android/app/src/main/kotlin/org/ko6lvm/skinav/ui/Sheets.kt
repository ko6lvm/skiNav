package org.ko6lvm.skinav.ui

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.spring
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.background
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
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.IntSize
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
        fontWeight = FontWeight.Bold,
        modifier = Modifier
            .background(SkiDifficultyPalette.colorFor(difficulty), RoundedCornerShape(8.dp))
            .padding(horizontal = 8.dp, vertical = 4.dp),
    )
}

@Composable
fun StatusTag(open: Boolean) {
    val bg = if (open) MaterialTheme.colorScheme.secondaryContainer else MaterialTheme.colorScheme.errorContainer
    val fg = if (open) MaterialTheme.colorScheme.onSecondaryContainer else MaterialTheme.colorScheme.onErrorContainer
    Text(
        text = if (open) "Open" else "Closed",
        style = MaterialTheme.typography.labelMedium,
        fontWeight = FontWeight.SemiBold,
        color = fg,
        modifier = Modifier
            .background(bg, RoundedCornerShape(12.dp))
            .padding(horizontal = 10.dp, vertical = 4.dp),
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
            Text(
                text = "Pick Destination",
                style = MaterialTheme.typography.headlineSmall,
                color = MaterialTheme.colorScheme.onSurface,
            )
            ExpressiveMorphingTile(
                label = "Close",
                active = false,
                onClick = onClose,
                minHeight = 48.dp,
                inactiveContainerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
            )
        }

        // Start point pill + spring-animated grouped selector
        val startText = customStartNodeId?.let { graph.nodeLabel(it) } ?: "Auto (lift top / GPS / Lodge)"
        ExpressiveMorphingTile(
            label = "From: $startText",
            active = showStartPicker,
            onClick = { showStartPicker = !showStartPicker },
            modifier = Modifier.fillMaxWidth(),
            minHeight = 48.dp,
            inactiveContainerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
        )

        AnimatedVisibility(
            visible = showStartPicker,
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
            val startChoices = remember(graph) {
                buildList {
                    add(null to "Auto (smart default)")
                    graph.pois.values.take(3).forEach { add(it.nodeId to it.name) }
                    graph.lifts.values.take(5).forEach { add(it.baseNodeId to "${it.name} Base") }
                }
            }
            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                startChoices.forEachIndexed { idx, (nid, label) ->
                    Surface(
                        shape = groupedItemShape(idx, startChoices.size),
                        color = if (customStartNodeId == nid) {
                            MaterialTheme.colorScheme.primaryContainer
                        } else {
                            MaterialTheme.colorScheme.surfaceContainerHigh
                        },
                        modifier = Modifier
                            .fillMaxWidth()
                            .defaultMinSize(minHeight = 48.dp)
                            .clip(groupedItemShape(idx, startChoices.size))
                            .clickable {
                                onSetCustomStart(nid)
                                showStartPicker = false
                            },
                    ) {
                        Box(Modifier.padding(horizontal = 16.dp, vertical = 12.dp), contentAlignment = Alignment.CenterStart) {
                            Text(label, style = MaterialTheme.typography.bodyLarge)
                        }
                    }
                }
            }
        }

        // Tonal borderless search bar
        TextField(
            value = query,
            onValueChange = { query = it },
            placeholder = { Text("Search Bear Valley runs, lifts, POIs…") },
            singleLine = true,
            shape = RoundedCornerShape(24.dp),
            colors = TextFieldDefaults.colors(
                focusedContainerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
                unfocusedContainerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
                focusedIndicatorColor = MaterialTheme.colorScheme.surfaceContainerHigh,
                unfocusedIndicatorColor = MaterialTheme.colorScheme.surfaceContainerHigh,
            ),
            modifier = Modifier.fillMaxWidth(),
        )

        // Expressive morphing filter pills
        Row(horizontalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.fillMaxWidth()) {
            listOf(Difficulty.GREEN, Difficulty.BLUE, Difficulty.BLACK, Difficulty.DOUBLE_BLACK).forEach { d ->
                ExpressiveMorphingTile(
                    label = if (d == Difficulty.DOUBLE_BLACK) "All" else d.label.take(4),
                    active = prefs.maxDifficulty == d,
                    onClick = { onUpdatePrefs { it.copy(maxDifficulty = d) } },
                    modifier = Modifier.weight(1f),
                    minHeight = 48.dp,
                    inactiveContainerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
                )
            }
        }

        Row(horizontalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.fillMaxWidth()) {
            RoutePriority.entries.forEach { p ->
                ExpressiveMorphingTile(
                    label = p.label,
                    active = prefs.priority == p,
                    onClick = { onUpdatePrefs { it.copy(priority = p) } },
                    modifier = Modifier.weight(1f),
                    minHeight = 48.dp,
                    activeContainerColor = MaterialTheme.colorScheme.secondaryContainer,
                    activeContentColor = MaterialTheme.colorScheme.onSecondaryContainer,
                    inactiveContainerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
                )
            }
        }

        Row(horizontalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.fillMaxWidth()) {
            ExpressiveMorphingTile(
                label = "No Bowls",
                active = prefs.avoidBowls,
                onClick = { onUpdatePrefs { it.copy(avoidBowls = !it.avoidBowls) } },
                modifier = Modifier.weight(1f),
                minHeight = 48.dp,
                inactiveContainerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
            )
            ExpressiveMorphingTile(
                label = "No Glades",
                active = prefs.avoidGlades,
                onClick = { onUpdatePrefs { it.copy(avoidGlades = !it.avoidGlades) } },
                modifier = Modifier.weight(1f),
                minHeight = 48.dp,
                inactiveContainerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
            )
            ExpressiveMorphingTile(
                label = "Village",
                active = prefs.allowVillageSide,
                onClick = { onUpdatePrefs { it.copy(allowVillageSide = !it.allowVillageSide) } },
                modifier = Modifier.weight(1f),
                minHeight = 48.dp,
                activeContainerColor = MaterialTheme.colorScheme.tertiaryContainer,
                activeContentColor = MaterialTheme.colorScheme.onTertiaryContainer,
                inactiveContainerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
            )
        }

        ExpressiveSegmentedRow(
            options = listOf("POIs", "Lifts", "Runs"),
            selectedIndex = tab,
            onSelect = { tab = it },
        )

        val q = query.trim().lowercase()
        LazyColumn(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(2.dp),
            contentPadding = PaddingValues(bottom = 16.dp),
        ) {
            when (tab) {
                0 -> {
                    val itemsList = graph.pois.values.filter { q.isEmpty() || it.name.lowercase().contains(q) }
                    itemsIndexed(itemsList) { idx, poi ->
                        val shape = groupedItemShape(idx, itemsList.size)
                        Surface(
                            shape = shape,
                            color = MaterialTheme.colorScheme.surfaceContainerLowest,
                            modifier = Modifier
                                .fillMaxWidth()
                                .defaultMinSize(minHeight = 60.dp)
                                .clip(shape)
                                .clickable { onSelectDestination(poi.nodeId, poi.name) },
                        ) {
                            Row(
                                modifier = Modifier.padding(horizontal = 16.dp, vertical = 14.dp),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Column(Modifier.weight(1f)) {
                                    Text(poi.name, style = MaterialTheme.typography.titleMedium)
                                    Text(
                                        poi.description,
                                        style = MaterialTheme.typography.bodySmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                }
                                Text(
                                    poi.category.label,
                                    style = MaterialTheme.typography.labelMedium,
                                    color = MaterialTheme.colorScheme.primary,
                                )
                            }
                        }
                    }
                }
                1 -> {
                    val itemsList = graph.lifts.values.filter { q.isEmpty() || it.name.lowercase().contains(q) }
                    itemsIndexed(itemsList) { idx, lift ->
                        val open = status.isLiftOpen(lift.statusKey)
                        val shape = groupedItemShape(idx, itemsList.size)
                        Surface(
                            shape = shape,
                            color = MaterialTheme.colorScheme.surfaceContainerLowest,
                            modifier = Modifier
                                .fillMaxWidth()
                                .defaultMinSize(minHeight = 60.dp)
                                .clip(shape)
                                .clickable { onSelectDestination(lift.baseNodeId, "${lift.name} Base") },
                        ) {
                            Row(
                                modifier = Modifier.padding(horizontal = 16.dp, vertical = 14.dp),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Column(Modifier.weight(1f)) {
                                    Text(lift.name, style = MaterialTheme.typography.titleMedium)
                                    Text(
                                        "${lift.type.label} · ${lift.verticalM.roundToInt()} m vert",
                                        style = MaterialTheme.typography.bodySmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                }
                                StatusTag(open = open)
                            }
                        }
                    }
                }
                else -> {
                    val itemsList = graph.trails.values.filter { q.isEmpty() || it.name.lowercase().contains(q) }
                    itemsIndexed(itemsList) { idx, trail ->
                        val open = status.isTrailOpen(trail.statusKey)
                        val groomed = trail.statusKey in status.groomedTrails
                        val shape = groupedItemShape(idx, itemsList.size)
                        Surface(
                            shape = shape,
                            color = MaterialTheme.colorScheme.surfaceContainerLowest,
                            modifier = Modifier
                                .fillMaxWidth()
                                .defaultMinSize(minHeight = 60.dp)
                                .clip(shape)
                                .clickable { onSelectDestination(trail.topNodeId, "Top of ${trail.name}") },
                        ) {
                            Row(
                                modifier = Modifier.padding(horizontal = 16.dp, vertical = 12.dp),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.weight(1f)) {
                                    DifficultyBadge(trail.difficulty)
                                    Spacer(Modifier.width(12.dp))
                                    Column {
                                        Text(trail.name, style = MaterialTheme.typography.titleMedium)
                                        val meta = buildList {
                                            add("${trail.lengthM.roundToInt()} m")
                                            if (groomed) add("Groomed")
                                            if (trail.isVillageSide) add("Village Side")
                                            if (trail.isBowl) add("Bowl")
                                            if (trail.isGlade) add("Glade")
                                        }.joinToString(" · ")
                                        Text(
                                            meta,
                                            style = MaterialTheme.typography.bodySmall,
                                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        )
                                    }
                                }
                                StatusTag(open = open)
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
    Column(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 10.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Column {
            Text(route.destinationLabel, style = MaterialTheme.typography.headlineSmall)
            Text(
                "From ${route.startLabel}",
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }

        // Expressive tonal metric row
        Row(horizontalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.fillMaxWidth()) {
            val mins = max(1, (route.totalDurationSec / 60.0).roundToInt())
            MetricPill(label = "~$mins min", modifier = Modifier.weight(1f), highlight = true)
            MetricPill(label = "${route.liftCount} lift${if (route.liftCount == 1) "" else "s"}", modifier = Modifier.weight(1f))
            MetricPill(label = "${String.format("%.2f", route.totalDistanceM / 1000.0)} km", modifier = Modifier.weight(1f))
            route.maxDifficulty?.let { DifficultyBadge(it) }
        }

        if (route.usesVillageSide) {
            Surface(
                color = MaterialTheme.colorScheme.tertiaryContainer,
                contentColor = MaterialTheme.colorScheme.onTertiaryContainer,
                shape = RoundedCornerShape(18.dp),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Text(
                    "Uses Village Side terrain (no chairlift return — shuttle/walk out)",
                    modifier = Modifier.padding(12.dp),
                    style = MaterialTheme.typography.bodySmall,
                )
            }
        }

        if (route.closingWarning.level != ClosingWarningLevel.NONE) {
            val isMissed = route.closingWarning.level == ClosingWarningLevel.MISSED
            Surface(
                color = if (isMissed) MaterialTheme.colorScheme.errorContainer else MaterialTheme.colorScheme.tertiaryContainer,
                contentColor = if (isMissed) MaterialTheme.colorScheme.onErrorContainer else MaterialTheme.colorScheme.onTertiaryContainer,
                shape = RoundedCornerShape(18.dp),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Text(
                    route.closingWarning.message,
                    modifier = Modifier.padding(12.dp),
                    style = MaterialTheme.typography.labelLarge,
                )
            }
        }

        val visibleSteps = remember(route) { route.steps.filter { it.action != NavAction.ARRIVE } }
        LazyColumn(
            modifier = Modifier.heightIn(max = 180.dp),
            verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            itemsIndexed(visibleSteps) { idx, step ->
                Surface(
                    shape = groupedItemShape(idx, visibleSteps.size),
                    color = MaterialTheme.colorScheme.surfaceContainerLowest,
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(Modifier.weight(1f)) {
                            Text(step.title, style = MaterialTheme.typography.titleMedium)
                            Text(
                                step.subtitle,
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                        step.difficulty?.let { DifficultyBadge(it) }
                    }
                }
            }
        }

        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth().padding(bottom = 8.dp)) {
            ExpressiveMorphingTile(
                label = "Cancel",
                active = false,
                onClick = onCancel,
                minHeight = 54.dp,
                inactiveContainerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
            )
            if (BuildConfig.DEBUG) {
                ExpressiveMorphingTile(
                    label = "Simulate",
                    active = false,
                    onClick = onSimulate,
                    minHeight = 54.dp,
                    inactiveContainerColor = MaterialTheme.colorScheme.secondaryContainer,
                    inactiveContentColor = MaterialTheme.colorScheme.onSecondaryContainer,
                )
            }
            ExpressiveMorphingTile(
                label = "Go",
                active = true,
                onClick = onGo,
                modifier = Modifier.weight(1f),
                minHeight = 54.dp,
                activeRadius = 24.dp,
                activeContainerColor = MaterialTheme.colorScheme.primary,
                activeContentColor = MaterialTheme.colorScheme.onPrimary,
            )
        }
    }
}

@Composable
private fun MetricPill(label: String, modifier: Modifier = Modifier, highlight: Boolean = false) {
    Surface(
        modifier = modifier,
        shape = RoundedCornerShape(14.dp),
        color = if (highlight) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.surfaceContainerHigh,
        contentColor = if (highlight) MaterialTheme.colorScheme.onPrimaryContainer else MaterialTheme.colorScheme.onSurface,
    ) {
        Box(modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp), contentAlignment = Alignment.Center) {
            Text(label, style = MaterialTheme.typography.labelLarge, maxLines = 1)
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
            Text("Closures & Settings", style = MaterialTheme.typography.headlineSmall)
            ExpressiveMorphingTile(
                label = "Done",
                active = true,
                onClick = onClose,
                minHeight = 48.dp,
                activeRadius = 24.dp,
                activeContainerColor = MaterialTheme.colorScheme.primaryContainer,
                activeContentColor = MaterialTheme.colorScheme.onPrimaryContainer,
            )
        }

        val (freshnessText, freshBg, freshFg) = when (status.freshness) {
            StatusFreshness.FRESH -> Triple(
                "Live Icecoast status is fresh",
                MaterialTheme.colorScheme.secondaryContainer,
                MaterialTheme.colorScheme.onSecondaryContainer,
            )
            StatusFreshness.STALE -> Triple(
                "Status stale (>12h or prior day) — remote closures expired",
                MaterialTheme.colorScheme.tertiaryContainer,
                MaterialTheme.colorScheme.onTertiaryContainer,
            )
            StatusFreshness.NONE -> Triple(
                "Offline manual mode (no cached remote status)",
                MaterialTheme.colorScheme.surfaceContainerHigh,
                MaterialTheme.colorScheme.onSurface,
            )
        }
        Surface(color = freshBg, contentColor = freshFg, shape = RoundedCornerShape(20.dp), modifier = Modifier.fillMaxWidth()) {
            Text(freshnessText, modifier = Modifier.padding(14.dp), style = MaterialTheme.typography.bodySmall)
        }

        TextField(
            value = urlDraft,
            onValueChange = { urlDraft = it; onSaveWorkerUrl(it) },
            label = { Text("Status Worker URL") },
            placeholder = { Text("https://skinav-api.ko6lvm.org") },
            singleLine = true,
            shape = RoundedCornerShape(24.dp),
            colors = TextFieldDefaults.colors(
                focusedContainerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
                unfocusedContainerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
                focusedIndicatorColor = MaterialTheme.colorScheme.surfaceContainerHigh,
                unfocusedIndicatorColor = MaterialTheme.colorScheme.surfaceContainerHigh,
            ),
            modifier = Modifier.fillMaxWidth(),
        )

        Row(horizontalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.fillMaxWidth()) {
            ExpressiveMorphingTile(
                label = if (isRefreshing) "Syncing…" else "Sync Status",
                active = true,
                enabled = !isRefreshing,
                onClick = onRefresh,
                modifier = Modifier.weight(1.2f),
                minHeight = 48.dp,
                activeRadius = 24.dp,
                activeContainerColor = MaterialTheme.colorScheme.primary,
                activeContentColor = MaterialTheme.colorScheme.onPrimary,
            )
            ExpressiveMorphingTile(
                label = "Reset",
                active = false,
                onClick = onClearManual,
                modifier = Modifier.weight(0.75f),
                minHeight = 48.dp,
                inactiveContainerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
            )
            ExpressiveMorphingTile(
                label = if (voiceEnabled) "Voice On" else "Voice Off",
                active = voiceEnabled,
                onClick = onToggleVoice,
                modifier = Modifier.weight(0.95f),
                minHeight = 48.dp,
                inactiveContainerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
            )
        }
        statusMessage?.let {
            Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }

        Row(horizontalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.fillMaxWidth()) {
            CrowdLevel.entries.forEach { c ->
                ExpressiveMorphingTile(
                    label = c.label.substringBefore(" "),
                    subtitle = c.label.substringAfter(" ").trim('(', ')'),
                    active = prefs.crowdLevel == c,
                    onClick = { onUpdateCrowd(c) },
                    modifier = Modifier.weight(1f),
                    minHeight = 50.dp,
                    activeContainerColor = MaterialTheme.colorScheme.secondaryContainer,
                    activeContentColor = MaterialTheme.colorScheme.onSecondaryContainer,
                    inactiveContainerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
                )
            }
        }

        LazyColumn(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(2.dp),
            contentPadding = PaddingValues(bottom = 16.dp),
        ) {
            item {
                Text(
                    "Lifts (manual toggles reset next morning)",
                    style = MaterialTheme.typography.labelLarge,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(top = 8.dp, bottom = 6.dp, start = 4.dp),
                )
            }
            itemsIndexed(liftsList) { idx, lift ->
                val isOpen = status.isLiftOpen(lift.statusKey)
                Surface(
                    shape = groupedItemShape(idx, liftsList.size),
                    color = MaterialTheme.colorScheme.surfaceContainerLowest,
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 16.dp, vertical = 10.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(Modifier.weight(1f)) {
                            Text(lift.name, style = MaterialTheme.typography.titleMedium)
                            val reason = status.liftReasons[lift.statusKey]
                            if (reason != null) {
                                Text(
                                    reason,
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                        }
                        Switch(checked = isOpen, onCheckedChange = { onToggleLift(lift.statusKey, it) })
                    }
                }
            }
            item {
                Text(
                    "Runs",
                    style = MaterialTheme.typography.labelLarge,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(top = 14.dp, bottom = 6.dp, start = 4.dp),
                )
            }
            itemsIndexed(trailsList) { idx, trail ->
                val isOpen = status.isTrailOpen(trail.statusKey)
                Surface(
                    shape = groupedItemShape(idx, trailsList.size),
                    color = MaterialTheme.colorScheme.surfaceContainerLowest,
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.weight(1f)) {
                            DifficultyBadge(trail.difficulty)
                            Spacer(Modifier.width(10.dp))
                            Text(trail.name, style = MaterialTheme.typography.bodyLarge)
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
            Text("Flag Map Issue", style = MaterialTheme.typography.headlineSmall)
            ExpressiveMorphingTile(
                label = "Close",
                active = false,
                onClick = onClose,
                minHeight = 48.dp,
                inactiveContainerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
            )
        }
        Text(
            "Saves your current GPS + nearest trail locally for GeoJSON export.",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )

        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            IssueTag.entries.forEach { tag ->
                ExpressiveMorphingTile(
                    label = tag.label,
                    active = selectedTag == tag,
                    onClick = { selectedTag = tag },
                    minHeight = 48.dp,
                    activeContainerColor = MaterialTheme.colorScheme.primaryContainer,
                    activeContentColor = MaterialTheme.colorScheme.onPrimaryContainer,
                    inactiveContainerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
                )
            }
        }

        TextField(
            value = note,
            onValueChange = { note = it },
            label = { Text("Optional note") },
            shape = RoundedCornerShape(24.dp),
            colors = TextFieldDefaults.colors(
                focusedContainerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
                unfocusedContainerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
                focusedIndicatorColor = MaterialTheme.colorScheme.surfaceContainerHigh,
                unfocusedIndicatorColor = MaterialTheme.colorScheme.surfaceContainerHigh,
            ),
            modifier = Modifier.fillMaxWidth(),
        )

        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth().padding(bottom = 12.dp)) {
            ExpressiveMorphingTile(
                label = "Save Pin",
                active = true,
                onClick = {
                    onSaveFlag(selectedTag, note)
                    note = ""
                },
                modifier = Modifier.weight(1f),
                minHeight = 54.dp,
                activeRadius = 24.dp,
                activeContainerColor = MaterialTheme.colorScheme.primary,
                activeContentColor = MaterialTheme.colorScheme.onPrimary,
            )
            ExpressiveMorphingTile(
                label = "Export (${flags.size})",
                active = false,
                onClick = onExport,
                minHeight = 54.dp,
                inactiveContainerColor = MaterialTheme.colorScheme.secondaryContainer,
                inactiveContentColor = MaterialTheme.colorScheme.onSecondaryContainer,
            )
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
            Text("Navigated Runs", style = MaterialTheme.typography.headlineSmall)
            ExpressiveMorphingTile(
                label = "Close",
                active = false,
                onClick = onClose,
                minHeight = 48.dp,
                inactiveContainerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
            )
        }
        Text(
            "Lightweight point-to-point log only (run alongside Slopes for full telemetry).",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        if (runs.isEmpty()) {
            Surface(
                shape = ShapeDefaults.ExtraLarge,
                color = MaterialTheme.colorScheme.surfaceContainerHigh,
                modifier = Modifier.fillMaxWidth().weight(1f),
            ) {
                Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    Text(
                        "No navigated runs yet",
                        style = MaterialTheme.typography.bodyLarge,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        } else {
            LazyColumn(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(2.dp),
                contentPadding = PaddingValues(bottom = 16.dp),
            ) {
                itemsIndexed(runs) { idx, r ->
                    Surface(
                        shape = groupedItemShape(idx, runs.size),
                        color = MaterialTheme.colorScheme.surfaceContainerLowest,
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            Text(
                                "Navigated Run: ${r.startLabel} → ${r.destinationLabel}",
                                style = MaterialTheme.typography.titleMedium,
                            )
                            if (r.viaSummary.isNotBlank()) {
                                Text(
                                    "Via ${r.viaSummary}",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                            Text(
                                fmt.format(Instant.ofEpochMilli(r.endedAtMs)),
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    }
                }
            }
        }
    }
}
