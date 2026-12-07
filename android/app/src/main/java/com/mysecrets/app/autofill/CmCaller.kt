package com.mysecrets.app.autofill

import android.content.Context
import androidx.credentials.provider.CallingAppInfo
import com.mysecrets.app.R
import java.net.URI

/**
 * Quem pediu pelo Gerenciador de credenciais:
 *  - navegador da lista de navegadores confiáveis (res/raw/privileged_browsers.json,
 *    a lista que o Google publica para gerenciadores de senha): o sistema dá a
 *    origem da página, e as senhas e passkeys são as do site;
 *  - qualquer outro app: vale o pacote, e para passkey o site precisa autorizar
 *    o app no assetlinks.json (pacote + certificado), como no Google Password Manager.
 */
class CmCaller(val pkg: String, val webOrigin: String?, private val appOrigin: String?) {

    val webHost: String? get() = webOrigin?.let { o -> try { URI(o).host?.lowercase()?.removePrefix("www.") } catch (_: Exception) { null } }

    fun form() = Structure.cmForm(pkg, webHost)

    /** O que vai no clientDataJSON: a origem da página ou a do app ("android:apk-key-hash:…"). */
    val origin: String? get() = webOrigin ?: appOrigin

    /** Pacote no clientDataJSON: só de app nativo. */
    val nativePackage: String? get() = if (webOrigin == null) pkg else null

    /**
     * rpId que esta origem pode usar. [network]: pode consultar o
     * assetlinks.json do site (nunca na thread principal); sem ela, só o cache.
     */
    fun rpFor(ctx: Context, rpId: String?, network: Boolean): String {
        if (webOrigin != null) return Passkeys.checkRpId(webOrigin, rpId)
        if (appOrigin == null) throw Passkeys.PasskeyError("SecurityError", "app sem certificado único")
        val rp = Passkeys.checkRegistrable(rpId ?: throw Passkeys.PasskeyError("SecurityError", "rpId ausente"))
        val st = if (network) AssetLinks.check(ctx, rp, pkg) else AssetLinks.cached(ctx, rp, pkg)
        if (st != AssetLinks.Status.VERIFIED) throw Passkeys.PasskeyError("SecurityError", ctx.getString(R.string.passkey_app_nao_autorizado, rp))
        return rp
    }

    /** O app ainda não foi conferido no site (precisa de rede antes de responder). */
    fun needsNetwork(ctx: Context, rpId: String?): Boolean =
        webOrigin == null && appOrigin != null && rpId != null && !AssetLinks.isCached(ctx, rpId, pkg)

    companion object {
        @Volatile private var allowlist: String? = null

        private fun allowlist(ctx: Context): String = allowlist
            ?: ctx.resources.openRawResource(R.raw.privileged_browsers).bufferedReader().use { it.readText() }.also { allowlist = it }

        fun of(ctx: Context, info: CallingAppInfo): CmCaller {
            // getOrigin só devolve algo para navegador da lista (pacote + certificado conferidos pelo sistema)
            val web = try { info.getOrigin(allowlist(ctx))?.trimEnd('/')?.ifEmpty { null } } catch (_: Exception) { null }
            val signers = try { info.signingInfoCompat.apkContentsSigners } catch (_: Exception) { emptyList() }
            // Vários certificados: não há uma origem única para o app
            val app = signers.singleOrNull()?.let { Passkeys.appOrigin(it.toByteArray()) }
            return CmCaller(info.packageName, web, app)
        }
    }
}
