package com.mysecrets.app.ui

import com.mysecrets.app.R
import com.mysecrets.app.str
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Casino
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.QrCodeScanner
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.material.icons.filled.Star
import androidx.compose.material3.Button
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.Switch
import androidx.compose.ui.graphics.Color
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.fragment.app.FragmentActivity
import com.mysecrets.app.otp.Otp
import com.mysecrets.app.vault.Card
import com.mysecrets.app.vault.Vault
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import java.security.SecureRandom

fun generatePassword(length: Int = 20): String {
    val sets = listOf("ABCDEFGHJKLMNPQRSTUVWXYZ", "abcdefghijkmnopqrstuvwxyz", "23456789", "!@#\$%&*-_=+?")
    val all = sets.joinToString("")
    val r = SecureRandom()
    val chars = sets.map { it[r.nextInt(it.length)] }.toMutableList()
    while (chars.size < length) chars += all[r.nextInt(all.length)]
    chars.shuffle(r)
    return chars.joinToString("")
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun EditScreen(activity: FragmentActivity, id: String?, onDone: (String?) -> Unit) {
    val scope = rememberCoroutineScope()
    val original = id?.let { Vault.find(it) }
    var type by remember { mutableStateOf(original?.optString("type", "login") ?: "login") }
    var title by remember { mutableStateOf(original?.optString("title") ?: "") }
    var url by remember { mutableStateOf(original?.optString("url") ?: "") }
    var username by remember { mutableStateOf(original?.optString("username") ?: "") }
    var password by remember { mutableStateOf(original?.optString("password") ?: "") }
    var mfaSecret by remember { mutableStateOf(original?.optString("mfaSecret") ?: "") }
    var mfaAlgorithm by remember { mutableStateOf(original?.optString("mfaAlgorithm", "totp")?.ifBlank { "totp" } ?: "totp") }
    var mfaDigits by remember { mutableStateOf((original?.optInt("mfaDigits", 6) ?: 6).toString()) }
    var mfaPeriod by remember { mutableStateOf((original?.optInt("mfaPeriod", 30) ?: 30).toString()) }
    var mfaHash by remember { mutableStateOf(original?.optString("mfaHash", "sha1")?.ifBlank { "sha1" } ?: "sha1") }
    var mfaCounter by remember { mutableStateOf((original?.optLong("mfaCounter", 0) ?: 0).toString()) }
    var token by remember { mutableStateOf(original?.optString("token") ?: "") }
    var notes by remember { mutableStateOf(original?.optString("notes") ?: "") }
    var tags by remember {
        mutableStateOf(original?.optJSONArray("tags")?.let { a -> (0 until a.length()).joinToString(", ") { a.optString(it) } } ?: "")
    }
    var favorite by remember { mutableStateOf(original?.optBoolean("favorite") ?: false) }
    var cardHolder by remember { mutableStateOf(original?.optString("cardHolder") ?: "") }
    var cardNumber by remember { mutableStateOf(Card.format(original?.optString("cardNumber"))) }
    var cardExpMonth by remember { mutableStateOf(original?.optString("cardExpMonth") ?: "") }
    var cardExpYear by remember { mutableStateOf(original?.optString("cardExpYear") ?: "") }
    var cardCvv by remember { mutableStateOf(original?.optString("cardCvv") ?: "") }
    var cardPin by remember { mutableStateOf(original?.optString("cardPin") ?: "") }
    var error by remember { mutableStateOf<String?>(null) }

    fun save() {
        if (title.isBlank()) { error = str(R.string.digite_um_titulo); return }
        if (type == "mfa" && mfaSecret.isNotBlank()) {
            try { Otp.base32Decode(mfaSecret) } catch (_: Exception) { error = str(R.string.segredo_mfa_invalido_base32); return }
        }
        val numero = Card.digits(cardNumber)
        val (expMes, expAno) = Card.normalizeExpiry(cardExpMonth, cardExpYear)
        if (type == "card") {
            if (numero.isNotEmpty() && numero.length !in 12..19) { error = str(R.string.cartao_numero_invalido); return }
            if ((cardExpMonth.isNotBlank() && expMes.isEmpty()) || (cardExpYear.isNotBlank() && expAno.isEmpty())) { error = str(R.string.cartao_validade_invalida); return }
        }
        val now = Vault.now()
        // Parte da entrada original (mantém campos que esta tela não edita: anexos, campos extras…)
        val e = original?.let { JSONObject(it.toString()) } ?: JSONObject().put("id", Vault.newId()).put("createdAt", now)
        val oldPass = original?.optString("password") ?: ""
        if (oldPass.isNotEmpty() && oldPass != password) {
            val hist = e.optJSONArray("passwordHistory") ?: JSONArray()
            hist.put(JSONObject().put("password", oldPass).put("changedAt", now))
            val trimmed = JSONArray()
            for (i in maxOf(0, hist.length() - 10) until hist.length()) trimmed.put(hist.get(i))
            e.put("passwordHistory", trimmed)
        }
        e.put("type", type)
            .put("title", title.trim())
            .put("url", url.trim())
            .put("username", username.trim())
            .put("password", password)
            .put("mfaSecret", mfaSecret.trim().replace(" ", ""))
            .put("mfaAlgorithm", mfaAlgorithm)
            .put("mfaDigits", mfaDigits.toIntOrNull() ?: 6)
            .put("mfaPeriod", mfaPeriod.toIntOrNull() ?: 30)
            .put("mfaHash", mfaHash)
            .put("mfaCounter", mfaCounter.toLongOrNull() ?: 0)
            .put("token", token.trim())
            .put("notes", notes.trim())
            .put("tags", JSONArray(tags.split(",").map { it.trim() }.filter { it.isNotEmpty() }))
            .put("favorite", favorite)
            .put("updatedAt", now)
        if (!e.has("linkedMfaId")) e.put("linkedMfaId", "")
        if (type == "card") {
            e.put("cardHolder", cardHolder.trim())
                .put("cardNumber", numero)
                .put("cardBrand", Card.brand(numero))
                .put("cardExpMonth", expMes)
                .put("cardExpYear", expAno)
                .put("cardCvv", cardCvv.trim())
                .put("cardPin", cardPin.trim())
        }
        scope.launch {
            Vault.upsert(e)
            onDone(e.getString("id"))
        }
    }

    Scaffold(topBar = {
        TopAppBar(
            title = { Text(if (original == null) str(R.string.nova_entrada) else str(R.string.editar)) },
            navigationIcon = { IconButton(onClick = { onDone(id) }) { Icon(Icons.AutoMirrored.Filled.ArrowBack, str(R.string.cancelar)) } },
            actions = { IconButton(onClick = ::save) { Icon(Icons.Default.Check, str(R.string.salvar)) } }
        )
    }) { pad ->
        Column(Modifier.padding(pad).imePadding().verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                listOf("login", "mfa", "token", "note", "card").forEach { t ->
                    FilterChip(selected = type == t, onClick = { type = t }, label = { Text(typeLabel(t)) },
                        leadingIcon = { Icon(typeIcon(t), null, Modifier.size(FilterChipDefaults.IconSize)) })
                }
            }
            if (error != null) ErrorBanner(error!!)
            OutlinedTextField(title, { title = it }, label = { Text(str(R.string.titulo)) }, singleLine = true, modifier = Modifier.fillMaxWidth())
            if (type == "login" || type == "token") {
                OutlinedTextField(url, { url = it }, label = { Text(str(R.string.site_url)) }, singleLine = true, modifier = Modifier.fillMaxWidth(),
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri))
            }
            if (type == "login") {
                OutlinedTextField(username, { username = it }, label = { Text(str(R.string.usuario_e_mail)) }, singleLine = true, modifier = Modifier.fillMaxWidth(),
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email))
                Row(verticalAlignment = Alignment.CenterVertically) {
                    PasswordField(password, { password = it }, str(R.string.senha), Modifier.weight(1f))
                    IconButton(onClick = { password = generatePassword() }) { Icon(Icons.Default.Casino, str(R.string.gerar_senha)) }
                }
            }
            if (type == "mfa") {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    OutlinedTextField(mfaSecret, { mfaSecret = it }, label = { Text(str(R.string.segredo_mfa_base32)) }, singleLine = true, modifier = Modifier.weight(1f))
                    IconButton(onClick = {
                        scope.launch {
                            try {
                                val raw = scanQr(activity) ?: return@launch
                                val o = Otp.parseOtpAuth(raw)
                                if (o == null) { error = str(R.string.esse_qr_code_nao_e_de); return@launch }
                                mfaSecret = o.secret
                                mfaAlgorithm = o.algorithm
                                mfaDigits = o.digits.toString()
                                mfaPeriod = o.period.toString()
                                mfaHash = o.hash
                                mfaCounter = o.counter.toString()
                                if (title.isBlank()) title = o.issuer.ifBlank { o.label }
                            } catch (e: Exception) { error = e.message }
                        }
                    }) { Icon(Icons.Default.QrCodeScanner, str(R.string.ler_qr_code)) }
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    FilterChip(selected = mfaAlgorithm == "totp", onClick = { mfaAlgorithm = "totp" }, label = { Text("TOTP") })
                    FilterChip(selected = mfaAlgorithm == "hotp", onClick = { mfaAlgorithm = "hotp" }, label = { Text("HOTP") })
                    listOf("sha1", "sha256", "sha512").forEach { h -> FilterChip(selected = mfaHash == h, onClick = { mfaHash = h }, label = { Text(h.uppercase()) }) }
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(mfaDigits, { mfaDigits = it }, label = { Text(str(R.string.digitos)) }, singleLine = true, modifier = Modifier.weight(1f),
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number))
                    if (mfaAlgorithm == "totp") OutlinedTextField(mfaPeriod, { mfaPeriod = it }, label = { Text(str(R.string.periodo_s)) }, singleLine = true,
                        modifier = Modifier.weight(1f), keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number))
                    else OutlinedTextField(mfaCounter, { mfaCounter = it }, label = { Text(str(R.string.contador)) }, singleLine = true,
                        modifier = Modifier.weight(1f), keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number))
                }
            }
            if (type == "token") PasswordField(token, { token = it }, "Token")
            if (type == "card") {
                OutlinedTextField(cardHolder, { cardHolder = it }, label = { Text(str(R.string.cartao_titular)) }, singleLine = true, modifier = Modifier.fillMaxWidth())
                val numero = Card.digits(cardNumber)
                OutlinedTextField(cardNumber, { cardNumber = Card.format(Card.digits(it).take(19)) }, label = { Text(str(R.string.cartao_numero)) },
                    singleLine = true, modifier = Modifier.fillMaxWidth(), keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                    supportingText = {
                        val marca = Card.BRANDS[Card.brand(numero)]
                        val aviso = if (numero.length >= 12 && !Card.luhn(numero)) str(R.string.cartao_confira_numero) else null
                        Text(listOfNotNull(marca, aviso).joinToString(" · "))
                    })
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(cardExpMonth, { cardExpMonth = it.filter { c -> c.isDigit() }.take(2) }, label = { Text(str(R.string.cartao_mes)) }, singleLine = true,
                        modifier = Modifier.weight(1f), keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number))
                    OutlinedTextField(cardExpYear, { cardExpYear = it.filter { c -> c.isDigit() }.take(4) }, label = { Text(str(R.string.cartao_ano)) }, singleLine = true,
                        modifier = Modifier.weight(1f), keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number))
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    PasswordField(cardCvv, { cardCvv = it.filter { c -> c.isDigit() }.take(4) }, str(R.string.cartao_cvv), Modifier.weight(1f))
                    PasswordField(cardPin, { cardPin = it.filter { c -> c.isDigit() }.take(12) }, str(R.string.cartao_pin), Modifier.weight(1f))
                }
            }
            OutlinedTextField(notes, { notes = it }, label = { Text(str(R.string.notas)) }, minLines = if (type == "note") 6 else 2, modifier = Modifier.fillMaxWidth())
            OutlinedTextField(tags, { tags = it }, label = { Text(str(R.string.tags_separadas_por_virgula)) }, singleLine = true, modifier = Modifier.fillMaxWidth())
            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth().padding(start = 4.dp)) {
                Icon(Icons.Default.Star, null, tint = if (favorite) Color(0xFFF5B301) else androidx.compose.material3.MaterialTheme.colorScheme.onSurfaceVariant)
                Spacer(Modifier.width(12.dp))
                Text(str(R.string.favorito), Modifier.weight(1f))
                Switch(favorite, { favorite = it })
            }
            if (original?.optJSONArray("attachments")?.length() ?: 0 > 0 || original?.optJSONArray("customFields")?.length() ?: 0 > 0) {
                Text(str(R.string.anexos_e_campos_extras_sao_mantidos), style = androidx.compose.material3.MaterialTheme.typography.bodySmall)
            }
            Button(onClick = ::save, modifier = Modifier.fillMaxWidth().height(52.dp)) { Text(str(R.string.salvar)) }
        }
    }
}
