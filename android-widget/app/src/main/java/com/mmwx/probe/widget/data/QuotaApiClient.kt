package com.mmwx.probe.widget.data

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.net.URL
import javax.net.ssl.HttpsURLConnection

sealed class QuotaFetchResult {
    class Success(val snapshot: QuotaSnapshot, val json: String) : QuotaFetchResult()
    class Failure(val message: String, val expired: Boolean = false) : QuotaFetchResult()
}

class QuotaApiClient {
    suspend fun fetch(token: String, force: Boolean = false): QuotaFetchResult = withContext(Dispatchers.IO) {
        if (token.isBlank() || token.any { it.code !in 33..126 }) {
            return@withContext QuotaFetchResult.Failure("请检查额度令牌格式", true)
        }
        val suffix = if (force) "?refresh=1" else ""
        try {
            val connection = URL("https://zsh-web.uk/quota/quota-widget.json$suffix").openConnection() as HttpsURLConnection
            try {
                connection.instanceFollowRedirects = false
                connection.connectTimeout = 10000
                connection.readTimeout = 20000
                connection.useCaches = false
                connection.setRequestProperty("Accept", "application/json")
                connection.setRequestProperty("Authorization", "Bearer $token")
                connection.setRequestProperty("Cache-Control", "no-store")
                when (val status = connection.responseCode) {
                    401, 403 -> QuotaFetchResult.Failure("令牌无效或过期，点此重新设置", true)
                    200 -> {
                        val body = connection.inputStream.bufferedReader().use { it.readText() }
                        require(!body.contains(token))
                        QuotaFetchResult.Success(QuotaParser.parse(body), body)
                    }
                    else -> QuotaFetchResult.Failure("读取失败 ($status)，请刷新")
                }
            } finally {
                connection.disconnect()
            }
        } catch (_: Exception) {
            QuotaFetchResult.Failure("网络或数据异常，请刷新")
        }
    }
}
