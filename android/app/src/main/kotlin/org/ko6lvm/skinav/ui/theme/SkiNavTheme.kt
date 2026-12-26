package org.ko6lvm.skinav.ui.theme

import android.os.Build
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.dynamicLightColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp
import org.ko6lvm.skinav.core.model.Difficulty

/**
 * International ski-run difficulty sign colors (kept strictly inside the theme layer).
 * All UI surfaces, pills, containers, status indicators, and text use MaterialTheme.colorScheme.
 */
object SkiDifficultyPalette {
    val Green = Color(0xFF15803D)
    val Blue = Color(0xFF1D4ED8)
    val Black = Color(0xFF111827)
    val DoubleBlack = Color(0xFF7F1D1D)
    val OnBadge = Color(0xFFFFFFFF)

    fun colorFor(difficulty: Difficulty?): Color = when (difficulty) {
        Difficulty.GREEN -> Green
        Difficulty.BLUE -> Blue
        Difficulty.BLACK -> Black
        Difficulty.DOUBLE_BLACK -> DoubleBlack
        null -> Blue
    }
}

private val AlpineFallbackLightScheme = lightColorScheme(
    primary = Color(0xFF0E4D92),
    onPrimary = Color(0xFFFFFFFF),
    primaryContainer = Color(0xFFD6E4FF),
    onPrimaryContainer = Color(0xFF001B3E),
    secondary = Color(0xFF2E6B4E),
    onSecondary = Color(0xFFFFFFFF),
    secondaryContainer = Color(0xFFCDEBD8),
    onSecondaryContainer = Color(0xFF082E1C),
    tertiary = Color(0xFF8C5300),
    onTertiary = Color(0xFFFFFFFF),
    tertiaryContainer = Color(0xFFFFE4B8),
    onTertiaryContainer = Color(0xFF2D1600),
    error = Color(0xFFB3261E),
    onError = Color(0xFFFFFFFF),
    errorContainer = Color(0xFFFADBD8),
    onErrorContainer = Color(0xFF410E0B),
    background = Color(0xFFF5F8FC),
    onBackground = Color(0xFF111C28),
    surface = Color(0xFFF5F8FC),
    onSurface = Color(0xFF111C28),
    surfaceVariant = Color(0xFFE0E6EE),
    onSurfaceVariant = Color(0xFF434C59),
    outline = Color(0xFF737C8A),
    outlineVariant = Color(0xFFC3CBD6),
    scrim = Color(0xFF000000),
    surfaceContainerLowest = Color(0xFFFFFFFF),
    surfaceContainerLow = Color(0xFFF0F4F9),
    surfaceContainer = Color(0xFFE9EEF5),
    surfaceContainerHigh = Color(0xFFE2E8F0),
    surfaceContainerHighest = Color(0xFFDCE2EB),
)

private val SkiNavTypography = Typography(
    displaySmall = TextStyle(
        fontSize = 34.sp,
        lineHeight = 40.sp,
        fontWeight = FontWeight.Bold,
        letterSpacing = (-0.5).sp,
    ),
    headlineMedium = TextStyle(
        fontSize = 26.sp,
        lineHeight = 32.sp,
        fontWeight = FontWeight.Bold,
        letterSpacing = (-0.5).sp,
    ),
    headlineSmall = TextStyle(
        fontSize = 22.sp,
        lineHeight = 28.sp,
        fontWeight = FontWeight.Bold,
        letterSpacing = (-0.35).sp,
    ),
    titleLarge = TextStyle(
        fontSize = 20.sp,
        lineHeight = 26.sp,
        fontWeight = FontWeight.Bold,
        letterSpacing = (-0.25).sp,
    ),
    titleMedium = TextStyle(
        fontSize = 16.sp,
        lineHeight = 22.sp,
        fontWeight = FontWeight.SemiBold,
        letterSpacing = (-0.15).sp,
    ),
    bodyLarge = TextStyle(
        fontSize = 16.sp,
        lineHeight = 22.sp,
        fontWeight = FontWeight.Normal,
    ),
    bodyMedium = TextStyle(
        fontSize = 14.sp,
        lineHeight = 20.sp,
        fontWeight = FontWeight.Normal,
    ),
    bodySmall = TextStyle(
        fontSize = 12.sp,
        lineHeight = 16.sp,
        fontWeight = FontWeight.Normal,
    ),
    labelLarge = TextStyle(
        fontSize = 14.sp,
        lineHeight = 20.sp,
        fontWeight = FontWeight.SemiBold,
        letterSpacing = (-0.1).sp,
    ),
    labelMedium = TextStyle(
        fontSize = 12.sp,
        lineHeight = 16.sp,
        fontWeight = FontWeight.Medium,
    ),
    labelSmall = TextStyle(
        fontSize = 11.sp,
        lineHeight = 14.sp,
        fontWeight = FontWeight.Medium,
    ),
)

@Composable
fun SkiNavTheme(content: @Composable () -> Unit) {
    val context = LocalContext.current
    val colorScheme = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        dynamicLightColorScheme(context)
    } else {
        AlpineFallbackLightScheme
    }

    MaterialTheme(
        colorScheme = colorScheme,
        typography = SkiNavTypography,
        content = content,
    )
}
