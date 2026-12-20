package com.mysecrets.app.ui

import com.mysecrets.app.R
import com.mysecrets.app.str
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.CreditCard
import androidx.compose.material.icons.filled.Fingerprint
import androidx.compose.material.icons.filled.Key
import androidx.compose.material.icons.filled.Password
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Star
import androidx.compose.material.icons.automirrored.filled.StickyNote2
import androidx.compose.material.icons.filled.Sync
import androidx.compose.material.icons.filled.Token
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.SearchOff
import androidx.compose.material.icons.outlined.Lock
import androidx.compose.material.icons.outlined.Settings
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExtendedFloatingActionButton
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.TextField
import androidx.compose.material3.TextFieldDefaults
import androidx.compose.ui.Alignment
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.sp
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.mysecrets.app.drive.DriveSync
import com.mysecrets.app.otp.Otp
import com.mysecrets.app.vault.Vault
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONObject

/** Relógio que muda a cada segundo (códigos MFA). */
@Composable
fun rememberNow(): Long {
    var now by androidx.compose.runtime.remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(Unit) {
        while (true) {
            now = System.currentTimeMillis()
            delay(1000 - now % 1000)
        }
    }
    return now
}

fun typeIcon(type: String): ImageVector = when (type) {
    "mfa" -> Icons.Default.Password
    "token" -> Icons.Default.Token
    "note" -> Icons.AutoMirrored.Filled.StickyNote2
    "passkey" -> Icons.Default.Fingerprint
    "card" -> Icons.Default.CreditCard
    else -> Icons.Default.Key
}

// Calculado a cada uso: acompanha o idioma do app
private val FILTERS get() = listOf("all" to str(R.string.filtro_todos), "fav" to str(R.string.filtro_favoritos), "login" to str(R.string.filtro_logins), "mfa" to "MFA", "token" to str(R.string.filtro_tokens), "note" to str(R.string.notas), "card" to str(R.string.filtro_cartoes), "passkey" to "Passkeys", "trash" to str(R.string.filtro_lixeira))

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ListScreen(onOpen: (String) -> Unit, onNew: () -> Unit, onSettings: () -> Unit) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    val entries by Vault.entries.collectAsState()
    val sync by DriveSync.status.collectAsState()
    var q by rememberSaveable { mutableStateOf("") }
    var filter by rememberSaveable { mutableStateOf("all") }
    val now = rememberNow()

    val list = entries.filter { e ->
        val trashed = e.has("deletedAt") && !e.isNull("deletedAt")
        val type = e.optString("type", "login")
        when (filter) {
            "trash" -> trashed
            "fav" -> !trashed && e.optBoolean("favorite")
            "all" -> !trashed
            else -> !trashed && type == filter
        }
    }.filter { e ->
        q.isBlank() || listOf(e.optString("title"), e.optString("url"), e.optString("username"), e.optString("notes"), e.optString("cardHolder"))
            .any { it.contains(q, true) } || (e.optJSONArray("tags")?.toString()?.contains(q, true) ?: false)
    }.sortedWith(compareByDescending<JSONObject> { it.optBoolean("favorite") }.thenBy { entryTitle(it).lowercase() })

    val listState = rememberLazyListState()

    Scaffold(
        topBar = {
            TopAppBar(
                title = {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        BrandLogo(size = 32.dp)
                        Spacer(Modifier.width(12.dp))
                        Text("MySecrets")
                    }
                },
                actions = {
                    if (sync.connected) IconButton(onClick = { scope.launch { DriveSync.syncNow() } }) { Icon(Icons.Default.Sync, str(R.string.sincronizar)) }
                    IconButton(onClick = onSettings) { Icon(Icons.Outlined.Settings, str(R.string.configuracoes)) }
                    IconButton(onClick = { Vault.lock() }) { Icon(Icons.Outlined.Lock, str(R.string.bloquear)) }
                }
            )
        },
        floatingActionButton = {
            if (filter != "trash") ExtendedFloatingActionButton(
                onClick = onNew,
                expanded = !listState.canScrollBackward,
                icon = { Icon(Icons.Default.Add, null) },
                text = { Text(str(R.string.nova_entrada)) }
            )
        }
    ) { pad ->
        Column(Modifier.padding(pad).fillMaxSize()) {
            if (sync.syncing) LinearProgressIndicator(Modifier.fillMaxWidth())
            if (sync.lastError != null) ErrorBanner(str(R.string.sincronizacao, sync.lastError), Modifier.padding(horizontal = 16.dp, vertical = 4.dp))
            TextField(
                value = q, onValueChange = { q = it }, singleLine = true,
                leadingIcon = { Icon(Icons.Default.Search, null) },
                trailingIcon = { if (q.isNotEmpty()) IconButton(onClick = { q = "" }) { Icon(Icons.Default.Close, str(R.string.limpar)) } },
                placeholder = { Text(str(R.string.pesquisar)) },
                shape = CircleShape,
                colors = TextFieldDefaults.colors(
                    focusedIndicatorColor = Color.Transparent, unfocusedIndicatorColor = Color.Transparent,
                    focusedContainerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
                    unfocusedContainerColor = MaterialTheme.colorScheme.surfaceContainerHigh
                ),
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp)
            )
            Row(Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 4.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                FILTERS.forEach { (k, label) ->
                    FilterChip(
                        selected = filter == k, onClick = { filter = k }, label = { Text(label) },
                        leadingIcon = if (filter == k) { { Icon(Icons.Default.Check, null, Modifier.size(FilterChipDefaults.IconSize)) } } else null
                    )
                }
            }
            if (list.isEmpty()) {
                EmptyState(
                    icon = if (entries.isEmpty()) Icons.Outlined.Lock else Icons.Default.SearchOff,
                    title = if (entries.isEmpty()) str(R.string.lista_vazia_titulo) else str(R.string.lista_nada_titulo),
                    text = if (entries.isEmpty()) str(R.string.cofre_vazio_toque_em_para_adicionar) else str(R.string.nada_encontrado)
                )
            }
            LazyColumn(
                Modifier.weight(1f),
                state = listState,
                contentPadding = PaddingValues(start = 12.dp, end = 12.dp, top = 6.dp, bottom = 96.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp)
            ) {
                items(list, key = { it.optString("id") }) { e ->
                    EntryRow(e, now, onClick = { onOpen(e.optString("id")) }, onCopyCode = { copySecret(ctx, str(R.string.codigo_2), it) })
                }
            }
        }
    }
}

/** Uma entrada da lista: ícone do tipo, título, resumo e, para MFA, o código atual. */
@Composable
private fun EntryRow(e: JSONObject, now: Long, onClick: () -> Unit, onCopyCode: (String) -> Unit) {
    val type = e.optString("type", "login")
    val code = if (type == "mfa") Otp.forEntry(e, now) else null
    Surface(onClick = onClick, shape = MaterialTheme.shapes.medium, color = MaterialTheme.colorScheme.surfaceContainerLow, modifier = Modifier.fillMaxWidth()) {
        Row(Modifier.padding(horizontal = 12.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
            TypeTile(type)
            Spacer(Modifier.width(14.dp))
            Column(Modifier.weight(1f)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(entryTitle(e), maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.titleMedium, modifier = Modifier.weight(1f, fill = false))
                    if (e.optBoolean("favorite")) {
                        Spacer(Modifier.width(6.dp))
                        Icon(Icons.Default.Star, null, tint = Color(0xFFF5B301), modifier = Modifier.size(16.dp))
                    }
                }
                val sub = when (type) {
                    "login" -> e.optString("username").ifBlank { e.optString("url") }
                    "note" -> e.optString("notes").replace('\n', ' ').take(60)
                    "card" -> listOf(com.mysecrets.app.vault.Card.summary(e), com.mysecrets.app.vault.Card.expiryLabel(e)).filter { it.isNotBlank() }.joinToString(" · ")
                    else -> typeLabel(type)
                }
                if (sub.isNotBlank()) Text(sub, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            if (code != null) {
                Spacer(Modifier.width(8.dp))
                Column(
                    Modifier.clip(MaterialTheme.shapes.small).clickable { onCopyCode(code.code) }.padding(horizontal = 8.dp, vertical = 4.dp),
                    horizontalAlignment = Alignment.End
                ) {
                    Text(code.code.chunked(3).joinToString(" "), fontFamily = FontFamily.Monospace, fontWeight = FontWeight.Bold,
                        fontSize = 18.sp, color = MaterialTheme.colorScheme.primary)
                    if (code.period > 0) CountdownLabel(code.remaining, code.period)
                }
            }
        }
    }
}

/** Contagem regressiva do código MFA: anel que esvazia + segundos (vermelho nos últimos 5). */
@Composable
fun CountdownLabel(remaining: Int, period: Int) {
    val urgente = remaining <= 5
    val cor = if (urgente) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant
    Row(verticalAlignment = Alignment.CenterVertically) {
        CircularProgressIndicator(
            progress = { remaining.toFloat() / period },
            modifier = Modifier.size(12.dp), strokeWidth = 2.dp, color = cor,
            trackColor = MaterialTheme.colorScheme.outlineVariant
        )
        Spacer(Modifier.width(5.dp))
        Text("${remaining}s", style = MaterialTheme.typography.labelSmall, color = cor)
    }
}

/** Lista vazia ou busca sem resultado. */
@Composable
private fun EmptyState(icon: ImageVector, title: String, text: String) {
    Column(Modifier.fillMaxWidth().padding(horizontal = 32.dp, vertical = 48.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Box(Modifier.size(72.dp).clip(CircleShape).background(MaterialTheme.colorScheme.primaryContainer), contentAlignment = Alignment.Center) {
            Icon(icon, null, tint = MaterialTheme.colorScheme.onPrimaryContainer, modifier = Modifier.size(34.dp))
        }
        Text(title, style = MaterialTheme.typography.titleMedium)
        Text(text, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center)
    }
}
