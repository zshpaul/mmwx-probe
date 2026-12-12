package com.mmwx.probe.widget.data

import org.json.JSONArray
import org.json.JSONObject

data class WidgetSummaryStats(
    val onlineCount: Int,
    val totalCount: Int,
    val downloadBps: Long?,
    val uploadBps: Long?,
)

data class WidgetNode(
    val id: String,
    val name: String,
    val online: Boolean,
    val countryCode: String?,
    val flagEmoji: String?,
    val regionLabel: String?,
    val os: String?,
    val cpuPct: Double?,
    val memPct: Double?,
    val diskPct: Double?,
    val downloadBps: Long?,
    val uploadBps: Long?,
    val latencyMs: Int?,
    val lossPct: Double?,
)

data class WidgetSummaryResponse(
    val version: Int,
    val enabled: Boolean,
    val title: String,
    val updatedAt: String,
    val updatedMs: Long,
    val summary: WidgetSummaryStats,
    val nodes: List<WidgetNode>,
)

data class WidgetConfig(
    val baseUrl: String,
    val token: String,
    val refreshMinutes: Int = DEFAULT_REFRESH_MINUTES,
) {
    val isValid: Boolean
        get() = baseUrl.isNotBlank() && token.isNotBlank()

    companion object {
        const val DEFAULT_REFRESH_MINUTES = 15
    }
}

object WidgetModelsParser {
    fun parseSummary(rawJson: String): WidgetSummaryResponse {
        val root = JSONObject(rawJson)
        val version = root.optInt("version", 0)
        if (version != 1) {
            throw IllegalArgumentException("Unsupported widget payload version: $version")
        }

        val summaryObj = root.getJSONObject("summary")
        val summary = WidgetSummaryStats(
            onlineCount = summaryObj.optInt("online_count", 0),
            totalCount = summaryObj.optInt("total_count", 0),
            downloadBps = summaryObj.optNullableLong("download_bps"),
            uploadBps = summaryObj.optNullableLong("upload_bps"),
        )

        val nodesArray = root.optJSONArray("nodes") ?: JSONArray()
        val nodes = buildList(nodesArray.length()) {
            for (index in 0 until nodesArray.length()) {
                val item = nodesArray.getJSONObject(index)
                add(
                    WidgetNode(
                        id = item.optString("id", index.toString()),
                        name = item.optString("name", "节点 ${index + 1}"),
                        online = item.optBoolean("online", false),
                        countryCode = item.optNullableString("country_code"),
                        flagEmoji = item.optNullableString("flag_emoji"),
                        regionLabel = item.optNullableString("region_label"),
                        os = item.optNullableString("os"),
                        cpuPct = item.optNullableDouble("cpu_pct"),
                        memPct = item.optNullableDouble("mem_pct"),
                        diskPct = item.optNullableDouble("disk_pct"),
                        downloadBps = item.optNullableLong("download_bps"),
                        uploadBps = item.optNullableLong("upload_bps"),
                        latencyMs = item.optNullableInt("latency_ms"),
                        lossPct = item.optNullableDouble("loss_pct"),
                    ),
                )
            }
        }

        return WidgetSummaryResponse(
            version = version,
            enabled = root.optBoolean("enabled", true),
            title = root.optString("title", "cfmonitor").ifBlank { "cfmonitor" },
            updatedAt = root.optString("updated_at", ""),
            updatedMs = root.optLong("updated_ms", System.currentTimeMillis()),
            summary = summary,
            nodes = nodes,
        )
    }

    fun normalizeBaseUrl(rawUrl: String): String {
        val trimmed = rawUrl.trim().trimEnd('/')
        if (trimmed.isEmpty()) return ""
        return if (trimmed.startsWith("https://", ignoreCase = true) ||
            trimmed.startsWith("http://", ignoreCase = true)
        ) {
            trimmed
        } else {
            "https://$trimmed"
        }
    }

    fun buildSummaryEndpoint(baseUrl: String): String {
        val normalized = normalizeBaseUrl(baseUrl)
        return "$normalized/api/widget/v1/summary"
    }

    fun buildPwaUrl(baseUrl: String, nodeId: String? = null): String {
        val normalized = normalizeBaseUrl(baseUrl)
        if (normalized.isEmpty()) return ""
        return if (nodeId.isNullOrBlank()) {
            "$normalized/"
        } else {
            "$normalized/#server/$nodeId"
        }
    }

    private fun JSONObject.optNullableString(key: String): String? {
        if (!has(key) || isNull(key)) return null
        return optString(key).takeIf { it.isNotBlank() }
    }

    private fun JSONObject.optNullableDouble(key: String): Double? {
        if (!has(key) || isNull(key)) return null
        val value = optDouble(key, Double.NaN)
        return value.takeIf { it.isFinite() }
    }

    private fun JSONObject.optNullableInt(key: String): Int? {
        if (!has(key) || isNull(key)) return null
        val value = optDouble(key, Double.NaN)
        return if (value.isFinite()) value.toInt() else null
    }

    private fun JSONObject.optNullableLong(key: String): Long? {
        if (!has(key) || isNull(key)) return null
        val value = optDouble(key, Double.NaN)
        return if (value.isFinite() && value >= 0) value.toLong() else null
    }
}
