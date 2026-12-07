package com.mysecrets.app.autofill

import android.app.assist.AssistStructure
import android.text.InputType
import android.view.View
import android.view.autofill.AutofillId
import org.json.JSONObject
import com.mysecrets.app.vault.Card
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import java.net.URI

/** Um campo de cartão: id, tipo do valor (texto, data, lista) e o que ajuda a formatar. */
class CardField(
    val id: AutofillId,
    val type: Int,
    val options: List<String> = emptyList(),
    val maxLength: Int = 0,
    val hint: String = "",
    val value: String? = null,
    val dateValue: Long? = null
)

/** Campos de cartão de crédito de uma tela. */
class CardForm(
    val number: CardField?,
    val holder: CardField?,
    val exp: CardField?,
    val expMonth: CardField?,
    val expYear: CardField?,
    val cvv: CardField?
) {
    val fields: List<CardField> get() = listOfNotNull(number, holder, exp, expMonth, expYear, cvv)
    val ids: List<AutofillId> get() = fields.map { it.id }
}

/** O que interessa de uma tela para preencher: campos e de onde ela é. */
class ParsedForm(
    val packageName: String,
    val webDomain: String?,
    val username: AutofillId?,
    val password: AutofillId?,
    val otp: AutofillId?,
    val usernameValue: String?,
    val passwordValue: String?,
    /** Campos de cartão (número ou CVV presentes), ou null. */
    val card: CardForm? = null,
    /** O campo em foco é de cartão: sugere cartões em vez de logins. */
    val cardFocused: Boolean = false,
    /** webDomain confirmado pelo sistema (navegador da lista do Gerenciador de credenciais). */
    val webTrusted: Boolean = false
) {
    val loginIds: List<AutofillId> get() = listOfNotNull(username, password, otp)
    val ids: List<AutofillId> get() = loginIds + (card?.ids ?: emptyList())
    val isEmpty get() = username == null && password == null && otp == null && card == null
    /** Mostrar cartões: o foco está num campo de cartão, ou a tela só tem cartão. */
    val wantsCards get() = card != null && (cardFocused || loginIds.isEmpty())
}

object Structure {
    private val PASS = Regex("pass|senha|pwd|contrase|mot de passe|kennwort", RegexOption.IGNORE_CASE)
    private val USER = Regex("user|email|e-mail|login|usu[aá]rio|account|conta|cpf|phone|celular|identifier|nome de", RegexOption.IGNORE_CASE)
    private val OTP = Regex("otp|one.?time|2fa|totp|verification|verifica|c[oó]digo|token|mfa|authenticator", RegexOption.IGNORE_CASE)
    private val SKIP = Regex("search|pesquis|busca|captcha|coupon|cupom", RegexOption.IGNORE_CASE)

    private class Field(val id: AutofillId, val kind: String?, val value: String?, val node: AssistStructure.ViewNode)

    private val CARD_KINDS = setOf("cc-number", "cc-name", "cc-exp", "cc-exp-month", "cc-exp-year", "cc-csc")
    private val CARD_EXP_KINDS = setOf("cc-exp", "cc-exp-month", "cc-exp-year")

    fun parse(structure: AssistStructure): ParsedForm {
        var webDomain: String? = null
        val fields = mutableListOf<Field>()
        var focused: AutofillId? = null

        fun visit(n: AssistStructure.ViewNode) {
            if (webDomain == null && !n.webDomain.isNullOrBlank()) webDomain = n.webDomain
            val id = n.autofillId
            if (id != null && n.visibility == View.VISIBLE) {
                if (n.isFocused) focused = id
                when (n.autofillType) {
                    View.AUTOFILL_TYPE_TEXT -> fields += Field(id, classify(n), realValue(n), n)
                    // Validade em data ou lista (spinner): só como campo de cartão
                    View.AUTOFILL_TYPE_DATE, View.AUTOFILL_TYPE_LIST ->
                        classify(n)?.takeIf { it in CARD_EXP_KINDS }?.let { fields += Field(id, it, null, n) }
                }
            }
            for (i in 0 until n.childCount) visit(n.getChildAt(i))
        }
        for (i in 0 until structure.windowNodeCount) visit(structure.getWindowNodeAt(i).rootViewNode)

        val pass = fields.firstOrNull { it.kind == "password" }
        var user = fields.firstOrNull { it.kind == "username" }
        // Sem campo de usuário identificado: o campo de texto logo antes da senha
        if (user == null && pass != null) {
            val idx = fields.indexOf(pass)
            user = fields.subList(0, idx).lastOrNull { it.kind == null }
        }
        val otp = fields.firstOrNull { it.kind == "otp" }

        fun card(kind: String) = fields.firstOrNull { it.kind == kind }?.let { cardField(it) }
        val number = card("cc-number")
        val cvv = card("cc-csc")
        val cardForm = if (number != null || cvv != null) {
            CardForm(number, card("cc-name"), card("cc-exp"), card("cc-exp-month"), card("cc-exp-year"), cvv)
        } else null
        val cardFocused = cardForm != null && focused != null && cardForm.ids.contains(focused)
        return ParsedForm(structure.activityComponent.packageName, webDomain?.lowercase(), user?.id, pass?.id, otp?.id,
            user?.value, pass?.value, cardForm, cardFocused)
    }

    private fun cardField(f: Field): CardField {
        val n = f.node
        val attrs = n.htmlInfo?.attributes?.associate { it.first.lowercase() to (it.second ?: "") } ?: emptyMap()
        val max = attrs["maxlength"]?.toIntOrNull() ?: n.maxTextLength.takeIf { it > 0 } ?: 0
        val hint = listOfNotNull(attrs["placeholder"], n.hint).joinToString(" ")
        val options = n.autofillOptions?.map { it.toString() } ?: emptyList()
        val listValue = n.autofillValue?.takeIf { it.isList }?.listValue?.let { options.getOrNull(it) }
        val date = n.autofillValue?.takeIf { it.isDate }?.dateValue
        return CardField(f.id, n.autofillType, options, max, hint, f.value ?: listValue, date)
    }

    /** Texto digitado no campo — sem confundir com o placeholder (o modo de compatibilidade às vezes o devolve). */
    private fun realValue(n: AssistStructure.ViewNode): String? {
        val v = n.autofillValue?.takeIf { it.isText }?.textValue?.toString()?.takeIf { it.isNotEmpty() } ?: return null
        val placeholder = n.htmlInfo?.attributes?.firstOrNull { it.first.equals("placeholder", true) }?.second
        if (v == n.hint || v == placeholder) return null
        return v
    }

    private fun classify(n: AssistStructure.ViewNode): String? {
        n.autofillHints?.forEach { h ->
            val hint = h.lowercase()
            // Cartão antes de tudo: "creditCardSecurityCode" não é senha nem código 2FA
            Card.kindFromHint(hint)?.let { return it }
            when {
                hint.contains("password") -> return if (hint.contains("new")) "password" else "password"
                hint.contains("otp") || hint.contains("one-time") || hint.contains("2fa") || hint.contains("sms") -> return "otp"
                hint.contains("user") || hint.contains("email") || hint.contains("phone") -> return "username"
            }
        }
        val html = n.htmlInfo
        if (html != null) {
            val attrs = html.attributes?.associate { it.first.lowercase() to (it.second ?: "") } ?: emptyMap()
            val type = attrs["type"]?.lowercase()
            val ac = attrs["autocomplete"]?.lowercase() ?: ""
            if (ac.contains("one-time-code")) return "otp"
            Card.kindFromAutocomplete(ac)?.let { return it }
            val text = listOf(attrs["name"], attrs["id"], attrs["placeholder"], attrs["aria-label"]).joinToString(" ")
            // CVV costuma ser type="password" e "Código de segurança" casaria com 2FA
            if (type != "hidden" && type != "submit" && type != "button" && type != "checkbox" && type != "radio") {
                Card.kindFromText(text)?.let { return it }
            }
            // Código 2FA em campo type="password": é código, não a senha do login
            if (type == "password") return if (OTP.containsMatchIn(text) && !PASS.containsMatchIn(text)) "otp" else "password"
            if (type == "hidden" || type == "submit" || type == "button" || type == "checkbox" || type == "radio") return "skip"
            if (ac.contains("username") || ac.contains("email") || type == "email") return "username"
            if (SKIP.containsMatchIn(text)) return "skip"
            if (OTP.containsMatchIn(text)) return "otp"
            if (USER.containsMatchIn(text)) return "username"
            if (PASS.containsMatchIn(text)) return "password"
        }
        val variation = n.inputType and InputType.TYPE_MASK_VARIATION
        val klass = n.inputType and InputType.TYPE_MASK_CLASS
        val text = listOfNotNull(n.idEntry, n.hint, n.contentDescription?.toString()).joinToString(" ")
        Card.kindFromText(text)?.let { return it }
        // Código 2FA/SMS com teclado de senha (numberPassword): é código, não a senha
        if (OTP.containsMatchIn(text) && !PASS.containsMatchIn(text)) return "otp"
        if (klass == InputType.TYPE_CLASS_TEXT && (variation == InputType.TYPE_TEXT_VARIATION_PASSWORD ||
                variation == InputType.TYPE_TEXT_VARIATION_WEB_PASSWORD || variation == InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD)) return "password"
        if (klass == InputType.TYPE_CLASS_NUMBER && variation == InputType.TYPE_NUMBER_VARIATION_PASSWORD) return "password"
        if (klass == InputType.TYPE_CLASS_TEXT && (variation == InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS ||
                variation == InputType.TYPE_TEXT_VARIATION_WEB_EMAIL_ADDRESS)) return "username"
        if (text.isNotBlank()) {
            if (SKIP.containsMatchIn(text)) return "skip"
            if (PASS.containsMatchIn(text)) return "password"
            if (OTP.containsMatchIn(text)) return "otp"
            if (USER.containsMatchIn(text)) return "username"
        }
        return null
    }

    /**
     * Formulário "virtual" de quem pediu senha pelo Gerenciador de credenciais:
     * um app, ou a página [webHost] aberta num navegador confiável.
     */
    fun cmForm(pkg: String, webHost: String? = null) =
        ParsedForm(pkg, webHost, null, null, null, null, null, webTrusted = webHost != null)

    // ===== Qual entrada do cofre serve para esta tela =====

    fun hostOf(url: String): String? {
        val u = url.trim()
        if (u.isEmpty()) return null
        return try {
            URI(if (u.contains("://")) u else "https://$u").host?.lowercase()?.removePrefix("www.")
        } catch (_: Exception) { null }
    }

    /**
     * Domínio registrável pela Public Suffix List (a do OkHttp, já usado pelo
     * app): "a.github.io" e "b.github.io" são sites diferentes; "app.exemplo.com.br"
     * e "exemplo.com.br" são o mesmo. Null para IP, localhost e afins.
     */
    fun registrableDomain(host: String): String? =
        "https://${host.removePrefix("www.")}/".toHttpUrlOrNull()?.topPrivateDomain()

    /**
     * Navegadores cujo webDomain é confiável (é o endereço da aba). Qualquer
     * outro app pode declarar o webDomain que quiser, então nele o login é
     * escolhido pelo pacote, como num app nativo.
     */
    val BROWSERS = setOf(
        "com.android.chrome", "com.chrome.beta", "com.chrome.dev", "com.chrome.canary", "org.chromium.chrome",
        "org.mozilla.firefox", "org.mozilla.firefox_beta", "org.mozilla.fenix", "org.mozilla.focus", "org.mozilla.fennec_fdroid",
        "org.mozilla.klar", "us.spotco.fennec_dos", "io.github.forkmaintainers.iceraven",
        "com.brave.browser", "com.brave.browser_beta", "com.microsoft.emmx", "com.microsoft.emmx.beta",
        "com.sec.android.app.sbrowser", "com.sec.android.app.sbrowser.beta",
        "com.opera.browser", "com.opera.browser.beta", "com.opera.mini.native", "com.opera.gx",
        "com.duckduckgo.mobile.android", "com.vivaldi.browser", "com.kiwibrowser.browser", "com.ecosia.android",
        "com.mi.globalbrowser", "com.android.browser", "app.vanadium.browser", "com.yandex.browser",
        "com.cloudmosa.puffin", "mark.via.gp", "com.UCMobile.intl"
    )

    /** Pontuação de app nativo confirmado pelo site (Digital Asset Links). */
    const val APP_VERIFIED = 60
    /** App nativo só pelo nome do pacote: precisa de confirmação antes de preencher. */
    const val APP_UNVERIFIED = 40

    /** O pacote parece ser do site (domínio invertido): netflix.com ↔ com.netflix.mediaclient. */
    fun packageLooksLike(host: String, pkg: String): Boolean {
        val site = registrableDomain(host) ?: return false
        val invertido = site.split('.').reversed().joinToString(".")
        val p = pkg.lowercase()
        return p == invertido || p.startsWith("$invertido.")
    }

    /**
     * 0 = não serve; maior = melhor. [links] diz o que o site respondeu no
     * assetlinks.json para este app (padrão: ainda não se sabe).
     */
    fun score(entry: JSONObject, form: ParsedForm, links: (String) -> AssetLinks.Status = { AssetLinks.Status.UNKNOWN }): Int {
        if (entry.has("deletedAt") && !entry.isNull("deletedAt")) return 0
        val type = entry.optString("type", "login")
        if (type != "login") return 0
        val packages = entry.optJSONArray("androidPackages")
        if (packages != null) for (i in 0 until packages.length()) if (packages.optString(i) == form.packageName) return 100
        val host = hostOf(entry.optString("url")) ?: return 0
        val web = form.webDomain?.lowercase()?.removePrefix("www.")?.trimEnd('.')
        if (web != null && (form.webTrusted || form.packageName in BROWSERS)) {
            if (web == host) return 90
            val site = registrableDomain(web)
            if (site == null || site != registrableDomain(host)) return 0
            return if (web.endsWith(".$host") || host.endsWith(".$web")) 70 else 50
        }
        // App nativo: o pacote começa pelo domínio invertido
        // (netflix.com ↔ com.netflix.mediaclient). "com.evil.netflix" não serve.
        // O nome do pacote não prova nada; o site confirma (ou nega) pelo assetlinks.json.
        if (!packageLooksLike(host, form.packageName)) return 0
        return when (links(host)) {
            AssetLinks.Status.VERIFIED -> APP_VERIFIED
            AssetLinks.Status.DENIED -> 0
            AssetLinks.Status.UNKNOWN -> APP_UNVERIFIED
        }
    }
}
