package com.mysecrets.app

import com.mysecrets.app.vault.Card
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Calendar

/** Cartões: mesmo comportamento de src/renderer/card-utils.js (tests/card-utils.test.js). */
class CardTest {
    @Test fun bandeiraIgualAoDesktop() {
        val casos = mapOf(
            "4111 1111 1111 1111" to "visa", "5555555555554444" to "mastercard", "2221000000000009" to "mastercard",
            "378282246310005" to "amex", "6362970000457013" to "elo", "4011780000000000" to "elo",
            "5067000000000000" to "elo", "6062825624254001" to "hipercard", "30569309025904" to "diners",
            "6011111111111117" to "discover", "3530111333300000" to "jcb", "9999" to "other", "" to "other"
        )
        casos.forEach { (n, b) -> assertEquals(n, b, Card.brand(n)) }
    }

    @Test fun luhnFormatoEMascara() {
        assertTrue(Card.luhn("4111 1111 1111 1111"))
        assertFalse(Card.luhn("4111111111111112"))
        assertEquals("4111 1111 1111 1111", Card.format("4111111111111111"))
        assertEquals("3782 822463 10005", Card.format("378282246310005"))
        assertEquals("•••• 1234", Card.mask("4111111111111234"))
    }

    @Test fun validade() {
        val e = JSONObject().put("cardExpMonth", "05").put("cardExpYear", "2026")
        assertEquals("05/26", Card.expiryLabel(e))
        assertFalse(Card.expired(e, Calendar.getInstance().apply { set(2026, Calendar.MAY, 31) }))
        assertTrue(Card.expired(e, Calendar.getInstance().apply { set(2026, Calendar.JUNE, 1) }))
        assertEquals("03" to "2030", Card.normalizeExpiry("3", "30"))
        assertEquals("" to "2030", Card.normalizeExpiry("13", "2030"))
        assertEquals("07" to "2029", Card.parseExpiry("07/29"))
        assertEquals("07" to "2029", Card.parseExpiry("0729"))
        assertEquals("07" to "2029", Card.parseExpiry("07/2029"))
    }

    @Test fun camposDeCartaoPeloTexto() {
        assertEquals("cc-number", Card.kindFromText("et_card_number"))
        assertEquals("cc-number", Card.kindFromText("Número do cartão"))
        assertEquals("cc-name", Card.kindFromText("Nome impresso no cartão"))
        assertEquals("cc-csc", Card.kindFromText("Código de segurança"))
        assertEquals("cc-csc", Card.kindFromText("cvv"))
        assertEquals("cc-exp-month", Card.kindFromText("expiry_month"))
        assertEquals("cc-exp-year", Card.kindFromText("exp_year"))
        assertEquals("cc-exp", Card.kindFromText("Validade (MM/AA)"))
        // Login, 2FA e endereço não são cartão
        assertNull(Card.kindFromText("username"))
        assertNull(Card.kindFromText("Código de verificação"))
        assertNull(Card.kindFromText("password"))
        assertNull(Card.kindFromText("CEP"))
        assertEquals("cc-csc", Card.kindFromHint("creditcardsecuritycode"))
        assertEquals("cc-number", Card.kindFromHint("creditcardnumber"))
        assertEquals("cc-exp", Card.kindFromHint("creditcardexpirationdate"))
        assertNull(Card.kindFromHint("password"))
        assertEquals("cc-exp-month", Card.kindFromAutocomplete("billing cc-exp-month"))
    }

    @Test fun formatoDaValidadeEListas() {
        assertEquals("05/26", Card.expiryText("05", "2026", 5, "MM/AA"))
        assertEquals("05/2026", Card.expiryText("05", "2026", 7, ""))
        assertEquals("0526", Card.expiryText("05", "2026", 4, ""))
        assertEquals(4, Card.monthIndex(listOf("Mês", "01", "02", "03", "04", "05"), "04"))
        assertEquals(4, Card.monthIndex(listOf("01", "02", "03", "04", "05"), "05"))
        assertEquals(5, Card.monthIndex(listOf("Selecione", "Janeiro", "Fevereiro", "Março", "Abril", "Maio"), "05"))
        assertEquals(1, Card.yearIndex(listOf("2025", "2026", "2027"), "2026"))
        assertEquals(2, Card.yearIndex(listOf("AA", "25", "26"), "2026"))
        assertEquals("05", Card.monthFrom("Maio"))
        assertEquals("05", Card.monthFrom("5"))
    }
}
