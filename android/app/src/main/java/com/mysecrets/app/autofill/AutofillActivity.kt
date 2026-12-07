package com.mysecrets.app.autofill

import com.mysecrets.app.R
import com.mysecrets.app.str
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.IntentSender
import android.os.Build
import android.os.Bundle
import android.service.autofill.FillResponse
import android.view.WindowManager
import android.view.autofill.AutofillId
import android.view.autofill.AutofillManager
import android.view.inputmethod.InlineSuggestionsRequest
import androidx.activity.compose.setContent
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Button
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.ListItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.fragment.app.FragmentActivity
import com.mysecrets.app.ui.MySecretsTheme
import com.mysecrets.app.ui.UnlockPanel
import com.mysecrets.app.ui.entryTitle
import com.mysecrets.app.vault.Vault
import kotlinx.coroutines.launch
import androidx.credentials.CreatePasswordRequest
import androidx.credentials.CreatePasswordResponse
import androidx.credentials.CreatePublicKeyCredentialRequest
import androidx.credentials.CreatePublicKeyCredentialResponse
import androidx.credentials.GetCredentialResponse
import androidx.credentials.GetPublicKeyCredentialOption
import androidx.credentials.PasswordCredential
import androidx.credentials.PublicKeyCredential
import androidx.credentials.exceptions.domerrors.DomError
import androidx.credentials.exceptions.domerrors.InvalidStateError
import androidx.credentials.exceptions.domerrors.NotAllowedError
import androidx.credentials.exceptions.domerrors.NotSupportedError
import androidx.credentials.exceptions.domerrors.SecurityError
import androidx.credentials.exceptions.domerrors.UnknownError
import androidx.credentials.exceptions.publickeycredential.CreatePublicKeyCredentialDomException
import androidx.credentials.exceptions.publickeycredential.GetPublicKeyCredentialDomException
import androidx.credentials.provider.BeginGetPasswordOption
import androidx.credentials.provider.BeginGetPublicKeyCredentialOption
import androidx.credentials.provider.CallingAppInfo
import androidx.credentials.provider.PendingIntentHandler
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import com.mysecrets.app.vault.Card
import org.json.JSONArray
import org.json.JSONObject

/**
 * Telas do preenchimento automático:
 *  - UNLOCK: desbloqueia e devolve as sugestões da tela;
 *  - PICK:   escolher qualquer entrada do cofre (busca); num app nativo,
 *            oferece lembrar o app na entrada escolhida;
 *  - SAVE:   salvar/atualizar o login que o usuário acabou de digitar;
 *  - SAVE_CARD: salvar o cartão digitado num formulário de pagamento;
 *  - CONFIRM: app que só casa com o site pelo nome do pacote (o site não
 *             confirma pelo assetlinks.json): o usuário decide antes de preencher.
 * E as do Gerenciador de credenciais (MySecretsCredentialService, "cm_"):
 * desbloquear, entregar a senha escolhida, confirmar, procurar e salvar;
 * entrar com passkey e criar passkey.
 */
class AutofillActivity : FragmentActivity() {

    data class PendingSave(val webDomain: String?, val packageName: String, val username: String, val password: String)
    data class PendingCard(val number: String, val holder: String, val expMonth: String, val expYear: String, val cvv: String)

    companion object {
        const val MODE_UNLOCK = "unlock"
        const val MODE_PICK = "pick"
        const val MODE_SAVE = "save"
        const val MODE_SAVE_CARD = "save_card"
        const val MODE_CONFIRM = "confirm"
        const val MODE_CM_UNLOCK = "cm_unlock"
        const val MODE_CM_GET = "cm_get"
        const val MODE_CM_CONFIRM = "cm_confirm"
        const val MODE_CM_PICK = "cm_pick"
        const val MODE_CM_CREATE = "cm_create"
        const val MODE_CM_PASSKEY_GET = "cm_passkey_get"
        const val MODE_CM_PASSKEY_CREATE = "cm_passkey_create"
        @Volatile var pendingSave: PendingSave? = null
        @Volatile var pendingCard: PendingCard? = null

        private var requestCode = 1

        // Formulário inteiro (com os campos de cartão) para depois do desbloqueio;
        // se o processo morrer no meio, sobra o que vai nos extras.
        private val forms = object : LinkedHashMap<Int, ParsedForm>() {
            override fun removeEldestEntry(eldest: MutableMap.MutableEntry<Int, ParsedForm>?) = size > 20
        }

        fun intentSender(ctx: Context, mode: String, form: ParsedForm, fillRequestId: Int, entryId: String? = null): IntentSender {
            val key = requestCode++
            synchronized(forms) { forms[key] = form }
            val i = Intent(ctx, AutofillActivity::class.java)
                .putExtra("formKey", key)
                .putExtra("mode", mode)
                .putExtra("pkg", form.packageName)
                .putExtra("web", form.webDomain)
                .putExtra("user", form.username)
                .putExtra("pass", form.password)
                .putExtra("otp", form.otp)
                .putExtra("entry", entryId)
            return PendingIntent.getActivity(ctx, key, i,
                PendingIntent.FLAG_CANCEL_CURRENT or PendingIntent.FLAG_MUTABLE).intentSender
        }
    }

    private lateinit var form: ParsedForm
    private var mode = MODE_PICK
    /** Pedido do Gerenciador de credenciais (resposta em PendingIntentHandler, não em dataset). */
    private val cm get() = mode.startsWith("cm_")
    /** Quem pediu pelo Gerenciador de credenciais (app, ou página num navegador confiável). */
    private var caller: CmCaller? = null

    @Suppress("DEPRECATION")
    private fun id(key: String): AutofillId? = intent.getParcelableExtra(key)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // Bloqueia captura de tela e miniatura nos recentes (fora do build de debug)
        if (!com.mysecrets.app.BuildConfig.DEBUG) window.setFlags(WindowManager.LayoutParams.FLAG_SECURE, WindowManager.LayoutParams.FLAG_SECURE)
        mode = intent.getStringExtra("mode") ?: MODE_PICK
        val pkg = intent.getStringExtra("pkg") ?: ""
        val cached = synchronized(forms) { forms[intent.getIntExtra("formKey", -1)] }
        if (cm) caller = callingAppInfo()?.let { CmCaller.of(this, it) }
        form = if (cm) caller?.form() ?: Structure.cmForm(pkg)
            else cached ?: ParsedForm(pkg, intent.getStringExtra("web"), id("user"), id("pass"), id("otp"), null, null)
        if (mode == MODE_CM_CREATE && !loadCreateRequest()) { finish(); return }
        if (mode == MODE_CM_PASSKEY_CREATE && caller == null) { finish(); return }

        setContent {
            MySecretsTheme {
                Surface(Modifier.fillMaxSize().safeDrawingPadding().imePadding()) {
                    val unlocked by Vault.unlocked.collectAsState()
                    if (!unlocked) {
                        Column(Modifier.fillMaxSize(), verticalArrangement = Arrangement.Center) {
                            UnlockPanel(this@AutofillActivity) {
                                if (mode == MODE_UNLOCK) finishUnlock()
                                if (mode == MODE_CM_UNLOCK) finishCmUnlock()
                            }
                        }
                    } else when (mode) {
                        MODE_UNLOCK -> androidx.compose.runtime.LaunchedEffect(Unit) { finishUnlock() }
                        MODE_CM_UNLOCK -> androidx.compose.runtime.LaunchedEffect(Unit) { finishCmUnlock() }
                        MODE_SAVE, MODE_CM_CREATE -> SaveScreen()
                        MODE_SAVE_CARD -> SaveCardScreen()
                        MODE_CONFIRM, MODE_CM_CONFIRM -> ConfirmScreen(intent.getStringExtra("entry")?.let { Vault.find(it) })
                        MODE_CM_GET -> CmGet()
                        MODE_CM_PASSKEY_GET -> PasskeyGet()
                        MODE_CM_PASSKEY_CREATE -> PasskeyCreateScreen()
                        else -> PickScreen()
                    }
                }
            }
        }
    }

    private var finished = false

    private fun finishUnlock() {
        if (finished) return
        finished = true
        val specs = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            @Suppress("DEPRECATION")
            intent.getParcelableExtra<InlineSuggestionsRequest>(AutofillManager.EXTRA_INLINE_SUGGESTIONS_REQUEST)
        } else null
        val inlineSpecs = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) specs?.inlinePresentationSpecs ?: emptyList() else emptyList()
        val max = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) specs?.maxSuggestionCount ?: 0 else 0
        val response = FillResponse.Builder()
        MySecretsAutofillService.buildDatasets(this, form, inlineSpecs, max).forEach { response.addDataset(it) }
        setResult(RESULT_OK, Intent().putExtra(AutofillManager.EXTRA_AUTHENTICATION_RESULT, response.build()))
        finish()
    }

    /** Entrega o login escolhido: ao campo (preenchimento automático) ou ao app (Gerenciador de credenciais). */
    private fun pick(e: JSONObject) {
        if (cm) {
            val user = e.optString("username")
            val pass = e.optString("password")
            if (pass.isEmpty()) { finish(); return }
            val r = Intent()
            PendingIntentHandler.setGetCredentialResponse(r, GetCredentialResponse(PasswordCredential(user.ifEmpty { entryTitle(e) }, pass)))
            setResult(RESULT_OK, r)
            finish()
            return
        }
        val ds = MySecretsAutofillService.dataset(this, form, e, entryTitle(e), e.optString("username"), null)
        setResult(RESULT_OK, Intent().putExtra(AutofillManager.EXTRA_AUTHENTICATION_RESULT, ds))
        finish()
    }

    /** App nativo que ainda não está ligado à entrada pelo pacote nem pelo site. */
    private fun needsConfirm(e: JSONObject): Boolean {
        // Navegador: nunca "lembrar o app" (a entrada valeria para qualquer site nele)
        if (form.webTrusted || form.packageName in Structure.BROWSERS) return false
        val s = Structure.score(e, form) { host -> AssetLinks.cached(this, host, form.packageName) }
        return s != 100 && s != Structure.APP_VERIFIED
    }

    /** Entrada escolhida na janela do sistema: confere de novo se ela é deste app. */
    @androidx.compose.runtime.Composable
    private fun CmGet() {
        val e = intent.getStringExtra("entry")?.let { Vault.find(it) }
        val score = e?.let { Structure.score(it, form) { host -> AssetLinks.cached(this, host, form.packageName) } } ?: 0
        when {
            e == null || score == 0 -> androidx.compose.runtime.LaunchedEffect(Unit) { finish() }
            score == Structure.APP_UNVERIFIED -> ConfirmScreen(e)
            else -> androidx.compose.runtime.LaunchedEffect(Unit) { pick(e) }
        }
    }

    @androidx.compose.runtime.Composable
    private fun ConfirmScreen(e: JSONObject?, onBack: (() -> Unit)? = null) {
        if (e == null) { androidx.compose.runtime.LaunchedEffect(Unit) { finish() }; return }
        val scope = rememberCoroutineScope()
        val site = Structure.hostOf(e.optString("url")) ?: entryTitle(e)
        Column(Modifier.fillMaxSize().padding(24.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(str(R.string.autofill_confirm_title, site), style = MaterialTheme.typography.headlineSmall)
            Text(str(R.string.autofill_confirm_body, appName(form.packageName), form.packageName))
            if (e.optString("username").isNotBlank()) Text(str(R.string.usuario_2, e.optString("username")))
            Button(onClick = { pick(e) }, modifier = Modifier.fillMaxWidth()) { Text(str(R.string.autofill_fill)) }
            Button(onClick = {
                scope.launch {
                    rememberApp(e, form.packageName)
                    pick(Vault.find(e.optString("id")) ?: e)
                }
            }, modifier = Modifier.fillMaxWidth()) { Text(str(R.string.autofill_fill_remember)) }
            TextButton(onClick = { onBack?.invoke() ?: finish() }) { Text(str(R.string.cancelar)) }
        }
    }

    /** Liga o app à entrada: nas próximas vezes preenche direto (como um login salvo pelo app). */
    private suspend fun rememberApp(e: JSONObject, pkg: String) {
        val c = JSONObject(e.toString())
        val pkgs = c.optJSONArray("androidPackages") ?: JSONArray()
        if ((0 until pkgs.length()).none { pkgs.optString(it) == pkg }) pkgs.put(pkg)
        c.put("androidPackages", pkgs).put("updatedAt", Vault.now())
        Vault.upsert(c)
    }

    @androidx.compose.runtime.Composable
    private fun PickScreen() {
        var chosen by remember { mutableStateOf<JSONObject?>(null) }
        chosen?.let { e -> ConfirmScreen(e) { chosen = null }; return }
        val all by Vault.entries.collectAsState()
        var q by remember { mutableStateOf(form.webDomain?.let { (Structure.registrableDomain(it) ?: it).substringBefore('.') } ?: "") }
        val list = all.filter { it.optString("type", "login") == "login" && !it.has("deletedAt") }
            .filter { e ->
                q.isBlank() || listOf(e.optString("title"), e.optString("url"), e.optString("username")).any { it.contains(q, true) }
            }
            .sortedBy { entryTitle(it).lowercase() }
        Column(Modifier.fillMaxSize()) {
            OutlinedTextField(q, { q = it }, label = { Text(str(R.string.procurar_login)) }, singleLine = true,
                modifier = Modifier.fillMaxWidth().padding(16.dp))
            LazyColumn(Modifier.weight(1f)) {
                items(list, key = { it.optString("id") }) { e ->
                    ListItem(
                        headlineContent = { Text(entryTitle(e)) },
                        supportingContent = { Text(e.optString("username")) },
                        modifier = Modifier.clickable { if (needsConfirm(e)) chosen = e else pick(e) }
                    )
                    HorizontalDivider()
                }
            }
            TextButton(onClick = { finish() }, modifier = Modifier.padding(8.dp)) { Text(str(R.string.cancelar)) }
        }
    }

    @androidx.compose.runtime.Composable
    private fun SaveScreen() {
        val p = pendingSave
        if (p == null) { androidx.compose.runtime.LaunchedEffect(Unit) { finish() }; return }
        val scope = rememberCoroutineScope()
        val host = p.webDomain?.removePrefix("www.")
        val entries by Vault.entries.collectAsState()
        val doUsuario = entries.filter { e ->
            !e.has("deletedAt") && e.optString("type", "login") == "login" &&
                Structure.score(e, form.copyFor(p)) > 0 && e.optString("username").equals(p.username, true)
        }
        // Cofre estava bloqueado no pedido de salvar: a senha pode já estar salva
        if (doUsuario.any { it.optString("password") == p.password }) {
            androidx.compose.runtime.LaunchedEffect(Unit) {
                pendingSave = null
                if (cm) {
                    val r = Intent()
                    PendingIntentHandler.setCreateCredentialResponse(r, CreatePasswordResponse())
                    setResult(RESULT_OK, r)
                }
                finish()
            }
            return
        }
        val existing = doUsuario.firstOrNull()
        Column(Modifier.fillMaxSize().padding(24.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(if (existing != null) str(R.string.atualizar_senha_no_mysecrets) else str(R.string.salvar_login_no_mysecrets), style = MaterialTheme.typography.headlineSmall)
            Text(host ?: p.packageName)
            if (p.username.isNotBlank()) Text(str(R.string.usuario_2, p.username))
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                TextButton(onClick = { pendingSave = null; finish() }) { Text(str(R.string.agora_nao)) }
                Button(onClick = {
                    scope.launch {
                        save(p, existing)
                        pendingSave = null
                        if (cm) {
                            val r = Intent()
                            PendingIntentHandler.setCreateCredentialResponse(r, CreatePasswordResponse())
                            setResult(RESULT_OK, r)
                        }
                        finish()
                    }
                }) { Text(if (existing != null) str(R.string.atualizar) else str(R.string.salvar)) }
            }
        }
    }

    private fun ParsedForm.copyFor(p: PendingSave) = ParsedForm(p.packageName, p.webDomain, username, password, otp, null, null, webTrusted = webTrusted)

    /** Mesmo formato do "salvar login" da extensão (saveLoginFromExtension no desktop). */
    private suspend fun save(p: PendingSave, existing: JSONObject?) {
        val now = Vault.now()
        if (existing != null) {
            val e = JSONObject(existing.toString())
            val old = e.optString("password")
            if (old.isNotEmpty() && old != p.password) {
                val hist = e.optJSONArray("passwordHistory") ?: JSONArray()
                hist.put(JSONObject().put("password", old).put("changedAt", now))
                val trimmed = JSONArray()
                for (i in maxOf(0, hist.length() - 10) until hist.length()) trimmed.put(hist.get(i))
                e.put("passwordHistory", trimmed)
            }
            e.put("password", p.password).put("updatedAt", now)
            Vault.upsert(e)
            return
        }
        val host = p.webDomain?.removePrefix("www.")
        val e = JSONObject()
            .put("id", Vault.newId())
            .put("type", "login")
            .put("title", host ?: appName(p.packageName))
            .put("url", if (host != null) "https://$host" else "")
            .put("username", p.username)
            .put("password", p.password)
            .put("notes", "")
            .put("tags", JSONArray().put("android"))
            .put("favorite", false)
            .put("createdAt", now)
            .put("updatedAt", now)
        if (host == null) e.put("androidPackages", JSONArray().put(p.packageName))
        Vault.upsert(e)
    }

    private fun callingAppInfo(): CallingAppInfo? = when (mode) {
        MODE_CM_UNLOCK -> PendingIntentHandler.retrieveBeginGetCredentialRequest(intent)?.callingAppInfo
        MODE_CM_CREATE, MODE_CM_PASSKEY_CREATE -> PendingIntentHandler.retrieveProviderCreateCredentialRequest(intent)?.callingAppInfo
        else -> PendingIntentHandler.retrieveProviderGetCredentialRequest(intent)?.callingAppInfo
    }

    /** Depois da digital: as senhas e passkeys deste app (ou site) para a janela do sistema. */
    private fun finishCmUnlock() {
        if (finished) return
        finished = true
        val req = PendingIntentHandler.retrieveBeginGetCredentialRequest(intent)
        val options = req?.beginGetCredentialOptions?.filter { it is BeginGetPasswordOption || it is BeginGetPublicKeyCredentialOption }.orEmpty()
        val c = caller
        if (options.isEmpty() || c == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.UPSIDE_DOWN_CAKE) { finish(); return }
        // Pode precisar perguntar ao site (assetlinks.json): fora da thread principal
        Thread {
            MySecretsCredentialService.checkSites(this, c, options) { isFinishing }
            val r = Intent()
            PendingIntentHandler.setBeginGetCredentialResponse(r, MySecretsCredentialService.buildGetResponse(this, c, options))
            runOnUiThread { setResult(RESULT_OK, r); finish() }
        }.start()
    }

    /** "Salvar senha" de um app pelo Gerenciador de credenciais. */
    private fun loadCreateRequest(): Boolean {
        val req = PendingIntentHandler.retrieveProviderCreateCredentialRequest(intent) ?: return false
        val pw = req.callingRequest as? CreatePasswordRequest ?: return false
        if (pw.password.isEmpty()) return false
        // Página num navegador confiável: o login é do site, não do navegador
        pendingSave = PendingSave(caller?.webHost, req.callingAppInfo.packageName, pw.id, pw.password)
        return true
    }

    @androidx.compose.runtime.Composable
    private fun SaveCardScreen() {
        val p = pendingCard
        val entries by Vault.entries.collectAsState()
        if (p == null || entries.any { !it.has("deletedAt") && it.optString("type") == "card" && Card.digits(it.optString("cardNumber")) == p.number }) {
            androidx.compose.runtime.LaunchedEffect(Unit) { pendingCard = null; finish() }
            return
        }
        val scope = rememberCoroutineScope()
        val marca = Card.BRANDS[Card.brand(p.number)]
        Column(Modifier.fillMaxSize().padding(24.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(str(R.string.salvar_cartao_no_mysecrets), style = MaterialTheme.typography.headlineSmall)
            Text(listOfNotNull(marca, Card.mask(p.number)).joinToString(" "))
            if (p.holder.isNotBlank()) Text(p.holder)
            if (p.expMonth.isNotEmpty() && p.expYear.isNotEmpty()) Text(str(R.string.cartao_validade) + ": " + p.expMonth + "/" + p.expYear.takeLast(2))
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                TextButton(onClick = { pendingCard = null; finish() }) { Text(str(R.string.agora_nao)) }
                Button(onClick = {
                    scope.launch {
                        saveCard(p)
                        pendingCard = null
                        finish()
                    }
                }) { Text(str(R.string.salvar)) }
            }
        }
    }

    private suspend fun saveCard(p: PendingCard) {
        val now = Vault.now()
        val marca = Card.brand(p.number)
        val e = JSONObject()
            .put("id", Vault.newId())
            .put("type", "card")
            .put("title", listOfNotNull(Card.BRANDS[marca] ?: str(R.string.cartao), Card.mask(p.number)).joinToString(" "))
            .put("url", "")
            .put("username", "")
            .put("password", "")
            .put("cardHolder", p.holder)
            .put("cardNumber", p.number)
            .put("cardBrand", marca)
            .put("cardExpMonth", p.expMonth)
            .put("cardExpYear", p.expYear)
            .put("cardCvv", p.cvv)
            .put("cardPin", "")
            .put("notes", "")
            .put("tags", JSONArray().put("android"))
            .put("favorite", false)
            .put("createdAt", now)
            .put("updatedAt", now)
        Vault.upsert(e)
    }

    // ===== Passkeys (Gerenciador de credenciais) =====

    private fun domError(e: Exception): DomError = when ((e as? Passkeys.PasskeyError)?.domName) {
        "InvalidStateError" -> InvalidStateError()
        "NotAllowedError" -> NotAllowedError()
        "SecurityError" -> SecurityError()
        "NotSupportedError" -> NotSupportedError()
        else -> UnknownError()
    }

    /** Passkey escolhida na janela do sistema: confere o site de novo e assina. */
    @androidx.compose.runtime.Composable
    private fun PasskeyGet() {
        androidx.compose.runtime.LaunchedEffect(Unit) {
            val r = Intent()
            try {
                val json = withContext(Dispatchers.IO) { signPasskey() }
                PendingIntentHandler.setGetCredentialResponse(r, GetCredentialResponse(PublicKeyCredential(json)))
            } catch (e: Exception) {
                PendingIntentHandler.setGetCredentialException(r, GetPublicKeyCredentialDomException(domError(e), e.message))
            }
            setResult(RESULT_OK, r)
            finish()
        }
    }

    private fun signPasskey(): String {
        val req = PendingIntentHandler.retrieveProviderGetCredentialRequest(intent)
            ?: throw Passkeys.PasskeyError("NotAllowedError", "pedido ausente")
        val option = req.credentialOptions.filterIsInstance<GetPublicKeyCredentialOption>().firstOrNull()
            ?: throw Passkeys.PasskeyError("NotAllowedError", "pedido sem passkey")
        val c = caller ?: throw Passkeys.PasskeyError("NotAllowedError", "app desconhecido")
        val parsed = Passkeys.parseGet(option.requestJson)
        val rp = c.rpFor(this, parsed.rpId, network = true)
        val e = intent.getStringExtra("entry")?.let { Vault.find(it) }
        val pk = e?.let { Passkeys.matching(listOf(it), rp, parsed.allow).firstOrNull() }?.optJSONObject("passkey")
            ?: throw Passkeys.PasskeyError("NotAllowedError", "passkey não encontrada")
        return Passkeys.get(pk, rp, parsed.challenge, c.origin!!, c.nativePackage, option.clientDataHash)
    }

    private class PasskeyAsk(val rp: String, val req: Passkeys.CreateRequest)

    /** Criar passkey: confere o site, mostra site e conta, e só cria se o usuário aceitar. */
    @androidx.compose.runtime.Composable
    private fun PasskeyCreateScreen() {
        val scope = rememberCoroutineScope()
        var ask by remember { mutableStateOf<PasskeyAsk?>(null) }
        var busy by remember { mutableStateOf(false) }
        androidx.compose.runtime.LaunchedEffect(Unit) {
            try {
                ask = withContext(Dispatchers.IO) { loadPasskeyCreate() }
            } catch (e: Exception) {
                failCreate(e)
            }
        }
        val a = ask ?: return
        val c = caller ?: return
        val conta = a.req.userName.ifBlank { a.req.displayName }
        Column(Modifier.fillMaxSize().padding(24.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(str(R.string.passkey_criar_titulo), style = MaterialTheme.typography.headlineSmall)
            Text(str(R.string.passkey_site, a.rp))
            if (conta.isNotBlank()) Text(str(R.string.usuario_2, conta))
            if (c.webOrigin == null) Text(str(R.string.passkey_pelo_app, appName(c.pkg)))
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                TextButton(onClick = { finish() }) { Text(str(R.string.cancelar)) }
                Button(enabled = !busy, onClick = {
                    busy = true
                    scope.launch {
                        try {
                            val created = Passkeys.create(a.rp, a.req, c.origin!!, c.nativePackage)
                            Vault.upsert(Passkeys.entry(Vault.newId(), Vault.now(), created.passkey))
                            val r = Intent()
                            PendingIntentHandler.setCreateCredentialResponse(r, CreatePublicKeyCredentialResponse(created.responseJson))
                            setResult(RESULT_OK, r)
                            finish()
                        } catch (e: Exception) {
                            failCreate(e)
                        }
                    }
                }) { Text(str(R.string.passkey_criar)) }
            }
        }
    }

    private fun loadPasskeyCreate(): PasskeyAsk {
        val req = PendingIntentHandler.retrieveProviderCreateCredentialRequest(intent)
            ?: throw Passkeys.PasskeyError("NotAllowedError", "pedido ausente")
        val pk = req.callingRequest as? CreatePublicKeyCredentialRequest
            ?: throw Passkeys.PasskeyError("NotSupportedError", "pedido sem passkey")
        val c = caller ?: throw Passkeys.PasskeyError("NotAllowedError", "app desconhecido")
        val parsed = Passkeys.parseCreate(pk.requestJson)
        val rp = c.rpFor(this, parsed.rpId, network = true)
        // O site pediu para não criar de novo uma passkey que já existe
        if (Passkeys.matching(Vault.entries.value, rp, parsed.exclude).isNotEmpty() && parsed.exclude.isNotEmpty()) {
            throw Passkeys.PasskeyError("InvalidStateError", getString(R.string.passkey_ja_existe))
        }
        if (!parsed.es256) throw Passkeys.PasskeyError("NotSupportedError", "O site não aceita chaves ES256")
        return PasskeyAsk(rp, parsed)
    }

    private fun failCreate(e: Exception) {
        val r = Intent()
        PendingIntentHandler.setCreateCredentialException(r, CreatePublicKeyCredentialDomException(domError(e), e.message))
        setResult(RESULT_OK, r)
        finish()
    }

    private fun appName(pkg: String) = try {
        packageManager.getApplicationLabel(packageManager.getApplicationInfo(pkg, 0)).toString()
    } catch (_: Exception) { pkg }
}
