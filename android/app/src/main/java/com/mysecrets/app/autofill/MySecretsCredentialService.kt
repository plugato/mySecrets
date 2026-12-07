package com.mysecrets.app.autofill

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.graphics.drawable.Icon
import android.os.Build
import android.os.CancellationSignal
import android.os.OutcomeReceiver
import androidx.annotation.RequiresApi
import androidx.credentials.exceptions.ClearCredentialException
import androidx.credentials.exceptions.CreateCredentialException
import androidx.credentials.exceptions.CreateCredentialUnknownException
import androidx.credentials.exceptions.GetCredentialException
import androidx.credentials.exceptions.domerrors.SecurityError
import androidx.credentials.exceptions.publickeycredential.CreatePublicKeyCredentialDomException
import androidx.credentials.provider.Action
import androidx.credentials.provider.AuthenticationAction
import androidx.credentials.provider.BeginCreateCredentialRequest
import androidx.credentials.provider.BeginCreateCredentialResponse
import androidx.credentials.provider.BeginCreatePasswordCredentialRequest
import androidx.credentials.provider.BeginCreatePublicKeyCredentialRequest
import androidx.credentials.provider.BeginGetCredentialOption
import androidx.credentials.provider.BeginGetCredentialRequest
import androidx.credentials.provider.BeginGetCredentialResponse
import androidx.credentials.provider.BeginGetPasswordOption
import androidx.credentials.provider.BeginGetPublicKeyCredentialOption
import androidx.credentials.provider.CreateEntry
import androidx.credentials.provider.CredentialProviderService
import androidx.credentials.provider.PasswordCredentialEntry
import androidx.credentials.provider.ProviderClearCredentialStateRequest
import androidx.credentials.provider.PublicKeyCredentialEntry
import com.mysecrets.app.R
import com.mysecrets.app.vault.Vault

/**
 * Provedor do Gerenciador de credenciais (Android 14+). Muitos apps pedem a
 * senha pela janela do sistema (CredentialManager.getCredential) e não pelo
 * preenchimento automático: só aparecem nela os provedores ativados em
 * Configurações > Senhas, chaves de acesso e contas.
 *
 * Mesmo critério do preenchimento automático: o login é do app pelo pacote
 * gravado na entrada (androidPackages) ou confirmado pelo assetlinks.json do
 * site; só pelo nome do pacote, o usuário confirma antes. Sempre há o
 * "Procurar no MySecrets", que lembra o app depois da escolha.
 *
 * Navegador da lista de navegadores confiáveis (CmCaller): o sistema dá a
 * origem da página, e valem as senhas e passkeys do site.
 *
 * Passkeys: as mesmas do cofre do PC (Passkeys.kt). Para app nativo, só se o
 * site autorizar o app no assetlinks.json.
 */
@RequiresApi(Build.VERSION_CODES.UPSIDE_DOWN_CAKE)
class MySecretsCredentialService : CredentialProviderService() {

    override fun onBeginGetCredentialRequest(
        request: BeginGetCredentialRequest,
        cancellationSignal: CancellationSignal,
        callback: OutcomeReceiver<BeginGetCredentialResponse, GetCredentialException>
    ) {
        val info = request.callingAppInfo
        val options = request.beginGetCredentialOptions.filter { it is BeginGetPasswordOption || it is BeginGetPublicKeyCredentialOption }
        if (info == null || info.packageName == packageName || options.isEmpty()) {
            return callback.onResult(BeginGetCredentialResponse())
        }
        if (!Vault.isUnlocked) {
            // Cofre bloqueado: o sistema mostra "Desbloquear o MySecrets"; depois
            // da digital a tela devolve as entradas (AutofillActivity.finishCmUnlock)
            val pi = pendingIntent(this, AutofillActivity.MODE_CM_UNLOCK, info.packageName, null)
            return callback.onResult(
                BeginGetCredentialResponse.Builder()
                    .addAuthenticationAction(AuthenticationAction(getString(R.string.autofill_unlock), pi))
                    .build()
            )
        }
        val caller = CmCaller.of(this, info)
        if (needsNetwork(this, caller, options)) {
            // Pergunta aos sites (assetlinks.json) fora da thread principal
            Thread {
                checkSites(this, caller, options) { cancellationSignal.isCanceled }
                if (cancellationSignal.isCanceled) return@Thread
                try { callback.onResult(buildGetResponse(this, caller, options)) } catch (_: Exception) { }
            }.start()
            return
        }
        callback.onResult(buildGetResponse(this, caller, options))
    }

    override fun onBeginCreateCredentialRequest(
        request: BeginCreateCredentialRequest,
        cancellationSignal: CancellationSignal,
        callback: OutcomeReceiver<BeginCreateCredentialResponse, CreateCredentialException>
    ) {
        val info = request.callingAppInfo
        val pkg = info?.packageName
        if (info == null || pkg == null || pkg == packageName) {
            return callback.onError(CreateCredentialUnknownException("Pedido sem app"))
        }
        val mode = when (request) {
            is BeginCreatePasswordCredentialRequest -> AutofillActivity.MODE_CM_CREATE
            is BeginCreatePublicKeyCredentialRequest -> {
                // Página web: o rpId já pode ser conferido aqui. App nativo: a tela
                // confere o assetlinks.json (rede) antes de criar.
                val caller = CmCaller.of(this, info)
                if (caller.webOrigin != null) {
                    try {
                        caller.rpFor(this, Passkeys.parseCreate(request.requestJson).rpId, network = false)
                    } catch (e: Exception) {
                        return callback.onError(CreatePublicKeyCredentialDomException(SecurityError(), e.message))
                    }
                }
                AutofillActivity.MODE_CM_PASSKEY_CREATE
            }
            else -> return callback.onError(CreateCredentialUnknownException("Tipo não suportado"))
        }
        val pi = pendingIntent(this, mode, pkg, null)
        val entry = CreateEntry.Builder(getString(R.string.app_name), pi)
            .setIcon(Icon.createWithResource(this, R.mipmap.ic_launcher))
            .build()
        callback.onResult(BeginCreateCredentialResponse.Builder().addCreateEntry(entry).build())
    }

    override fun onClearCredentialStateRequest(
        request: ProviderClearCredentialStateRequest,
        cancellationSignal: CancellationSignal,
        callback: OutcomeReceiver<Void?, ClearCredentialException>
    ) {
        // Nada guardado por sessão: o app sai da conta e o cofre continua igual
        callback.onResult(null)
    }

    companion object {
        private var requestCode = 10_000

        fun pendingIntent(ctx: Context, mode: String, pkg: String, entryId: String?): PendingIntent {
            val i = Intent(ctx, AutofillActivity::class.java)
                .putExtra("mode", mode)
                .putExtra("pkg", pkg)
                .putExtra("entry", entryId)
            // MUTABLE: o sistema põe o pedido (e devolve a resposta) neste Intent
            return PendingIntent.getActivity(ctx, requestCode++, i, PendingIntent.FLAG_MUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        }

        private fun passkeyRpIds(caller: CmCaller, options: List<BeginGetCredentialOption>): List<String?> =
            options.filterIsInstance<BeginGetPublicKeyCredentialOption>().map { o ->
                try { Passkeys.parseGet(o.requestJson).rpId ?: caller.webHost } catch (_: Exception) { null }
            }

        /** Falta perguntar a algum site (assetlinks.json) antes de responder. */
        fun needsNetwork(ctx: Context, caller: CmCaller, options: List<BeginGetCredentialOption>): Boolean {
            val senhas = options.any { it is BeginGetPasswordOption } &&
                MySecretsAutofillService.pendingAssetLinks(ctx, caller.form()).isNotEmpty()
            return senhas || passkeyRpIds(caller, options).any { caller.needsNetwork(ctx, it) }
        }

        /** Consulta os sites (rede: nunca na thread principal); depois disso o cache responde. */
        fun checkSites(ctx: Context, caller: CmCaller, options: List<BeginGetCredentialOption>, canceled: () -> Boolean) {
            if (options.any { it is BeginGetPasswordOption }) {
                for (host in MySecretsAutofillService.pendingAssetLinks(ctx, caller.form())) {
                    if (canceled()) return
                    AssetLinks.check(ctx, host, caller.pkg)
                }
            }
            for (rp in passkeyRpIds(caller, options)) {
                if (canceled()) return
                if (caller.needsNetwork(ctx, rp)) try { caller.rpFor(ctx, rp, network = true) } catch (_: Exception) { }
            }
        }

        /** Logins do app ou do site, passkeys do site e "Procurar no MySecrets". */
        fun buildGetResponse(ctx: Context, caller: CmCaller, options: List<BeginGetCredentialOption>): BeginGetCredentialResponse {
            val b = BeginGetCredentialResponse.Builder()
            val senhas = options.filterIsInstance<BeginGetPasswordOption>()
            if (senhas.isNotEmpty()) addPasswords(ctx, b, caller, senhas)
            for (o in options.filterIsInstance<BeginGetPublicKeyCredentialOption>()) addPasskeys(ctx, b, caller, o)
            return b.build()
        }

        private fun addPasswords(ctx: Context, b: BeginGetCredentialResponse.Builder, caller: CmCaller, options: List<BeginGetPasswordOption>) {
            val pkg = caller.pkg
            val form = caller.form()
            val links = { host: String -> AssetLinks.cached(ctx, host, pkg) }
            val option = options.first()
            val allowed = options.flatMap { it.allowedUserIds }.toSet()
            Vault.entries.value
                .map { it to Structure.score(it, form, links) }
                .filter { it.second > 0 }
                .filter { allowed.isEmpty() || it.first.optString("username") in allowed }
                .sortedWith(compareByDescending<Pair<org.json.JSONObject, Int>> { it.second }.thenByDescending { it.first.optBoolean("favorite") })
                .take(8)
                .forEach { (e, score) ->
                    // Só pelo nome do pacote: a tela pede confirmação antes de entregar a senha
                    val mode = if (score == Structure.APP_UNVERIFIED) AutofillActivity.MODE_CM_CONFIRM else AutofillActivity.MODE_CM_GET
                    val pi = pendingIntent(ctx, mode, pkg, e.optString("id"))
                    val user = e.optString("username").ifBlank { com.mysecrets.app.ui.entryTitle(e) }
                    b.addCredentialEntry(
                        PasswordCredentialEntry.Builder(ctx, user, pi, option)
                            .setDisplayName(com.mysecrets.app.ui.entryTitle(e))
                            .setIcon(Icon.createWithResource(ctx, R.mipmap.ic_launcher))
                            .build()
                    )
                }
            // Procurar: num navegador sem a origem da página não há como saber o site
            val search = pendingIntent(ctx, AutofillActivity.MODE_CM_PICK, pkg, null)
            b.addAction(Action(ctx.getString(R.string.autofill_search), search, ctx.getString(R.string.app_name)))
        }

        private fun addPasskeys(ctx: Context, b: BeginGetCredentialResponse.Builder, caller: CmCaller, option: BeginGetPublicKeyCredentialOption) {
            val (rp, req) = try {
                val req = Passkeys.parseGet(option.requestJson)
                caller.rpFor(ctx, req.rpId, network = false) to req
            } catch (_: Exception) { return } // site que não autorizou o app, rpId de outra origem…
            Passkeys.matching(Vault.entries.value, rp, req.allow).take(8).forEach { e ->
                val pk = e.getJSONObject("passkey")
                val user = pk.optString("userName").ifBlank { pk.optString("userDisplayName").ifBlank { rp } }
                val pi = pendingIntent(ctx, AutofillActivity.MODE_CM_PASSKEY_GET, caller.pkg, e.optString("id"))
                b.addCredentialEntry(
                    PublicKeyCredentialEntry.Builder(ctx, user, pi, option)
                        .setDisplayName(com.mysecrets.app.ui.entryTitle(e))
                        .setIcon(Icon.createWithResource(ctx, R.mipmap.ic_launcher))
                        .build()
                )
            }
        }
    }
}
