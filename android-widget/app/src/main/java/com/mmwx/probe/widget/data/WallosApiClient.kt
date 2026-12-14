package com.mmwx.probe.widget.data

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.net.URL
import java.net.URLEncoder
import java.time.LocalDate
import javax.net.ssl.HttpsURLConnection

internal sealed interface WallosFetchResult {
    data class Success(val renewals: List<WallosRenewal>) : WallosFetchResult
    data class Failure(val message: String) : WallosFetchResult
}

internal object WallosApiClient {
    private const val API = "https://wallos.zsh-web.uk/api/"

    suspend fun fetch(credential: String): WallosFetchResult = withContext(Dispatchers.IO) {
        if (credential.length !in 1..512 || credential.any { it.code !in 33..126 }) {
            return@withContext WallosFetchResult.Failure("Wallos 凭据格式无效")
        }
        try {
            val subscriptions = post("subscriptions/get_subscriptions.php", credential)
            val currencies = post("currencies/get_currencies.php", credential)
            WallosFetchResult.Success(parseWallosRenewals(subscriptions, currencies))
        } catch (_: WallosAuthException) {
            WallosFetchResult.Failure("Wallos 凭据无效或已失效")
        } catch (_: Exception) {
            WallosFetchResult.Failure("无法读取 Wallos，请稍后重试")
        }
    }

    private fun post(path: String, credential: String): JSONObject {
        val payload = "api_key=${URLEncoder.encode(credential, "UTF-8")}".toByteArray()
        val connection = URL(API + path).openConnection() as HttpsURLConnection
        try {
            connection.instanceFollowRedirects = false
            connection.requestMethod = "POST"
            connection.doOutput = true
            connection.useCaches = false
            connection.connectTimeout = 10_000
            connection.readTimeout = 15_000
            connection.setRequestProperty("Content-Type", "application/x-www-form-urlencoded; charset=UTF-8")
            connection.setRequestProperty("Accept", "application/json")
            connection.setRequestProperty("Cache-Control", "no-store")
            connection.setFixedLengthStreamingMode(payload.size)
            connection.outputStream.use { it.write(payload) }
            val status = connection.responseCode
            if (status == 401 || status == 403) throw WallosAuthException()
            require(status == 200)
            val text = connection.inputStream.bufferedReader().use { it.readText() }
            require(!text.contains(credential))
            return JSONObject(text).also(::requireWallosSuccess)
        } finally {
            connection.disconnect()
        }
    }
}

internal class WallosAuthException : Exception()

private fun requireWallosSuccess(response: JSONObject) {
    if (response.opt("success") == true) return
    if (response.optString("title") in setOf("Invalid API key", "Missing parameters")) throw WallosAuthException()
    throw IllegalArgumentException("Wallos request failed")
}

internal fun parseWallosRenewals(
    subscriptions: JSONObject,
    currencies: JSONObject,
    today: LocalDate = LocalDate.now(),
): List<WallosRenewal> {
    requireWallosSuccess(subscriptions)
    requireWallosSuccess(currencies)
    val codes = currencies.getJSONArray("currencies").objects().mapNotNull { item ->
        val id = item.field("id") ?: return@mapNotNull null
        val code = item.field("code")?.takeIf { it.matches(Regex("[A-Za-z]{3}")) } ?: return@mapNotNull null
        id to code
    }.toMap()
    return subscriptions.getJSONArray("subscriptions").objects().mapNotNull { item ->
        val inactive = item.field("inactive")
        if (inactive != "0") return@mapNotNull null
        val name = item.field("name")?.take(96) ?: return@mapNotNull null
        val date = item.field("next_payment")?.let { runCatching { LocalDate.parse(it) }.getOrNull() }
        val cancelled = sequenceOf("cancelation_date", "cancellation_date").mapNotNull(item::field)
            .mapNotNull { runCatching { LocalDate.parse(it) }.getOrNull() }
            .any { it <= today || (date != null && it <= date) }
        if (cancelled || (date != null && date < today)) return@mapNotNull null
        WallosRenewal(name, date, item.field("price")?.toBigDecimalOrNull(), codes[item.field("currency_id")], true, item.field("logo"))
    }.toList()
}

private fun JSONObject.field(key: String): String? = opt(key)?.takeUnless { it == JSONObject.NULL }
    ?.toString()?.trim()?.takeIf { it.isNotEmpty() }

private fun JSONArray.objects() = (0 until length()).asSequence().mapNotNull(::optJSONObject)
