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
import androidx.credentials.provider.Action
import androidx.credentials.provider.AuthenticationAction
import androidx.credentials.provider.BeginCreateCredentialRequest
import androidx.credentials.provider.BeginCreateCredentialResponse
import androidx.credentials.provider.BeginCreatePasswordCredentialRequest
import androidx.credentials.provider.BeginGetCredentialRequest
import androidx.credentials.provider.BeginGetCredentialResponse
import androidx.credentials.provider.BeginGetPasswordOption
import androidx.credentials.provider.CreateEntry
import androidx.credentials.provider.CredentialProviderService
import androidx.credentials.provider.PasswordCredentialEntry
import androidx.credentials.provider.ProviderClearCredentialStateRequest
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
 * Senhas só. Passkeys no celular ficam para depois.
 */
@RequiresApi(Build.VERSION_CODES.UPSIDE_DOWN_CAKE)
class MySecretsCredentialService : CredentialProviderService() {

    override fun onBeginGetCredentialRequest(
        request: BeginGetCredentialRequest,
        cancellationSignal: CancellationSignal,
        callback: OutcomeReceiver<BeginGetCredentialResponse, GetCredentialException>
    ) {
        val pkg = request.callingAppInfo?.packageName
        val passwordOptions = request.beginGetCredentialOptions.filterIsInstance<BeginGetPasswordOption>()
        if (pkg == null || pkg == packageName || passwordOptions.isEmpty()) {
            return callback.onResult(BeginGetCredentialResponse())
        }
        if (!Vault.isUnlocked) {
            // Cofre bloqueado: o sistema mostra "Desbloquear o MySecrets"; depois
            // da digital a tela devolve as entradas (AutofillActivity.finishUnlock)
            val pi = pendingIntent(this, AutofillActivity.MODE_CM_UNLOCK, pkg, null)
            return callback.onResult(
                BeginGetCredentialResponse.Builder()
                    .addAuthenticationAction(AuthenticationAction(getString(R.string.autofill_unlock), pi))
                    .build()
            )
        }
        val pendentes = MySecretsAutofillService.pendingAssetLinks(this, Structure.cmForm(pkg))
        if (pendentes.isNotEmpty()) {
            // Pergunta aos sites (assetlinks.json) fora da thread principal
            Thread {
                for (host in pendentes) {
                    if (cancellationSignal.isCanceled) return@Thread
                    AssetLinks.check(this, host, pkg)
                }
                if (cancellationSignal.isCanceled) return@Thread
                try { callback.onResult(buildGetResponse(this, pkg, passwordOptions)) } catch (_: Exception) { }
            }.start()
            return
        }
        callback.onResult(buildGetResponse(this, pkg, passwordOptions))
    }

    override fun onBeginCreateCredentialRequest(
        request: BeginCreateCredentialRequest,
        cancellationSignal: CancellationSignal,
        callback: OutcomeReceiver<BeginCreateCredentialResponse, CreateCredentialException>
    ) {
        val pkg = request.callingAppInfo?.packageName
        if (request !is BeginCreatePasswordCredentialRequest || pkg == null || pkg == packageName) {
            return callback.onError(CreateCredentialUnknownException("Só senhas"))
        }
        val pi = pendingIntent(this, AutofillActivity.MODE_CM_CREATE, pkg, null)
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

        /** Logins do app (como no preenchimento automático) + "Procurar no MySecrets". */
        fun buildGetResponse(ctx: Context, pkg: String, options: List<BeginGetPasswordOption>): BeginGetCredentialResponse {
            val form = Structure.cmForm(pkg)
            val links = { host: String -> AssetLinks.cached(ctx, host, pkg) }
            val option = options.first()
            val allowed = options.flatMap { it.allowedUserIds }.toSet()
            val b = BeginGetCredentialResponse.Builder()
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
            val search = pendingIntent(ctx, AutofillActivity.MODE_CM_PICK, pkg, null)
            b.addAction(Action(ctx.getString(R.string.autofill_search), search, ctx.getString(R.string.app_name)))
            return b.build()
        }
    }
}
