package com.mysecrets.app

import com.mysecrets.app.autofill.Passkeys
import com.mysecrets.app.autofill.Structure
import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.security.KeyFactory
import java.security.MessageDigest
import java.security.Signature
import java.security.interfaces.ECPublicKey
import java.security.spec.X509EncodedKeySpec

/** Passkeys no celular: mesmo formato e assinatura de src/lib/passkey.js. */
class PasskeysTest {
    private fun sha256(b: ByteArray) = MessageDigest.getInstance("SHA-256").digest(b)

    // Criada pelo desktop (src/lib/passkey.js create); chave só de teste
    private val doDesktop = JSONObject(
        """{"rpId":"exemplo.com.br","rpName":"exemplo.com.br","credentialId":"O31OcmAxjAN1XEBzwg65Eg","userHandle":"dXNlcjE",""" +
            """"userName":"eu@exemplo.com.br","userDisplayName":"","alg":-7,""" +
            """"privateKey":"MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgvio2AsXttkZG7rxxd2TKGipk1FSgdhNHUWK1ovXKA7uhRANCAARppyLXBzjpZ3o21MEZxp9d67QZJAOIQFlmDvbqDG1AlFp03tc1S6TJDGXbsM0FIcrlGexuUyGH1JN-hPoQi-TQ",""" +
            """"publicKey":"MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEaaci1wc46Wd6NtTBGcafXeu0GSQDiEBZZg726gxtQJRadN7XNUukyQxl27DNBSHK5RnsblMhh9STfoT6EIvk0A",""" +
            """"signCount":0,"discoverable":true,"createdBy":"browser"}"""
    )

    private fun verify(spkiB64: String, authData: ByteArray, cdjHash: ByteArray, sig: ByteArray): Boolean {
        val pub = KeyFactory.getInstance("EC").generatePublic(X509EncodedKeySpec(Passkeys.fromB64url(spkiB64)))
        return Signature.getInstance("SHA256withECDSA").apply { initVerify(pub); update(authData); update(cdjHash) }.verify(sig)
    }

    @Test
    fun loginComPasskeyDoDesktopNumSite() {
        val json = JSONObject(Passkeys.get(doDesktop, "exemplo.com.br", "Y2hhbA", "https://exemplo.com.br", null, null))
        val r = json.getJSONObject("response")
        val authData = Passkeys.fromB64url(r.getString("authenticatorData"))
        val cdj = Passkeys.fromB64url(r.getString("clientDataJSON"))
        assertEquals("""{"type":"webauthn.get","challenge":"Y2hhbA","origin":"https://exemplo.com.br","crossOrigin":false}""", String(cdj))
        assertArrayEquals(sha256("exemplo.com.br".toByteArray()), authData.copyOfRange(0, 32))
        assertEquals(0x1d, authData[32].toInt()) // UP | UV | BE | BS
        assertEquals(37, authData.size)
        assertTrue(verify(doDesktop.getString("publicKey"), authData, sha256(cdj), Passkeys.fromB64url(r.getString("signature"))))
        assertEquals("dXNlcjE", r.getString("userHandle"))
        assertEquals("O31OcmAxjAN1XEBzwg65Eg", json.getString("id"))
    }

    @Test
    fun navegadorMandaOHashEAssinaturaUsaEle() {
        val hash = sha256("clientDataJSON do navegador".toByteArray())
        val r = JSONObject(Passkeys.get(doDesktop, "exemplo.com.br", "Y2hhbA", "https://exemplo.com.br", null, hash)).getJSONObject("response")
        assertTrue(verify(doDesktop.getString("publicKey"), Passkeys.fromB64url(r.getString("authenticatorData")), hash, Passkeys.fromB64url(r.getString("signature"))))
    }

    @Test
    fun appNativoLevaAOrigemDoAppEOPacote() {
        val origem = Passkeys.appOrigin(byteArrayOf(1, 2, 3))
        assertTrue(origem.startsWith("android:apk-key-hash:"))
        val r = JSONObject(Passkeys.get(doDesktop, "exemplo.com.br", "Y2hhbA", origem, "br.com.exemplo", null)).getJSONObject("response")
        val cdj = JSONObject(String(Passkeys.fromB64url(r.getString("clientDataJSON"))))
        assertEquals(origem, cdj.getString("origin"))
        assertEquals("br.com.exemplo", cdj.getString("androidPackageName"))
    }

    @Test
    fun passkeyDeOutroSiteNaoAssina() {
        assertThrows(Passkeys.PasskeyError::class.java) { Passkeys.get(doDesktop, "outro.com", "Y2hhbA", "https://outro.com", null, null) }
    }

    @Test
    fun criarNoCelularFicaNoFormatoDoDesktopEFuncionaDepois() {
        val req = Passkeys.parseCreate(
            """{"rp":{"id":"exemplo.com.br","name":"Exemplo"},"user":{"id":"bm92bw","name":"novo@exemplo.com.br","displayName":"Novo"},""" +
                """"challenge":"Y2hhbA","pubKeyCredParams":[{"type":"public-key","alg":-257},{"type":"public-key","alg":-7}],""" +
                """"excludeCredentials":[{"id":"abc","type":"public-key"}]}"""
        )
        assertTrue(req.es256)
        assertEquals(setOf("abc"), req.exclude)
        val c = Passkeys.create("exemplo.com.br", req, "https://exemplo.com.br", null)
        val pk = c.passkey
        for (k in listOf("rpId", "rpName", "credentialId", "userHandle", "userName", "userDisplayName", "alg", "privateKey", "publicKey", "signCount", "discoverable", "createdBy")) {
            assertTrue(k, pk.has(k))
        }
        assertEquals("android", pk.getString("createdBy"))
        assertEquals("bm92bw", pk.getString("userHandle"))

        val resp = JSONObject(c.responseJson)
        val r = resp.getJSONObject("response")
        assertEquals(pk.getString("credentialId"), resp.getString("id"))
        assertEquals(pk.getString("publicKey"), r.getString("publicKey"))
        val authData = Passkeys.fromB64url(r.getString("authenticatorData"))
        assertEquals(0x5d, authData[32].toInt()) // UP | UV | BE | BS | AT
        // credentialId e chave COSE dentro do authData batem com a chave pública
        val credId = Passkeys.fromB64url(pk.getString("credentialId"))
        val len = ((authData[53].toInt() and 0xff) shl 8) or (authData[54].toInt() and 0xff)
        assertEquals(credId.size, len)
        assertArrayEquals(credId, authData.copyOfRange(55, 55 + len))
        val pub = KeyFactory.getInstance("EC").generatePublic(X509EncodedKeySpec(Passkeys.fromB64url(pk.getString("publicKey")))) as ECPublicKey
        val cose = authData.copyOfRange(55 + len, authData.size)
        val x = pub.w.affineX.toByteArray().takeLast(32).toByteArray()
        assertTrue(cose.toList().windowed(32).any { it == x.toList() })
        // A attestation "none" leva o mesmo authData
        assertTrue(Passkeys.fromB64url(r.getString("attestationObject")).toList().windowed(authData.size).any { it == authData.toList() })

        // E o login com ela verifica com a chave pública guardada
        val g = JSONObject(Passkeys.get(pk, "exemplo.com.br", "b3V0cm8", "https://exemplo.com.br", null, null)).getJSONObject("response")
        assertTrue(verify(pk.getString("publicKey"), Passkeys.fromB64url(g.getString("authenticatorData")),
            sha256(Passkeys.fromB64url(g.getString("clientDataJSON"))), Passkeys.fromB64url(g.getString("signature"))))

        val e = Passkeys.entry("id1", "2026-12-07T00:00:00.000Z", pk)
        assertEquals("passkey", e.getString("type"))
        assertEquals("Exemplo (exemplo.com.br)", e.getString("title"))
        assertEquals("https://exemplo.com.br", e.getString("url"))
        assertEquals("novo@exemplo.com.br", e.getString("username"))
    }

    @Test
    fun siteQueSoAceitaRsaNaoCria() {
        val req = Passkeys.parseCreate("""{"rp":{"id":"a.com"},"user":{"id":"dQ"},"challenge":"Y2g","pubKeyCredParams":[{"type":"public-key","alg":-257}]}""")
        assertFalse(req.es256)
        assertThrows(Passkeys.PasskeyError::class.java) { Passkeys.create("a.com", req, "https://a.com", null) }
    }

    @Test
    fun rpIdDaPaginaComoNoNavegador() {
        assertEquals("exemplo.com.br", Passkeys.checkRpId("https://login.exemplo.com.br", "exemplo.com.br"))
        assertEquals("login.exemplo.com.br", Passkeys.checkRpId("https://login.exemplo.com.br", null))
        assertEquals("localhost", Passkeys.checkRpId("http://localhost:3000", null))
        for ((origem, rp) in listOf(
            "https://exemplo-com.br.evil.io" to "exemplo.com.br",   // outro site
            "https://exemplo.com.br" to "com.br",                   // sufixo público
            "https://a.github.io" to "github.io",
            "http://exemplo.com.br" to "exemplo.com.br",            // sem https
            "https://192.168.0.1" to null
        )) {
            assertThrows("$origem $rp", Passkeys.PasskeyError::class.java) { Passkeys.checkRpId(origem, rp) }
        }
        assertThrows(Passkeys.PasskeyError::class.java) { Passkeys.checkRegistrable("co.uk") }
        assertEquals("app.exemplo.co.uk", Passkeys.checkRegistrable("app.exemplo.co.uk"))
    }

    @Test
    fun soAsPasskeysDoSiteEDaListaDoSite() {
        val outra = JSONObject(doDesktop.toString()).put("rpId", "outro.com")
        val entradas = listOf(
            JSONObject().put("id", "1").put("type", "passkey").put("passkey", doDesktop),
            JSONObject().put("id", "2").put("type", "passkey").put("passkey", outra),
            JSONObject().put("id", "3").put("type", "passkey").put("passkey", doDesktop).put("deletedAt", "2026-01-01"),
            JSONObject().put("id", "4").put("type", "login").put("url", "https://exemplo.com.br")
        )
        assertEquals(listOf("1"), Passkeys.matching(entradas, "exemplo.com.br", emptySet()).map { it.getString("id") })
        assertEquals(listOf("1"), Passkeys.matching(entradas, "exemplo.com.br", setOf("O31OcmAxjAN1XEBzwg65Eg")).map { it.getString("id") })
        assertTrue(Passkeys.matching(entradas, "exemplo.com.br", setOf("outra")).isEmpty())
        val get = Passkeys.parseGet("""{"challenge":"Y2g","rpId":"exemplo.com.br","allowCredentials":[{"id":"O31OcmAxjAN1XEBzwg65Eg==","type":"public-key"}]}""")
        assertEquals(setOf("O31OcmAxjAN1XEBzwg65Eg"), get.allow)
    }

    @Test
    fun paginaNumNavegadorConfiavelUsaOsLoginsDoSite() {
        val login = JSONObject().put("type", "login").put("url", "https://github.com").put("username", "eu")
        // Um app qualquer (não está na lista de navegadores) com a origem dada pelo sistema
        assertEquals(90, Structure.score(login, Structure.cmForm("com.navegador.novo", "github.com")))
        assertEquals(0, Structure.score(login, Structure.cmForm("com.navegador.novo", "evil.com")))
        // Sem a origem: vale o pacote, e o pacote não tem nada a ver com o site
        assertEquals(0, Structure.score(login, Structure.cmForm("com.navegador.novo")))
    }
}
