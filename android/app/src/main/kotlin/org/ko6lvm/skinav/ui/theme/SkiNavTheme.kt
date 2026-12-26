package org.ko6lvm.skinav.ui.theme

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp
import org.ko6lvm.skinav.core.model.Difficulty

@Immutable
data class AgyPalette(
    val isDark: Boolean,
    val bgCanvas: Color,
    val bgSidebar: Color,
    val bgSurface: Color,
    val bgSurfaceHover: Color,
    val bgInput: Color,
    val border: Color,
    val borderSubtle: Color,
    val borderStrong: Color,
    val textPrimary: Color,
    val textSecondary: Color,
    val textMuted: Color,
    val accent: Color,
    val accentHover: Color,
    val accentFg: Color,
    val tintPurple: Color,
    val green: Color,
    val tintGreen: Color,
    val amber: Color,
    val tintAmber: Color,
    val red: Color,
    val tintRed: Color,
    val blue: Color,
    val tintBlue: Color,
)

private val AgyLightPalette = AgyPalette(
    isDark = false,
    bgCanvas = Color(0xFFFFFFFF),
    bgSidebar = Color(0xFFF5F5F5),
    bgSurface = Color(0xFFFFFFFF),
    bgSurfaceHover = Color(0xFFEFEFEF),
    bgInput = Color(0xFFF7F7F7),
    border = Color(0xFFE2E2E2),
    borderSubtle = Color(0xFFECECEC),
    borderStrong = Color(0xFFCCCCCC),
    textPrimary = Color(0xFF161616),
    textSecondary = Color(0xFF5C5C5C),
    textMuted = Color(0xFF858585),
    accent = Color(0xFF6D4EB3),
    accentHover = Color(0xFF5B3E9C),
    accentFg = Color(0xFFFFFFFF),
    tintPurple = Color(0xFFF2EFFA),
    green = Color(0xFF2C7A4B),
    tintGreen = Color(0xFFEDF6EF),
    amber = Color(0xFFA66418),
    tintAmber = Color(0xFFFAF2E6),
    red = Color(0xFFB33232),
    tintRed = Color(0xFFFBEEEE),
    blue = Color(0xFF2B6CB0),
    tintBlue = Color(0xFFEEF4FB),
)

private val AgyDarkPalette = AgyPalette(
    isDark = true,
    bgCanvas = Color(0xFF0B0B0C),
    bgSidebar = Color(0xFF050506),
    bgSurface = Color(0xFF151517),
    bgSurfaceHover = Color(0xFF1F1F22),
    bgInput = Color(0xFF101012),
    border = Color(0xFF28282B),
    borderSubtle = Color(0xFF1D1D20),
    borderStrong = Color(0xFF3B3B40),
    textPrimary = Color(0xFFF0F0F2),
    textSecondary = Color(0xFFA0A0A8),
    textMuted = Color(0xFF73737C),
    accent = Color(0xFFA78BFA),
    accentHover = Color(0xFFB9A2FC),
    accentFg = Color(0xFF1A1917),
    tintPurple = Color(0xFF241E33),
    green = Color(0xFF6BC48C),
    tintGreen = Color(0xFF192920),
    amber = Color(0xFFE6B35A),
    tintAmber = Color(0xFF2D2416),
    red = Color(0xFFEE7C73),
    tintRed = Color(0xFF301C1C),
    blue = Color(0xFF7CB4F5),
    tintBlue = Color(0xFF1B2838),
)

val LocalAgyPalette = staticCompositionLocalOf { AgyLightPalette }

object SkiDifficultyPalette {
    val Green = Color(0xFF2C7A4B)
    val Blue = Color(0xFF2B6CB0)
    val Black = Color(0xFF161616)
    val DoubleBlack = Color(0xFFB33232)
    val OnBadge = Color(0xFFFFFFFF)

    fun colorFor(difficulty: Difficulty?): Color = when (difficulty) {
        Difficulty.GREEN -> Green
        Difficulty.BLUE -> Blue
        Difficulty.BLACK -> Black
        Difficulty.DOUBLE_BLACK -> DoubleBlack
        null -> Blue
    }
}

private val AgyTypography = Typography(
    displaySmall = TextStyle(
        fontSize = 28.sp,
        lineHeight = 34.sp,
        fontWeight = FontWeight.Medium,
        letterSpacing = (-0.25).sp,
        fontFeatureSettings = "tnum",
    ),
    headlineMedium = TextStyle(
        fontSize = 22.sp,
        lineHeight = 28.sp,
        fontWeight = FontWeight.Medium,
        letterSpacing = (-0.2).sp,
        fontFeatureSettings = "tnum",
    ),
    headlineSmall = TextStyle(
        fontSize = 18.sp,
        lineHeight = 24.sp,
        fontWeight = FontWeight.Medium,
        letterSpacing = (-0.15).sp,
    ),
    titleLarge = TextStyle(
        fontSize = 17.sp,
        lineHeight = 22.sp,
        fontWeight = FontWeight.Medium,
        letterSpacing = (-0.1).sp,
    ),
    titleMedium = TextStyle(
        fontSize = 15.sp,
        lineHeight = 20.sp,
        fontWeight = FontWeight.Medium,
    ),
    bodyLarge = TextStyle(
        fontSize = 14.5.sp,
        lineHeight = 20.sp,
        fontWeight = FontWeight.Normal,
    ),
    bodyMedium = TextStyle(
        fontSize = 13.5.sp,
        lineHeight = 19.sp,
        fontWeight = FontWeight.Normal,
    ),
    bodySmall = TextStyle(
        fontSize = 12.sp,
        lineHeight = 16.sp,
        fontWeight = FontWeight.Normal,
    ),
    labelLarge = TextStyle(
        fontSize = 13.5.sp,
        lineHeight = 18.sp,
        fontWeight = FontWeight.Medium,
        fontFeatureSettings = "tnum",
    ),
    labelMedium = TextStyle(
        fontSize = 12.sp,
        lineHeight = 16.sp,
        fontWeight = FontWeight.Medium,
        fontFeatureSettings = "tnum",
    ),
    labelSmall = TextStyle(
        fontSize = 11.sp,
        lineHeight = 14.sp,
        fontWeight = FontWeight.Medium,
        fontFamily = FontFamily.Monospace,
        fontFeatureSettings = "tnum",
    ),
)

@Composable
fun SkiNavTheme(content: @Composable () -> Unit) {
    val palette = if (isSystemInDarkTheme()) AgyDarkPalette else AgyLightPalette
    val colorScheme = if (palette.isDark) {
        darkColorScheme(
            primary = palette.accent,
            onPrimary = palette.accentFg,
            primaryContainer = palette.tintPurple,
            onPrimaryContainer = palette.textPrimary,
            secondary = palette.green,
            onSecondary = palette.accentFg,
            secondaryContainer = palette.tintGreen,
            onSecondaryContainer = palette.textPrimary,
            tertiary = palette.amber,
            tertiaryContainer = palette.tintAmber,
            onTertiaryContainer = palette.textPrimary,
            error = palette.red,
            errorContainer = palette.tintRed,
            onErrorContainer = palette.textPrimary,
            background = palette.bgCanvas,
            onBackground = palette.textPrimary,
            surface = palette.bgSurface,
            onSurface = palette.textPrimary,
            surfaceVariant = palette.bgSidebar,
            onSurfaceVariant = palette.textSecondary,
            outline = palette.border,
            outlineVariant = palette.borderSubtle,
            scrim = Color(0xFF000000),
        )
    } else {
        lightColorScheme(
            primary = palette.accent,
            onPrimary = palette.accentFg,
            primaryContainer = palette.tintPurple,
            onPrimaryContainer = palette.textPrimary,
            secondary = palette.green,
            onSecondary = palette.accentFg,
            secondaryContainer = palette.tintGreen,
            onSecondaryContainer = palette.textPrimary,
            tertiary = palette.amber,
            tertiaryContainer = palette.tintAmber,
            onTertiaryContainer = palette.textPrimary,
            error = palette.red,
            errorContainer = palette.tintRed,
            onErrorContainer = palette.textPrimary,
            background = palette.bgCanvas,
            onBackground = palette.textPrimary,
            surface = palette.bgSurface,
            onSurface = palette.textPrimary,
            surfaceVariant = palette.bgSidebar,
            onSurfaceVariant = palette.textSecondary,
            outline = palette.border,
            outlineVariant = palette.borderSubtle,
            scrim = Color(0xFF000000),
        )
    }

    CompositionLocalProvider(LocalAgyPalette provides palette) {
        MaterialTheme(
            colorScheme = colorScheme,
            typography = AgyTypography,
            content = content,
        )
    }
}
