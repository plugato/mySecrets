package com.mysecrets.app.ui

import com.mysecrets.app.R
import com.mysecrets.app.str
import android.content.Intent
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.OpenInNew
import androidx.compose.material.icons.filled.ContentCopy
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.DeleteForever
import androidx.compose.material.icons.filled.Download
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.RestoreFromTrash
import androidx.compose.material.icons.filled.Star
import androidx.compose.material.icons.filled.StarBorder
import androidx.compose.material.icons.filled.Visibility
import androidx.compose.material.icons.filled.VisibilityOff
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.filled.AttachFile
import androidx.compose.material3.Surface
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.mysecrets.app.otp.Otp
import com.mysecrets.app.vault.Vault
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.util.Base64

@Composable
private fun Field(label: String, value: String, secret: Boolean = false, mono: Boolean = false, copyValue: String = value, extra: (@Composable () -> Unit)? = null) {
    if (value.isBlank()) return
    val ctx = LocalContext.current
    var show by remember { mutableStateOf(!secret) }
    Surface(color = MaterialTheme.colorScheme.surfaceContainerLow, shape = MaterialTheme.shapes.medium, modifier = Modifier.fillMaxWidth()) {
        Row(Modifier.padding(start = 16.dp, end = 4.dp, top = 10.dp, bottom = 10.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(label, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                SelectionContainer {
                    Text(if (show) value else "••••••••••", fontFamily = if (mono || secret) FontFamily.Monospace else null,
                        style = MaterialTheme.typography.bodyLarge)
                }
            }
            extra?.invoke()
            if (secret) IconButton(onClick = { show = !show }) { Icon(if (show) Icons.Default.VisibilityOff else Icons.Default.Visibility, str(R.string.mostrar)) }
            IconButton(onClick = { copySecret(ctx, label, copyValue) }) { Icon(Icons.Default.ContentCopy, str(R.string.copiar)) }
        }
    }
}

@Composable
private fun OtpCard(label: String, mfa: JSONObject) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    val now = rememberNow()
    val code = Otp.forEntry(mfa, now)
    Surface(color = MaterialTheme.colorScheme.primaryContainer, shape = MaterialTheme.shapes.large, modifier = Modifier.fillMaxWidth()) {
        Row(Modifier.padding(start = 20.dp, end = 8.dp, top = 16.dp, bottom = 16.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(label, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onPrimaryContainer)
                if (code == null) {
                    Text(str(R.string.segredo_mfa_invalido), color = MaterialTheme.colorScheme.error)
                } else {
                    Text(code.code.chunked(3).joinToString(" "), fontSize = 32.sp, fontFamily = FontFamily.Monospace, fontWeight = FontWeight.Bold,
                        color = MaterialTheme.colorScheme.onPrimaryContainer)
                    if (code.period > 0) CountdownLabel(code.remaining, code.period)
                }
            }
            if (mfa.optString("mfaAlgorithm") == "hotp") {
                IconButton(onClick = {
                    scope.launch {
                        val e = JSONObject(mfa.toString())
                        e.put("mfaCounter", e.optLong("mfaCounter", 0) + 1).put("updatedAt", Vault.now())
                        Vault.upsert(e)
                    }
                }) { Icon(Icons.Default.Refresh, str(R.string.proximo_codigo)) }
            }
            if (code != null) IconButton(onClick = { copySecret(ctx, str(R.string.codigo_2), code.code) }) { Icon(Icons.Default.ContentCopy, str(R.string.copiar)) }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
fun DetailScreen(id: String, onBack: () -> Unit, onEdit: () -> Unit) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    val entries by Vault.entries.collectAsState()
    val e = entries.firstOrNull { it.optString("id") == id }
    if (e == null) {
        androidx.compose.runtime.LaunchedEffect(Unit) { onBack() }
        return
    }
    val trashed = e.has("deletedAt") && !e.isNull("deletedAt")
    val type = e.optString("type", "login")
    var confirmDelete by remember { mutableStateOf(false) }
    var saving by remember { mutableStateOf<JSONObject?>(null) }

    val saveLauncher = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/octet-stream")) { uri ->
        com.mysecrets.app.MySecretsApp.endExternalFlow()
        val att = saving
        saving = null
        if (uri != null && att != null) {
            try {
                ctx.contentResolver.openOutputStream(uri)?.use { it.write(Base64.getDecoder().decode(att.optString("data"))) }
                toast(ctx, str(R.string.arquivo_salvo))
            } catch (ex: Exception) {
                toast(ctx, str(R.string.erro_ao_salvar, ex.message))
            }
        }
    }

    Scaffold(topBar = {
        TopAppBar(
            title = {},
            navigationIcon = { IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, str(R.string.voltar)) } },
            actions = {
                if (!trashed) {
                    IconButton(onClick = {
                        scope.launch {
                            val c = JSONObject(e.toString())
                            c.put("favorite", !e.optBoolean("favorite")).put("updatedAt", Vault.now())
                            Vault.upsert(c)
                        }
                    }) { Icon(if (e.optBoolean("favorite")) Icons.Default.Star else Icons.Default.StarBorder, str(R.string.favorito)) }
                    // Passkey não se edita: a chave fica só no cofre
                    if (type != "passkey") IconButton(onClick = onEdit) { Icon(Icons.Default.Edit, str(R.string.editar)) }
                    IconButton(onClick = { confirmDelete = true }) { Icon(Icons.Default.Delete, str(R.string.mover_para_a_lixeira)) }
                } else {
                    IconButton(onClick = { scope.launch { Vault.restore(id) } }) { Icon(Icons.Default.RestoreFromTrash, str(R.string.restaurar)) }
                    IconButton(onClick = { confirmDelete = true }) { Icon(Icons.Default.DeleteForever, str(R.string.excluir_definitivamente)) }
                }
            }
        )
    }) { pad ->
        Column(Modifier.padding(pad).verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(bottom = 6.dp)) {
                TypeTile(type, size = 56.dp)
                Spacer(Modifier.width(16.dp))
                Column(Modifier.weight(1f)) {
                    Text(entryTitle(e), style = MaterialTheme.typography.headlineSmall, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    Text(typeLabel(type), style = MaterialTheme.typography.bodyMedium, color = typeColor(type))
                }
            }
            if (trashed) ErrorBanner(str(R.string.esta_entrada_esta_na_lixeira))
            val url = e.optString("url")
            Field(str(R.string.site), url, extra = {
                IconButton(onClick = {
                    try { ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(if (url.contains("://")) url else "https://$url"))) } catch (_: Exception) {}
                }) { Icon(Icons.AutoMirrored.Filled.OpenInNew, str(R.string.abrir)) }
            })
            Field(str(R.string.usuario), e.optString("username"))
            if (type == "passkey") Text(str(R.string.passkey_chave_no_cofre), style = MaterialTheme.typography.bodySmall)
            Field(str(R.string.senha), e.optString("password"), secret = true)
            val linked = e.optString("linkedMfaId").takeIf { it.isNotEmpty() }?.let { Vault.find(it) }
            if (type == "login" && linked != null && linked.optString("mfaSecret").isNotBlank()) OtpCard(str(R.string.mfa, entryTitle(linked)), linked)
            if (type == "mfa" && e.optString("mfaSecret").isNotBlank()) OtpCard(str(R.string.codigo_mfa), e)
            if (type == "mfa") Field(str(R.string.segredo_mfa), e.optString("mfaSecret"), secret = true)
            Field("Token", e.optString("token"), secret = true)
            Field(str(R.string.tipo_do_token), e.optString("tokenType").takeIf { type == "token" } ?: "")
            Field(str(R.string.expira_em), e.optString("tokenExpires"))
            e.optJSONArray("customFields")?.let { arr ->
                for (i in 0 until arr.length()) {
                    val f = arr.optJSONObject(i) ?: continue
                    Field(f.optString("name"), f.optString("value"), secret = f.optString("type") == "password" || f.optString("type") == "hidden")
                }
            }
            if (type == "card") {
                Field(str(R.string.cartao_titular), e.optString("cardHolder"))
                Field(str(R.string.cartao_numero), com.mysecrets.app.vault.Card.format(e.optString("cardNumber")), secret = true, mono = true, copyValue = com.mysecrets.app.vault.Card.digits(e.optString("cardNumber")))
                Field(str(R.string.cartao_bandeira), com.mysecrets.app.vault.Card.BRANDS[e.optString("cardBrand")] ?: "")
                val validade = com.mysecrets.app.vault.Card.expiryLabel(e)
                Field(str(R.string.cartao_validade), if (validade.isNotEmpty() && com.mysecrets.app.vault.Card.expired(e)) str(R.string.cartao_vencido, validade) else validade, copyValue = validade)
                Field(str(R.string.cartao_cvv), e.optString("cardCvv"), secret = true, mono = true)
                Field(str(R.string.cartao_pin), e.optString("cardPin"), secret = true, mono = true)
            }
            Field(str(R.string.notas), e.optString("notes"))
            e.optJSONArray("attachments")?.let { arr ->
                for (i in 0 until arr.length()) {
                    val a = arr.optJSONObject(i) ?: continue
                    Surface(color = MaterialTheme.colorScheme.surfaceContainerLow, shape = MaterialTheme.shapes.medium, modifier = Modifier.fillMaxWidth()) {
                        Row(Modifier.padding(start = 16.dp, end = 4.dp, top = 10.dp, bottom = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                            Icon(Icons.Default.AttachFile, null, tint = MaterialTheme.colorScheme.onSurfaceVariant)
                            Spacer(Modifier.width(12.dp))
                            Column(Modifier.weight(1f)) {
                                Text(str(R.string.anexo), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                Text(a.optString("name"))
                                Text("${a.optLong("size") / 1024} KB", style = MaterialTheme.typography.labelSmall)
                            }
                            IconButton(onClick = { saving = a; com.mysecrets.app.MySecretsApp.beginExternalFlow(); saveLauncher.launch(a.optString("name", "anexo")) }) { Icon(Icons.Default.Download, str(R.string.salvar_arquivo)) }
                        }
                    }
                }
            }
            val tags = e.optJSONArray("tags")
            if (tags != null && tags.length() > 0) {
                FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    (0 until tags.length()).map { tags.optString(it) }.filter { it.isNotBlank() }.forEach { t ->
                        Surface(color = MaterialTheme.colorScheme.secondaryContainer, shape = CircleShape) {
                            Text("#$t", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSecondaryContainer,
                                modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp))
                        }
                    }
                }
            }
            val hist = e.optJSONArray("passwordHistory")?.length() ?: 0
            if (hist > 0) Text(str(R.string.senha_s_anterior_es_no_historico, hist), style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant)
            Text(str(R.string.atualizado_em, e.optString("updatedAt").take(16).replace('T', ' ')), style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }

    if (confirmDelete) {
        AlertDialog(
            onDismissRequest = { confirmDelete = false },
            title = { Text(if (trashed) str(R.string.excluir_definitivamente_2) else str(R.string.mover_para_a_lixeira_2)) },
            text = { Text(if (trashed) str(R.string.esta_acao_nao_pode_ser_desfeita) else str(R.string.voce_pode_restaurar_depois_pela_lixeira)) },
            confirmButton = {
                TextButton(onClick = {
                    confirmDelete = false
                    scope.launch { if (trashed) Vault.deleteForever(id) else Vault.moveToTrash(id) }
                    onBack()
                }) { Text(if (trashed) str(R.string.excluir) else str(R.string.mover)) }
            },
            dismissButton = { TextButton(onClick = { confirmDelete = false }) { Text(str(R.string.cancelar)) } }
        )
    }
}
