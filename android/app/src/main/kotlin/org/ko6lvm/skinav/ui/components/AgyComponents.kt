package org.ko6lvm.skinav.ui.components

import android.view.HapticFeedbackConstants
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import org.ko6lvm.skinav.ui.theme.LocalAgyPalette

/**
 * Calm hairline drag handle matching AgyRemote's Pure + Iris flat aesthetic.
 */
@Composable
fun AgyDragHandle(modifier: Modifier = Modifier) {
    val agy = LocalAgyPalette.current
    Box(
        modifier = modifier
            .size(width = 32.dp, height = 3.dp)
            .clip(CircleShape)
            .background(agy.borderStrong),
    )
}

/**
 * Flat solid button matching AgyRemote controls (11.dp or pill radius, 1.dp hairline,
 * subtle 0.98f press scale, native CLOCK_TICK haptic, FontWeight.Medium).
 */
@Composable
fun AgyButton(
    label: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    primary: Boolean = false,
    danger: Boolean = false,
    enabled: Boolean = true,
    pill: Boolean = false,
    minHeight: Dp = 48.dp,
    horizontalPadding: Dp = 14.dp,
    containerColor: Color? = null,
    contentColor: Color? = null,
    borderColor: Color? = null,
) {
    val agy = LocalAgyPalette.current
    val view = LocalView.current
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()

    val scale by animateFloatAsState(
        targetValue = if (pressed && enabled) 0.98f else 1f,
        animationSpec = tween(durationMillis = 120),
        label = "agyBtnScale",
    )

    val bgTarget = when {
        !enabled -> agy.bgSidebar
        containerColor != null -> containerColor
        primary -> if (pressed) agy.accentHover else agy.accent
        danger -> agy.tintRed
        else -> if (pressed) agy.bgSurfaceHover else agy.bgSurface
    }
    val fgTarget = when {
        !enabled -> agy.textMuted
        contentColor != null -> contentColor
        primary -> agy.accentFg
        danger -> agy.red
        else -> agy.textPrimary
    }
    val strokeColor = when {
        borderColor != null -> borderColor
        primary -> Color.Transparent
        danger -> agy.border
        else -> agy.border
    }

    val bg by animateColorAsState(bgTarget, animationSpec = tween(140), label = "agyBtnBg")
    val fg by animateColorAsState(fgTarget, animationSpec = tween(140), label = "agyBtnFg")
    val shape = if (pill) CircleShape else RoundedCornerShape(11.dp)

    Surface(
        modifier = modifier
            .defaultMinSize(minWidth = 48.dp, minHeight = minHeight)
            .graphicsLayer {
                scaleX = scale
                scaleY = scale
            }
            .clip(shape)
            .clickable(
                enabled = enabled,
                interactionSource = interaction,
                indication = null,
            ) {
                view.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK)
                onClick()
            },
        shape = shape,
        color = bg,
        contentColor = fg,
        border = if (strokeColor == Color.Transparent) null else BorderStroke(1.dp, strokeColor),
    ) {
        Box(
            modifier = Modifier.padding(horizontal = horizontalPadding, vertical = 10.dp),
            contentAlignment = Alignment.Center,
        ) {
            Text(
                text = label,
                style = MaterialTheme.typography.labelLarge,
                fontWeight = FontWeight.Medium,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

/**
 * Flat AgyRemote toggle card (11.dp radius, 1.dp hairline, tintPurple + accent border when active).
 */
@Composable
fun AgyToggleTile(
    label: String,
    active: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    subtitle: String? = null,
    enabled: Boolean = true,
    minHeight: Dp = 52.dp,
    activeBg: Color? = null,
    activeBorder: Color? = null,
    activeFg: Color? = null,
) {
    val agy = LocalAgyPalette.current
    val view = LocalView.current
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()

    val scale by animateFloatAsState(
        targetValue = if (pressed && enabled) 0.98f else 1f,
        animationSpec = tween(durationMillis = 120),
        label = "agyTileScale",
    )
    val bg by animateColorAsState(
        targetValue = when {
            !enabled -> agy.bgSidebar
            active -> activeBg ?: agy.tintPurple
            pressed -> agy.bgSurfaceHover
            else -> agy.bgSurface
        },
        animationSpec = tween(140),
        label = "agyTileBg",
    )
    val stroke by animateColorAsState(
        targetValue = when {
            !enabled -> agy.borderSubtle
            active -> activeBorder ?: agy.accent
            else -> agy.border
        },
        animationSpec = tween(140),
        label = "agyTileStroke",
    )
    val fg = when {
        !enabled -> agy.textMuted
        active -> activeFg ?: agy.textPrimary
        else -> agy.textPrimary
    }
    val shape = RoundedCornerShape(11.dp)

    Surface(
        modifier = modifier
            .defaultMinSize(minWidth = 48.dp, minHeight = minHeight)
            .graphicsLayer {
                scaleX = scale
                scaleY = scale
            }
            .clip(shape)
            .clickable(
                enabled = enabled,
                interactionSource = interaction,
                indication = null,
            ) {
                view.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK)
                onClick()
            },
        shape = shape,
        color = bg,
        contentColor = fg,
        border = BorderStroke(1.dp, stroke),
    ) {
        Column(
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
            verticalArrangement = Arrangement.Center,
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Text(
                text = label,
                style = MaterialTheme.typography.labelLarge,
                fontWeight = FontWeight.Medium,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            if (!subtitle.isNullOrBlank()) {
                Text(
                    text = subtitle,
                    style = MaterialTheme.typography.bodySmall,
                    color = agy.textSecondary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}

/**
 * AgyRemote flat segmented control (bgSidebar track + bgSurface active item with 1.dp border).
 */
@Composable
fun AgySegmentedControl(
    options: List<String>,
    selectedIndex: Int,
    onSelect: (Int) -> Unit,
    modifier: Modifier = Modifier,
) {
    val agy = LocalAgyPalette.current
    val view = LocalView.current

    Row(
        modifier = modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(11.dp))
            .background(agy.bgSidebar)
            .border(1.dp, agy.border, RoundedCornerShape(11.dp))
            .padding(3.dp),
        horizontalArrangement = Arrangement.spacedBy(2.dp),
    ) {
        options.forEachIndexed { idx, label ->
            val selected = selectedIndex == idx
            val itemShape = RoundedCornerShape(9.dp)
            Box(
                modifier = Modifier
                    .weight(1f)
                    .defaultMinSize(minHeight = 42.dp)
                    .clip(itemShape)
                    .background(if (selected) agy.bgSurface else Color.Transparent)
                    .then(
                        if (selected) Modifier.border(1.dp, agy.border, itemShape) else Modifier
                    )
                    .clickable(
                        interactionSource = remember { MutableInteractionSource() },
                        indication = null,
                    ) {
                        view.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK)
                        onSelect(idx)
                    }
                    .padding(horizontal = 8.dp, vertical = 8.dp),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    text = label,
                    style = MaterialTheme.typography.labelLarge,
                    fontWeight = FontWeight.Medium,
                    color = if (selected) agy.textPrimary else agy.textSecondary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}

/**
 * AgyRemote .enc-banner style flat tinted status strip with 8.dp indicator dot.
 */
@Composable
fun AgyStatusBanner(
    text: String,
    dotColor: Color,
    backgroundColor: Color,
    modifier: Modifier = Modifier,
) {
    val agy = LocalAgyPalette.current
    Surface(
        modifier = modifier.fillMaxWidth(),
        shape = RoundedCornerShape(10.dp),
        color = backgroundColor,
        border = BorderStroke(1.dp, agy.border),
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Box(
                modifier = Modifier
                    .size(8.dp)
                    .clip(CircleShape)
                    .background(dotColor),
            )
            Text(
                text = text,
                style = MaterialTheme.typography.bodySmall,
                color = agy.textPrimary,
            )
        }
    }
}
