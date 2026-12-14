package com.mmwx.probe.widget.data

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL

sealed class FetchResult {
    data class Success(val rawJson: String, val payload: WidgetSummaryResponse) : FetchResult()
    data class Failure(val message: String, val httpStatus: Int? = null) : FetchResult()
}

class WidgetApiClient {
    suspend fun fetchSummary(config: WidgetConfig): FetchResult = withContext(Dispatchers.IO) {
        val endpoint = WidgetModelsParser.buildSummaryEndpoint(config.baseUrl)
        val parsedUrl = try {
            URL(endpoint)
        } catch (err: Exception) {
            return@withContext FetchResult.Failure("服务地址格式无效")
        }

        if (parsedUrl.protocol != "https" &&
            parsedUrl.host != "127.0.0.1" &&
            parsedUrl.host != "10.0.2.2" &&
            parsedUrl.host != "localhost"
        ) {
            return@withContext FetchResult.Failure("仅支持 HTTPS 服务地址")
        }

        val connection = (parsedUrl.openConnection() as HttpURLConnection).apply {
            instanceFollowRedirects = false
            requestMethod = "GET"
            connectTimeout = CONNECT_TIMEOUT_MS
            readTimeout = READ_TIMEOUT_MS
            useCaches = false
            setRequestProperty("Accept", "application/json")
            setRequestProperty("Authorization", "Bearer ${config.token}")
            setRequestProperty("Cache-Control", "no-store")
        }

        try {
            val status = connection.responseCode
            val stream = if (status in 200..299) connection.inputStream else connection.errorStream
            val body = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() }.orEmpty()

            if (status !in 200..299) {
                val hint = when (status) {
                    401, 403 -> "Token 无效或未授权 ($status)"
                    404 -> "接口不存在，请升级 Worker ($status)"
                    502, 503 -> "探针服务暂不可用 ($status)"
                    else -> "请求失败 ($status)"
                }
                return@withContext FetchResult.Failure(hint, status)
            }

            require(!body.contains(config.token))
            val parsed = WidgetModelsParser.parseSummary(body)
            FetchResult.Success(body, parsed)
        } catch (err: IOException) {
            FetchResult.Failure("网络连接失败: ${err.message ?: "请检查网络"}")
        } catch (err: Exception) {
            FetchResult.Failure("响应解析失败: ${err.message ?: "JSON 无效"}")
        } finally {
            connection.disconnect()
        }
    }

    companion object {
        private const val CONNECT_TIMEOUT_MS = 10_000
        private const val READ_TIMEOUT_MS = 10_000
    }
}
