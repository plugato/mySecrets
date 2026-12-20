package com.mysecrets.app.ui

import com.mysecrets.app.R
import com.mysecrets.app.str
import android.content.Intent
import android.os.Bundle
import android.view.WindowManager
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CloudSync
import androidx.compose.material.icons.filled.Password
import androidx.compose.material.icons.filled.Shield
import androidx.compose.material.icons.outlined.Info
import androidx.compose.material3.Icon
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.fragment.app.FragmentActivity
import com.mysecrets.app.Settings
import com.mysecrets.app.crypto.Biometric
import com.mysecrets.app.crypto.Keys
import com.mysecrets.app.drive.DriveSync
import com.mysecrets.app.drive.GoogleAuth
import com.mysecrets.app.link.LinkServer
import com.mysecrets.app.link.PairFlow
import com.mysecrets.app.link.Pairings
import com.mysecrets.app.vault.Vault
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch

sealed class Screen {
    data object List : Screen()
    data class Detail(val id: String) : Screen()
    data class Edit(val id: String?) : Screen()
    data object Settings : Screen()
}

class MainActivity : FragmentActivity() {
    companion object {
        /** Só no build de debug: QR de pareamento injetado por intent (testes sem câmera). */
        var debugPairQr: String? = null
    }

    private fun takeDebugExtras(i: Intent?) {
        if (com.mysecrets.app.BuildConfig.DEBUG) i?.getStringExtra("debugPairQr")?.let { debugPairQr = it }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        takeDebugExtras(intent)
        // Bloqueia captura de tela e miniatura nos recentes (fora do build de debug)
        if (!com.mysecrets.app.BuildConfig.DEBUG) window.setFlags(WindowManager.LayoutParams.FLAG_SECURE, WindowManager.LayoutParams.FLAG_SECURE)
        setContent {
            MySecretsTheme {
                SyncSystemBars(this)
                Surface(Modifier.fillMaxSize()) { App(this) }
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent) // volta do login com Google: nada a fazer, a tela já está esperando
        takeDebugExtras(intent)
    }

    override fun onResume() {
        super.onResume()
        // Pedidos do PC pela internet que chegaram sem push (ou com o push perdido)
        com.mysecrets.app.link.Relay.refreshAsync(this)
    }
}

@Composable
fun App(activity: FragmentActivity) {
    val unlocked by Vault.unlocked.collectAsState()
    var hasVault by remember { mutableStateOf(Vault.exists()) }
    var screen by remember { mutableStateOf<Screen>(Screen.List) }
    var offerBio by remember { mutableStateOf(false) }

    LaunchedEffect(unlocked) { if (!unlocked) screen = Screen.List }

    WithOverlays(activity) {
        when {
            !unlocked && !hasVault -> SetupScreen(activity) { hasVault = Vault.exists() }
            !unlocked -> Column(
                Modifier.fillMaxSize().safeDrawingPadding().imePadding().verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.Center,
                horizontalAlignment = Alignment.CenterHorizontally
            ) {
                UnlockPanel(activity) {
                    offerBio = !bioUnlockEnabled() && !Settings.bioOfferDeclined && Biometric.available(activity)
                    DriveSync.schedule(300)
                }
                if (DriveSync.connected.not() && GoogleAuth.configured()) {
                    Hint(str(R.string.dica_em_configuracoes_voce_pode_entrar), Modifier.widthIn(max = 480.dp).padding(horizontal = 28.dp))
                }
            }
            else -> {
                BackHandler(enabled = screen != Screen.List) { screen = Screen.List }
                when (val s = screen) {
                    Screen.List -> ListScreen(onOpen = { screen = Screen.Detail(it) }, onNew = { screen = Screen.Edit(null) }, onSettings = { screen = Screen.Settings })
                    is Screen.Detail -> DetailScreen(s.id, onBack = { screen = Screen.List }, onEdit = { screen = Screen.Edit(s.id) })
                    is Screen.Edit -> EditScreen(activity, s.id, onDone = { id -> screen = if (id != null) Screen.Detail(id) else Screen.List })
                    Screen.Settings -> SettingsScreen(activity, onBack = { screen = Screen.List }, onWiped = { hasVault = false })
                }
            }
        }
    }

    // Fora do if: o diálogo some ao tocar em "Ativar" e o escopo não pode sair junto
    // (cancelaria o prompt da digital com "The coroutine scope left the composition").
    val bioScope = rememberCoroutineScope()
    if (offerBio && unlocked) {
        AlertDialog(
            onDismissRequest = { offerBio = false },
            title = { Text(str(R.string.desbloquear_com_a_digital)) },
            text = { Text(str(R.string.na_proxima_vez_voce_abre_o)) },
            confirmButton = {
                Button(onClick = {
                    offerBio = false
                    bioScope.launch {
                        try { enableBiometric(activity) } catch (e: Exception) { if (e !is Biometric.Cancelled) toast(activity, e.message ?: str(R.string.erro)) }
                    }
                }) { Text(str(R.string.ativar)) }
            },
            dismissButton = { TextButton(onClick = { offerBio = false; Settings.bioOfferDeclined = true }) { Text(str(R.string.agora_nao)) } }
        )
    }
}

/** Conteúdo + diálogo de aprovação do PC por cima de qualquer tela. */
@Composable
private fun WithOverlays(activity: FragmentActivity, content: @Composable () -> Unit) {
    content()
    PairFlowHost(activity)
    ApprovalDialog(activity)
}

/** Pareamento com o PC: confirmação com a digital e espera, em qualquer tela. */
@Composable
fun PairFlowHost(activity: FragmentActivity) {
    val st by PairFlow.state.collectAsState()
    val confirmed by LinkServer.confirmed.collectAsState()
    val last by LinkServer.lastEvent.collectAsState()
    when (val s = st) {
        is PairFlow.State.Scanned -> LaunchedEffect(s) {
            // Só pede com a tela visível (ao voltar de outro app ou de uma tela recriada)
            activity.lifecycle.currentStateFlow.first { it.isAtLeast(androidx.lifecycle.Lifecycle.State.RESUMED) }
            kotlinx.coroutines.delay(300)
            PairFlow.confirm(activity, s)
        }
        is PairFlow.State.Waiting -> {
            val done = confirmed == s.pairId
            AlertDialog(
                onDismissRequest = {},
                title = { Text(if (done) str(R.string.pareado) else str(R.string.quase_la)) },
                text = {
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text(if (done) str(R.string.pronto_na_tela_de_login_do, s.desktopName)
                        else str(R.string.aguardando_o_encontrar_este_celular_na, s.desktopName))
                        if (!done) {
                            Text(str(R.string.diag_este_celular, localIp() ?: str(R.string.diag_sem_wifi), str(if (LinkServer.listening) R.string.diag_escutando else R.string.diag_nao_escutando), com.mysecrets.app.link.LinkProtocol.PORT),
                                style = MaterialTheme.typography.bodySmall)
                            Text(str(R.string.diag_ultimo_contato, last ?: str(R.string.diag_nenhum_ainda)), style = MaterialTheme.typography.bodySmall)
                        }
                    }
                },
                confirmButton = { TextButton(onClick = {
                    // Pareado: já pede a notificação (aviso do PC com o app fechado)
                    if (done && com.mysecrets.app.Settings.pushEnabled && com.mysecrets.app.link.Push.available(activity)) {
                        com.mysecrets.app.link.Push.requestNotifications(activity)
                    }
                    PairFlow.dismiss()
                }) { Text(if (done) str(R.string.ok) else str(R.string.fechar)) } }
            )
        }
        is PairFlow.State.Error -> AlertDialog(
            onDismissRequest = { PairFlow.dismiss() },
            title = { Text(str(R.string.pareamento)) },
            text = { Text(s.message) },
            confirmButton = { TextButton(onClick = { PairFlow.dismiss() }) { Text(str(R.string.ok)) } }
        )
        PairFlow.State.Idle -> {}
    }
}

/** Primeiro uso: baixar o cofre do Google Drive ou criar um novo. */
@Composable
fun SetupScreen(activity: FragmentActivity, onReady: () -> Unit) {
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var msg by remember { mutableStateOf<String?>(null) }
    var creating by remember { mutableStateOf(!GoogleAuth.configured()) }
    var p1 by remember { mutableStateOf("") }
    var p2 by remember { mutableStateOf("") }

    Column(
        Modifier.fillMaxSize().safeDrawingPadding().imePadding().verticalScroll(rememberScrollState()).padding(horizontal = 28.dp, vertical = 24.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp, Alignment.CenterVertically),
        horizontalAlignment = Alignment.CenterHorizontally
    ) {
        BrandLogo(size = 96.dp)
        Spacer(Modifier.height(4.dp))
        Text("MySecrets", style = MaterialTheme.typography.headlineLarge)
        Text(str(R.string.senhas_mfa_e_notas_seguras_o), textAlign = TextAlign.Center,
            style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
        if (msg != null) Hint(msg!!)
        if (busy) {
            CircularProgressIndicator(Modifier.padding(24.dp))
            return@Column
        }
        if (GoogleAuth.configured() && !creating) {
            Spacer(Modifier.height(4.dp))
            Feature(Icons.Default.Shield, str(R.string.setup_f_cripto))
            Feature(Icons.Default.CloudSync, str(R.string.setup_f_sync))
            Feature(Icons.Default.Password, str(R.string.setup_f_fill))
            Spacer(Modifier.height(8.dp))
            Button(modifier = Modifier.fillMaxWidth().height(52.dp), onClick = {
                scope.launch {
                    busy = true
                    msg = null
                    try {
                        if (!DriveSync.connected) GoogleAuth.connect(activity)
                        val content = DriveSync.downloadExisting()
                        if (content != null) {
                            Vault.importEncrypted(content)
                            onReady()
                        } else {
                            msg = str(R.string.nenhum_cofre_encontrado_no_google_drive)
                            creating = true
                        }
                    } catch (e: Exception) {
                        msg = e.message
                    } finally {
                        busy = false
                    }
                }
            }) { Text(str(R.string.entrar_com_google_e_baixar_meu), textAlign = TextAlign.Center) }
            Text(str(R.string.use_a_mesma_conta_do_google),
                style = MaterialTheme.typography.bodySmall, textAlign = TextAlign.Center, color = MaterialTheme.colorScheme.onSurfaceVariant)
            OutlinedButton(modifier = Modifier.fillMaxWidth().height(52.dp), onClick = { creating = true }) { Text(str(R.string.criar_um_cofre_novo)) }
        } else {
            Surface(color = MaterialTheme.colorScheme.surfaceContainerLow, shape = MaterialTheme.shapes.large, modifier = Modifier.fillMaxWidth().widthIn(max = 480.dp)) {
                Column(Modifier.padding(20.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    Text(str(R.string.crie_uma_senha_mestra), style = MaterialTheme.typography.titleMedium)
                    PasswordField(p1, { p1 = it }, str(R.string.senha_mestra))
                    PasswordField(p2, { p2 = it }, str(R.string.confirme_a_senha_mestra))
                    Text(if (DriveSync.connected) str(R.string.use_a_mesma_senha_mestra_do) else str(R.string.minimo_de_8_caracteres),
                        style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    Button(modifier = Modifier.fillMaxWidth().height(52.dp), enabled = p1.length >= 8 && p1 == p2, onClick = {
                        scope.launch {
                            busy = true
                            try {
                                Vault.create(p1)
                                p1 = ""; p2 = ""
                                onReady()
                            } catch (e: Exception) {
                                msg = e.message
                            } finally {
                                busy = false
                            }
                        }
                    }) { Text(str(R.string.criar_cofre)) }
                }
            }
            if (GoogleAuth.configured()) TextButton(onClick = { creating = false }) { Text(str(R.string.voltar)) }
        }
    }
}

/** Uma vantagem do app na tela de primeiro uso. */
@Composable
private fun Feature(icon: ImageVector, text: String) {
    Row(Modifier.fillMaxWidth().widthIn(max = 480.dp), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(40.dp).clip(MaterialTheme.shapes.small).background(MaterialTheme.colorScheme.primaryContainer), contentAlignment = Alignment.Center) {
            Icon(icon, null, tint = MaterialTheme.colorScheme.onPrimaryContainer, modifier = Modifier.size(22.dp))
        }
        Spacer(Modifier.width(14.dp))
        Text(text, style = MaterialTheme.typography.bodyMedium)
    }
}

/** Aviso discreto com ícone de informação. */
@Composable
fun Hint(text: String, modifier: Modifier = Modifier) {
    Row(modifier.padding(vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        Icon(Icons.Outlined.Info, null, tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(18.dp))
        Spacer(Modifier.width(8.dp))
        Text(text, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}
