package com.mysecrets.app.vault

import org.json.JSONObject
import java.util.Calendar

/**
 * Cartões de crédito: mesma lógica do desktop (src/renderer/card-utils.js) —
 * bandeira pelo número, Luhn, máscara e validade.
 */
object Card {
    private val ELO = listOf(
        401178..401179, 431274..431274, 438935..438935, 451416..451416, 457393..457393, 457631..457632,
        504175..504175, 506699..506778, 509000..509999, 627780..627780, 636297..636297, 636368..636368,
        650031..650033, 650035..650051, 650405..650439, 650485..650538, 650541..650598, 650700..650718,
        650720..650727, 650901..650920, 651652..651679, 655000..655019, 655021..655058
    )

    val BRANDS = linkedMapOf(
        "visa" to "Visa", "mastercard" to "Mastercard", "amex" to "American Express", "elo" to "Elo",
        "hipercard" to "Hipercard", "diners" to "Diners Club", "discover" to "Discover", "jcb" to "JCB"
    )

    fun digits(s: String?): String = s.orEmpty().filter { it.isDigit() }

    fun brand(number: String?): String {
        val n = digits(number)
        if (n.length < 2) return "other"
        if (n.length >= 6) {
            val bin = n.take(6).toInt()
            if (ELO.any { bin in it }) return "elo"
        }
        return when {
            Regex("^(606282|3841[046]0)").containsMatchIn(n) -> "hipercard"
            Regex("^3[47]").containsMatchIn(n) -> "amex"
            Regex("^(30[0-5]|3095|36|3[89])").containsMatchIn(n) -> "diners"
            Regex("^35(2[89]|[3-8])").containsMatchIn(n) -> "jcb"
            n.startsWith("4") -> "visa"
            Regex("^(5[1-5]|222[1-9]|22[3-9]|2[3-6]|27[01]|2720)").containsMatchIn(n) -> "mastercard"
            Regex("^(6011|65|64[4-9])").containsMatchIn(n) -> "discover"
            else -> "other"
        }
    }

    fun luhn(number: String?): Boolean {
        val n = digits(number)
        if (n.length !in 12..19) return false
        var sum = 0
        n.reversed().forEachIndexed { i, c ->
            var d = c - '0'
            if (i % 2 == 1) { d *= 2; if (d > 9) d -= 9 }
            sum += d
        }
        return sum % 10 == 0
    }

    fun format(number: String?): String {
        val n = digits(number)
        if (Regex("^3[47]").containsMatchIn(n)) return listOf(n.take(4), n.drop(4).take(6), n.drop(10)).filter { it.isNotEmpty() }.joinToString(" ")
        return n.chunked(4).joinToString(" ")
    }

    fun mask(number: String?): String = digits(number).let { if (it.length >= 4) "•••• ${it.takeLast(4)}" else "" }

    /** "MM/AA" ou "" sem validade. */
    fun expiryLabel(e: JSONObject): String {
        val m = e.optString("cardExpMonth")
        val y = e.optString("cardExpYear")
        return if (m.isNotEmpty() && y.isNotEmpty()) "$m/${y.takeLast(2)}" else ""
    }

    /** Vale até o último dia do mês da validade. */
    fun expired(e: JSONObject, now: Calendar = Calendar.getInstance()): Boolean {
        val m = e.optString("cardExpMonth").toIntOrNull() ?: return false
        val y = e.optString("cardExpYear").toIntOrNull() ?: return false
        val ano = now.get(Calendar.YEAR)
        val mes = now.get(Calendar.MONTH) + 1
        return y < ano || (y == ano && m < mes)
    }

    /** "Visa •••• 1234" — sem dados sensíveis. */
    fun summary(e: JSONObject): String =
        listOfNotNull(BRANDS[e.optString("cardBrand")], mask(e.optString("cardNumber")).ifEmpty { null }).joinToString(" ")

    // ===== Campos de cartão no preenchimento automático =====

    /** Dica do Android (View.AUTOFILL_HINT_CREDIT_CARD_*), em minúsculas. */
    fun kindFromHint(hint: String): String? = when {
        !hint.startsWith("creditcard") -> null
        hint.contains("securitycode") -> "cc-csc"
        hint.contains("expirationmonth") -> "cc-exp-month"
        hint.contains("expirationyear") -> "cc-exp-year"
        hint.contains("expirationday") -> null
        hint.contains("expiration") -> "cc-exp"
        hint.contains("number") -> "cc-number"
        hint.contains("holder") || hint.contains("name") -> "cc-name"
        else -> null
    }

    /** autocomplete do HTML ("cc-number", "billing cc-exp"...). */
    fun kindFromAutocomplete(ac: String): String? {
        val t = ac.trim().split(Regex("\\s+")).lastOrNull() ?: return null
        return when (t) {
            "cc-number", "cc-name", "cc-exp", "cc-exp-month", "cc-exp-year", "cc-csc" -> t
            "cc-given-name", "cc-family-name" -> null
            else -> null
        }
    }

    private val NAO = Regex("user|login|e-?mail|senha|password|coupon|cupom|promo|\\bcep\\b|zip|postal|address|endere|search|busca|cpf|cnpj|phone|telefone", RegexOption.IGNORE_CASE)
    private val TEXTO = listOf(
        // "MM/AA" junto é a validade inteira, mesmo com "mês" ou "mm" no nome
        "cc-exp" to Regex("\\bmm\\s*[/-]?\\s*(aa|yy|aaaa|yyyy)\\b", RegexOption.IGNORE_CASE),
        "cc-csc" to Regex("cvv|cvc|csc|cvn|security.?code|c[oó]d.{0,10}seguran|card.?code|card.?verif", RegexOption.IGNORE_CASE),
        "cc-exp-month" to Regex("(exp|valid|venc).{0,10}(month|m[eê]s|\\bmm\\b)|card.?month|cc.?month", RegexOption.IGNORE_CASE),
        "cc-exp-year" to Regex("(exp|valid|venc).{0,10}(year|ano|\\byy\\b|\\baa\\b)|card.?year|cc.?year", RegexOption.IGNORE_CASE),
        "cc-exp" to Regex("expir|validade|vencimento|exp.?date|mm.?/.?(aa|yy)", RegexOption.IGNORE_CASE),
        "cc-number" to Regex("card.?num|cc.?num|cardnumber|n[uú]mero.{0,12}cart|credit.?card", RegexOption.IGNORE_CASE),
        "cc-name" to Regex("card.?holder|holder.?name|name.?on.?card|nome.{0,15}(titular|cart|impresso)|cc.?name", RegexOption.IGNORE_CASE)
    )

    /** Pelo nome/id/placeholder do campo; null se não for de cartão. */
    fun kindFromText(text: String): String? {
        if (text.isBlank() || NAO.containsMatchIn(text)) return null
        return TEXTO.firstOrNull { it.second.containsMatchIn(text) }?.first
    }

    /** Validade num campo de texto só: MM/AA, MM/AAAA ou sem barra, pelo tamanho e pela dica. */
    fun expiryText(month: String, year: String, maxLength: Int, hint: String): String {
        val h = hint.lowercase()
        val longo = h.contains("aaaa") || h.contains("yyyy") || maxLength == 7 || maxLength == 6
        val ano = if (longo) year else year.takeLast(2)
        val semBarra = maxLength == 4 || maxLength == 6 || h.contains("mmaa") || h.contains("mmyy")
        return if (semBarra) "$month$ano" else "$month/$ano"
    }

    private val MESES = listOf(
        listOf("janeiro", "january"), listOf("fevereiro", "february"), listOf("março", "march"), listOf("abril", "april"),
        listOf("maio", "may"), listOf("junho", "june"), listOf("julho", "july"), listOf("agosto", "august"),
        listOf("setembro", "september"), listOf("outubro", "october"), listOf("novembro", "november"), listOf("dezembro", "december")
    )

    /** Posição do mês numa lista (spinner): "05", "5", "maio", "May", "05 - Maio"... */
    fun monthIndex(options: List<String>, month: String): Int? {
        val m = month.toIntOrNull() ?: return null
        val nomes = MESES[m - 1]
        val alvo = setOf(month, m.toString()) + nomes + nomes.map { it.take(3) }
        val norm = options.map { it.trim().lowercase() }
        norm.indexOfFirst { it in alvo }.takeIf { it >= 0 }?.let { return it }
        norm.indexOfFirst { o -> o.startsWith("$month ") || o.startsWith("$month -") || nomes.any { n -> o.contains(n) } }.takeIf { it >= 0 }?.let { return it }
        return when (options.size) { 12 -> m - 1; 13 -> m; else -> null }
    }

    /** Mês de um campo: "5", "05", "maio", "May", "05 - Maio" → "05" (ou ""). */
    fun monthFrom(text: String?): String {
        val t = text.orEmpty().trim().lowercase()
        if (t.isEmpty()) return ""
        Regex("^\\d{1,2}").find(t)?.let { return normalizeExpiry(it.value, "").first }
        val i = MESES.indexOfFirst { nomes -> nomes.any { t.startsWith(it.take(3)) } }
        return if (i >= 0) (i + 1).toString().padStart(2, '0') else ""
    }

    /** Posição do ano numa lista: "2030" ou "30". */
    fun yearIndex(options: List<String>, year: String): Int? =
        options.map { it.trim() }.indexOfFirst { it == year || it == year.takeLast(2) }.takeIf { it >= 0 }

    /** Lê "MM/AA", "MM/AAAA", "MMAA" de um campo de validade. */
    fun parseExpiry(text: String?): Pair<String, String> {
        val d = text.orEmpty().trim()
        Regex("^(\\d{1,2})\\s*[/.-]\\s*(\\d{2}|\\d{4})$").find(d)?.let { return normalizeExpiry(it.groupValues[1], it.groupValues[2]) }
        val so = digits(d)
        return when (so.length) {
            4 -> normalizeExpiry(so.take(2), so.drop(2))
            6 -> normalizeExpiry(so.take(2), so.drop(2))
            else -> "" to ""
        }
    }

    /** Mês "01"–"12" (ou "") e ano com 4 dígitos (ou ""). */
    fun normalizeExpiry(month: String, year: String): Pair<String, String> {
        val m = digits(month).toIntOrNull()?.takeIf { it in 1..12 }?.toString()?.padStart(2, '0') ?: ""
        val y = digits(year).let { if (it.length == 2) "20$it" else if (it.length == 4) it else "" }
        return m to y
    }
}
