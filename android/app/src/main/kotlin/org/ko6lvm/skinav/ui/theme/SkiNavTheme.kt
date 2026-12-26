package org.ko6lvm.skinav.ui.theme

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

object SkiColors {
    val Background = Color(0xFFF3F6FA)
    val Surface = Color(0xFFFFFFFF)
    val SurfaceSubtle = Color(0xFFE9EFF6)
    val TextPrimary = Color(0xFF0F172A)
    val TextSecondary = Color(0xFF475569)
    val Border = Color(0xFFCBD5E1)
    val Primary = Color(0xFF0E4D92)
    val OnPrimary = Color(0xFFFFFFFF)

    val DiffGreen = Color(0xFF15803D)
    val DiffBlue = Color(0xFF1D4ED8)
    val DiffBlack = Color(0xFF111827)
    val DiffDoubleBlack = Color(0xFF7F1D1D)
    val Lift = Color(0xFFEA580C)
    val Route = Color(0xFF0284C7)

    val WarnBg = Color(0xFFFEF3C7)
    val WarnFg = Color(0xFF92400E)
    val DangerBg = Color(0xFFFEE2E2)
    val DangerFg = Color(0xFF991B1B)
    val OkBg = Color(0xFFDCFCE7)
    val OkFg = Color(0xFF166534)
}

private val SnowLightColors = lightColorScheme(
    primary = SkiColors.Primary,
    onPrimary = SkiColors.OnPrimary,
    background = SkiColors.Background,
    onBackground = SkiColors.TextPrimary,
    surface = SkiColors.Surface,
    onSurface = SkiColors.TextPrimary,
    surfaceVariant = SkiColors.SurfaceSubtle,
    onSurfaceVariant = SkiColors.TextSecondary,
    outline = SkiColors.Border,
    error = SkiColors.DangerFg,
)

@Composable
fun SkiNavTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = SnowLightColors,
        content = content,
    )
}
