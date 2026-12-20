package com.mysecrets.app.ui

import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.requiredSize
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.painterResource
import com.mysecrets.app.R
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

// Cores da marca: as do fundo do ícone (ic_launcher_background.xml), degradê noite #14123A → #3B1E7A
val BrandNight = Color(0xFF14123A)
val BrandNightViolet = Color(0xFF3B1E7A)
val BrandGradient = Brush.linearGradient(listOf(BrandNight, BrandNightViolet))

private val Light = lightColorScheme(
    primary = Color(0xFF4F46E5),
    onPrimary = Color.White,
    primaryContainer = Color(0xFFE2E4FF),
    onPrimaryContainer = Color(0xFF1E1B4B),
    secondary = Color(0xFF6D4FD8),
    onSecondary = Color.White,
    secondaryContainer = Color(0xFFECE7FE),
    onSecondaryContainer = Color(0xFF2E1065),
    tertiary = Color(0xFF0E7490),
    onTertiary = Color.White,
    tertiaryContainer = Color(0xFFD5F3FA),
    onTertiaryContainer = Color(0xFF083344),
    background = Color(0xFFF7F7FC),
    onBackground = Color(0xFF171A2E),
    surface = Color(0xFFF7F7FC),
    onSurface = Color(0xFF171A2E),
    surfaceVariant = Color(0xFFE4E5F1),
    onSurfaceVariant = Color(0xFF4A4E69),
    surfaceTint = Color(0xFF4F46E5),
    surfaceContainerLowest = Color.White,
    surfaceContainerLow = Color(0xFFF2F2FA),
    surfaceContainer = Color(0xFFEDEDF7),
    surfaceContainerHigh = Color(0xFFE7E7F3),
    surfaceContainerHighest = Color(0xFFE1E1EF),
    outline = Color(0xFF777B97),
    outlineVariant = Color(0xFFCDCFE2),
    error = Color(0xFFBA1A1A),
    errorContainer = Color(0xFFFFDAD6),
    onErrorContainer = Color(0xFF410002),
)

private val Dark = darkColorScheme(
    primary = Color(0xFFA5B0FF),
    onPrimary = Color(0xFF1A1760),
    primaryContainer = Color(0xFF3B36B0),
    onPrimaryContainer = Color(0xFFE2E4FF),
    secondary = Color(0xFFC9B8FF),
    onSecondary = Color(0xFF2E1065),
    secondaryContainer = Color(0xFF4A2D9E),
    onSecondaryContainer = Color(0xFFECE7FE),
    tertiary = Color(0xFF67D8EF),
    onTertiary = Color(0xFF00363F),
    tertiaryContainer = Color(0xFF0B4F5E),
    onTertiaryContainer = Color(0xFFD5F3FA),
    background = Color(0xFF0F1020),
    onBackground = Color(0xFFE9EBF8),
    surface = Color(0xFF0F1020),
    onSurface = Color(0xFFE9EBF8),
    surfaceVariant = Color(0xFF2B2D4A),
    onSurfaceVariant = Color(0xFFB6B9D6),
    surfaceTint = Color(0xFFA5B0FF),
    surfaceContainerLowest = Color(0xFF0A0B18),
    surfaceContainerLow = Color(0xFF15162A),
    surfaceContainer = Color(0xFF1A1B31),
    surfaceContainerHigh = Color(0xFF22243D),
    surfaceContainerHighest = Color(0xFF2B2D4A),
    outline = Color(0xFF8285A3),
    outlineVariant = Color(0xFF3A3D5C),
    error = Color(0xFFFFB4AB),
    errorContainer = Color(0xFF93000A),
    onErrorContainer = Color(0xFFFFDAD6),
)

private val BrandShapes = Shapes(
    extraSmall = RoundedCornerShape(12.dp),
    small = RoundedCornerShape(12.dp),
    medium = RoundedCornerShape(16.dp),
    large = RoundedCornerShape(24.dp),
    extraLarge = RoundedCornerShape(32.dp),
)

private val BrandTypography = Typography().let { t ->
    t.copy(
        headlineLarge = t.headlineLarge.copy(fontWeight = FontWeight.Bold),
        headlineMedium = t.headlineMedium.copy(fontWeight = FontWeight.Bold),
        headlineSmall = t.headlineSmall.copy(fontWeight = FontWeight.SemiBold),
        titleLarge = t.titleLarge.copy(fontWeight = FontWeight.SemiBold),
        titleMedium = t.titleMedium.copy(fontWeight = FontWeight.SemiBold),
        labelLarge = t.labelLarge.copy(fontWeight = FontWeight.SemiBold),
    )
}

/** Tema do app: cores fixas da marca (iguais no PC, no celular e na loja), claro ou escuro conforme o sistema. */
@Composable
fun MySecretsTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = if (isSystemInDarkTheme()) Dark else Light,
        shapes = BrandShapes,
        typography = BrandTypography,
        content = content
    )
}

/** Logo do app: cadeado branco no quadrado com o degradê da marca (o mesmo do ícone). */
@Composable
fun BrandLogo(modifier: Modifier = Modifier, size: Dp = 88.dp) {
    Box(
        modifier.size(size).clip(RoundedCornerShape(size * 0.28f)).background(BrandGradient),
        contentAlignment = Alignment.Center
    ) {
        // O primeiro plano do ícone adaptativo tem 108 dp, dos quais 72 aparecem: 1,5× o quadrado
        Image(painterResource(R.drawable.ic_launcher_foreground), null, Modifier.requiredSize(size * 1.5f))
    }
}

/** Cor de cada tipo de entrada (ícone da lista e do detalhe). */
@Composable
fun typeColor(type: String): Color {
    val dark = isSystemInDarkTheme()
    return when (type) {
        "mfa" -> if (dark) Color(0xFF5EEAD4) else Color(0xFF0F766E)
        "token" -> if (dark) Color(0xFFFCD34D) else Color(0xFFB45309)
        "note" -> if (dark) Color(0xFFFDBA74) else Color(0xFFC2410C)
        "card" -> if (dark) Color(0xFFF9A8D4) else Color(0xFFBE185D)
        "passkey" -> if (dark) Color(0xFF86EFAC) else Color(0xFF15803D)
        else -> MaterialTheme.colorScheme.primary
    }
}

/** Ícone do tipo numa placa arredondada com a cor do tipo em fundo suave. */
@Composable
fun TypeTile(type: String, size: Dp = 42.dp, icon: ImageVector = typeIcon(type)) {
    val c = typeColor(type)
    Box(
        Modifier.size(size).clip(RoundedCornerShape(size * 0.3f)).background(c.copy(alpha = 0.14f)),
        contentAlignment = Alignment.Center
    ) {
        Icon(icon, null, tint = c, modifier = Modifier.size(size * 0.55f))
    }
}


/**
 * As activities tratam a troca de tema sozinhas (configChanges inclui uiMode) e não são
 * recriadas: sem isto os ícones da barra de status ficariam escuros sobre o fundo escuro.
 */
@Composable
fun SyncSystemBars(activity: androidx.activity.ComponentActivity) {
    val dark = isSystemInDarkTheme()
    androidx.compose.runtime.LaunchedEffect(dark) { activity.enableEdgeToEdge() }
}
