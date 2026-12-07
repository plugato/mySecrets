package com.mysecrets.app.autofill

import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.net.URI
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.Signature
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec
import java.security.spec.PKCS8EncodedKeySpec
import java.util.Base64

/**
 * Passkeys (WebAuthn) do lado do autenticador, como src/lib/passkey.js do
 * desktop: mesma chave ES256 (PKCS8/SPKI em base64url), mesmo formato da
 * entrada no cofre. Uma passkey criada no PC funciona no celular e
 * vice-versa. Kotlin puro (sem Android): coberto por PasskeysTest.
 */
object Passkeys {
    const val ALG_ES256 = -7

    private const val FLAG_UP = 0x01 // usuário presente (escolheu na janela do sistema)
    private const val FLAG_UV = 0x04 // usuário verificado (cofre desbloqueado)
    private const val FLAG_BE = 0x08 // pode ter cópia
    private const val FLAG_BS = 0x10 // tem cópia (sincronizada pelo cofre)
    private const val FLAG_AT = 0x40 // tem attested credential data
    private val AAGUID = ByteArray(16) // zerado: attestation "none"

    /** Erro com o nome do DOMException que o site recebe. */
    class PasskeyError(val domName: String, message: String) : Exception(message)

    // ===== base64url =====

    fun b64url(b: ByteArray): String = Base64.getUrlEncoder().withoutPadding().encodeToString(b)

    fun fromB64url(s: String): ByteArray {
        if (!Regex("^[A-Za-z0-9_-]*={0,2}$").matches(s)) throw PasskeyError("DataError", "base64url inválido")
        return Base64.getUrlDecoder().decode(s.trimEnd('='))
    }

    private fun sha256(b: ByteArray) = MessageDigest.getInstance("SHA-256").digest(b)

    // ===== CBOR (inteiros, bytes, texto, mapas) =====

    private fun head(out: ByteArrayOutputStream, major: Int, n: Long) {
        val m = major shl 5
        when {
            n < 24 -> out.write(m or n.toInt())
            n < 0x100 -> { out.write(m or 24); out.write(n.toInt()) }
            n < 0x10000 -> { out.write(m or 25); out.write((n shr 8).toInt() and 0xff); out.write(n.toInt() and 0xff) }
            else -> { out.write(m or 26); for (s in 24 downTo 0 step 8) out.write((n shr s).toInt() and 0xff) }
        }
    }

    fun cbor(v: Any): ByteArray {
        val out = ByteArrayOutputStream()
        fun enc(x: Any) {
            when (x) {
                is Int -> if (x >= 0) head(out, 0, x.toLong()) else head(out, 1, (-1L - x))
                is ByteArray -> { head(out, 2, x.size.toLong()); out.write(x) }
                is String -> { val b = x.toByteArray(Charsets.UTF_8); head(out, 3, b.size.toLong()); out.write(b) }
                is Map<*, *> -> { head(out, 5, x.size.toLong()); for ((k, value) in x) { enc(k!!); enc(value!!) } }
                else -> error("tipo CBOR não suportado")
            }
        }
        enc(v)
        return out.toByteArray()
    }

    // ===== Quem pede =====

    /** Origem de um app nativo no WebAuthn: hash do certificado de assinatura. */
    fun appOrigin(signingCert: ByteArray) = "android:apk-key-hash:" + b64url(sha256(signingCert))

    /**
     * Página web (navegador confiável deu a origem): confere o rpId contra a
     * origem, como o navegador faria. Só https (ou localhost); o rpId é o host
     * ou um sufixo dele que ainda seja domínio registrável.
     */
    fun checkRpId(origin: String, rpId: String?): String {
        val u = try { URI(origin) } catch (_: Exception) { throw PasskeyError("SecurityError", "origem inválida") }
        val host = u.host?.lowercase() ?: throw PasskeyError("SecurityError", "origem inválida")
        val local = host == "localhost" || host.endsWith(".localhost")
        if (u.scheme != "https" && !(u.scheme == "http" && local)) throw PasskeyError("SecurityError", "passkeys só em https")
        val rp = (rpId?.takeIf { it.isNotEmpty() } ?: host).lowercase()
        if (local) {
            val sufixo = host.endsWith(".$rp") && (rp == "localhost" || rp.endsWith(".localhost"))
            if (rp != host && !sufixo) throw PasskeyError("SecurityError", "rpId não pertence a esta origem")
            return rp
        }
        if (Regex("^[\\d.]+$").matches(host) || host.contains(':')) throw PasskeyError("SecurityError", "passkeys não funcionam em endereço IP")
        if (rp != host && !host.endsWith(".$rp")) throw PasskeyError("SecurityError", "rpId não pertence a esta origem")
        checkRegistrable(rp)
        return rp
    }

    /** rpId pedido por app nativo: um domínio de verdade (nunca "com" ou "github.io"). */
    fun checkRegistrable(rpId: String): String {
        val rp = rpId.lowercase()
        val site = Structure.registrableDomain(rp)
        if (site == null || (rp != site && !rp.endsWith(".$site"))) throw PasskeyError("SecurityError", "rpId é um sufixo público")
        return rp
    }

    // ===== Pedidos (requestJson do Gerenciador de credenciais) =====

    class GetRequest(val rpId: String?, val challenge: String, val allow: Set<String>)

    class CreateRequest(
        val rpId: String?, val rpName: String, val userId: String, val userName: String,
        val displayName: String, val challenge: String, val exclude: Set<String>, val es256: Boolean
    )

    private fun ids(arr: JSONArray?): Set<String> =
        if (arr == null) emptySet() else (0 until arr.length()).mapNotNull { arr.optJSONObject(it)?.optString("id")?.trimEnd('=')?.ifEmpty { null } }.toSet()

    fun parseGet(json: String): GetRequest {
        val o = JSONObject(json)
        val ch = o.optString("challenge")
        fromB64url(ch)
        return GetRequest(o.optString("rpId").ifEmpty { null }, ch, ids(o.optJSONArray("allowCredentials")))
    }

    fun parseCreate(json: String): CreateRequest {
        val o = JSONObject(json)
        val rp = o.optJSONObject("rp") ?: JSONObject()
        val user = o.optJSONObject("user") ?: throw PasskeyError("TypeError", "user ausente")
        val ch = o.optString("challenge")
        fromB64url(ch)
        val params = o.optJSONArray("pubKeyCredParams")
        val es256 = params == null || params.length() == 0 ||
            (0 until params.length()).any { params.optJSONObject(it)?.optInt("alg") == ALG_ES256 }
        return CreateRequest(
            rp.optString("id").ifEmpty { null }, rp.optString("name"), user.optString("id"),
            user.optString("name"), user.optString("displayName"), ch, ids(o.optJSONArray("excludeCredentials")), es256
        )
    }

    // ===== Montagem =====

    /** clientDataJSON na ordem dos navegadores; app nativo leva o nome do pacote. */
    fun clientDataJSON(type: String, challenge: String, origin: String, pkg: String?): ByteArray {
        val s = StringBuilder("{\"type\":").append(JSONObject.quote(type))
            .append(",\"challenge\":").append(JSONObject.quote(challenge))
            .append(",\"origin\":").append(JSONObject.quote(origin))
        if (pkg != null) s.append(",\"androidPackageName\":").append(JSONObject.quote(pkg))
        else s.append(",\"crossOrigin\":false")
        return s.append('}').toString().toByteArray(Charsets.UTF_8)
    }

    private fun coord(b: java.math.BigInteger): ByteArray {
        val raw = b.toByteArray()
        return when {
            raw.size == 32 -> raw
            raw.size > 32 -> raw.copyOfRange(raw.size - 32, raw.size)
            else -> ByteArray(32 - raw.size) + raw
        }
    }

    private fun coseKey(pub: ECPublicKey): ByteArray = cbor(linkedMapOf<Any, Any>(
        1 to 2,            // kty: EC2
        3 to ALG_ES256,    // alg
        -1 to 1,           // crv: P-256
        -2 to coord(pub.w.affineX),
        -3 to coord(pub.w.affineY)
    ))

    fun authenticatorData(rpId: String, flags: Int, signCount: Long = 0, credentialId: ByteArray? = null, pub: ECPublicKey? = null): ByteArray {
        val out = ByteArrayOutputStream()
        out.write(sha256(rpId.toByteArray(Charsets.UTF_8)))
        out.write(flags)
        for (s in 24 downTo 0 step 8) out.write((signCount shr s).toInt() and 0xff)
        if (credentialId != null && pub != null) {
            out.write(AAGUID)
            out.write(credentialId.size shr 8); out.write(credentialId.size and 0xff)
            out.write(credentialId)
            out.write(coseKey(pub))
        }
        return out.toByteArray()
    }

    private const val FLAGS = FLAG_UP or FLAG_UV or FLAG_BE or FLAG_BS

    class Created(val passkey: JSONObject, val responseJson: String)

    /**
     * Cria a passkey. Attestation "none": nada é assinado aqui, então o hash
     * do clientDataJSON que o navegador manda não entra; ele troca o
     * clientDataJSON da resposta pelo dele. Para app nativo vale o daqui, com
     * a origem do app.
     */
    fun create(rpId: String, req: CreateRequest, origin: String, pkg: String?): Created {
        if (!req.es256) throw PasskeyError("NotSupportedError", "O site não aceita chaves ES256")
        val userHandle = fromB64url(req.userId)
        if (userHandle.isEmpty() || userHandle.size > 64) throw PasskeyError("TypeError", "user.id deve ter de 1 a 64 bytes")
        val kp = KeyPairGenerator.getInstance("EC").apply { initialize(ECGenParameterSpec("secp256r1")) }.generateKeyPair()
        val pub = kp.public as ECPublicKey
        val credId = ByteArray(16).also { SecureRandom().nextBytes(it) }
        val authData = authenticatorData(rpId, FLAGS or FLAG_AT, 0, credId, pub)
        val attestation = cbor(linkedMapOf<Any, Any>("fmt" to "none", "attStmt" to linkedMapOf<Any, Any>(), "authData" to authData))
        val cdj = clientDataJSON("webauthn.create", req.challenge, origin, pkg)
        val spki = pub.encoded
        val passkey = JSONObject()
            .put("rpId", rpId)
            .put("rpName", req.rpName.ifEmpty { rpId })
            .put("credentialId", b64url(credId))
            .put("userHandle", b64url(userHandle))
            .put("userName", req.userName)
            .put("userDisplayName", req.displayName)
            .put("alg", ALG_ES256)
            .put("privateKey", b64url(kp.private.encoded))
            .put("publicKey", b64url(spki))
            .put("signCount", 0)
            .put("discoverable", true)
            .put("createdBy", "android")
        val response = JSONObject()
            .put("id", b64url(credId))
            .put("rawId", b64url(credId))
            .put("type", "public-key")
            .put("authenticatorAttachment", "platform")
            .put("clientExtensionResults", JSONObject().put("credProps", JSONObject().put("rk", true)))
            .put("response", JSONObject()
                .put("clientDataJSON", b64url(cdj))
                .put("attestationObject", b64url(attestation))
                .put("authenticatorData", b64url(authData))
                .put("publicKey", b64url(spki))
                .put("publicKeyAlgorithm", ALG_ES256)
                .put("transports", JSONArray().put("internal").put("hybrid")))
        return Created(passkey, response.toString())
    }

    /** Assina o login. [clientDataHash] do navegador, se veio; senão o do clientDataJSON montado aqui. */
    fun get(passkey: JSONObject, rpId: String, challenge: String, origin: String, pkg: String?, clientDataHash: ByteArray?): String {
        if (passkey.optString("rpId") != rpId) throw PasskeyError("NotAllowedError", "passkey de outro site")
        val authData = authenticatorData(rpId, FLAGS, passkey.optLong("signCount", 0))
        val cdj = clientDataJSON("webauthn.get", challenge, origin, pkg)
        val key = KeyFactory.getInstance("EC").generatePrivate(PKCS8EncodedKeySpec(fromB64url(passkey.optString("privateKey"))))
        val sig = Signature.getInstance("SHA256withECDSA").apply {
            initSign(key)
            update(authData)
            update(clientDataHash ?: sha256(cdj))
        }.sign()
        return JSONObject()
            .put("id", passkey.optString("credentialId"))
            .put("rawId", passkey.optString("credentialId"))
            .put("type", "public-key")
            .put("authenticatorAttachment", "platform")
            .put("clientExtensionResults", JSONObject())
            .put("response", JSONObject()
                .put("clientDataJSON", b64url(cdj))
                .put("authenticatorData", b64url(authData))
                .put("signature", b64url(sig))
                .put("userHandle", passkey.optString("userHandle")))
            .toString()
    }

    /** Passkeys do cofre para este rpId (e, se o site listou, só as listadas). */
    fun matching(entries: List<JSONObject>, rpId: String, allow: Set<String>): List<JSONObject> = entries.filter { e ->
        val pk = e.optJSONObject("passkey")
        (!e.has("deletedAt") || e.isNull("deletedAt")) && e.optString("type") == "passkey" && pk != null &&
            pk.optString("rpId") == rpId && pk.optString("privateKey").isNotEmpty() &&
            (allow.isEmpty() || pk.optString("credentialId") in allow)
    }

    /** Entrada do cofre no formato do desktop (src/main/mcp.js createPasskey). */
    fun entry(id: String, now: String, passkey: JSONObject): JSONObject {
        val rp = passkey.optString("rpId")
        val nome = passkey.optString("rpName")
        return JSONObject()
            .put("id", id)
            .put("type", "passkey")
            .put("title", if (nome.isNotEmpty() && nome != rp) "$nome ($rp)" else rp)
            .put("url", "https://$rp")
            .put("username", passkey.optString("userName").ifEmpty { passkey.optString("userDisplayName") })
            .put("notes", "")
            .put("tags", JSONArray().put("passkey"))
            .put("favorite", false)
            .put("createdAt", now)
            .put("updatedAt", now)
            .put("passkey", passkey)
    }
}
