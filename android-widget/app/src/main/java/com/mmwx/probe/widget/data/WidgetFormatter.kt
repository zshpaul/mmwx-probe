package com.mmwx.probe.widget.data

import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.roundToInt

object WidgetFormatter {
    private val speedUnits = arrayOf("B/s", "KB/s", "MB/s", "GB/s", "TB/s")
    private val byteUnits = arrayOf("B", "K", "M", "G", "T", "P")
    private val timeFormatter = DateTimeFormatter.ofPattern("HH:mm")

    fun formatSpeed(bps: Long?): String {
        if (bps == null || bps < 0) return "—"
        var amount = bps.toDouble()
        var unitIndex = 0
        while (amount >= 1024.0 && unitIndex < speedUnits.lastIndex) {
            amount /= 1024.0
            unitIndex++
        }
        return if (unitIndex >= 2) {
            String.format(Locale.US, "%.1f %s", amount, speedUnits[unitIndex])
        } else {
            String.format(Locale.US, "%.0f %s", amount, speedUnits[unitIndex])
        }
    }

    fun formatCompactBytes(bytes: Long?, unitBase: Int = 1024): String {
        if (bytes == null || bytes < 0) return "—"
        val base = if (unitBase == 1000) 1000.0 else 1024.0
        var amount = bytes.toDouble()
        var unitIndex = 0
        while (amount >= base && unitIndex < byteUnits.lastIndex) {
            amount /= base
            unitIndex++
        }
        return when {
            unitIndex <= 1 -> String.format(Locale.US, "%.0f%s", amount, byteUnits[unitIndex])
            amount >= 100.0 -> String.format(Locale.US, "%.0f%s", amount, byteUnits[unitIndex])
            else -> {
                val formatted = String.format(Locale.US, "%.1f", amount).removeSuffix(".0")
                "$formatted${byteUnits[unitIndex]}"
            }
        }
    }

    fun formatTraffic(
        usedBytes: Long?,
        totalBytes: Long?,
        unitBase: Int = 1024,
        trafficPct: Double? = null,
    ): String {
        if (usedBytes == null && totalBytes == null) {
            return if (trafficPct != null && trafficPct.isFinite()) {
                "${trafficPct.coerceIn(0.0, 100.0).roundToInt()}%"
            } else {
                "—"
            }
        }
        if (usedBytes == null && totalBytes != null && totalBytes > 0) {
            return "—/${formatCompactBytes(totalBytes, unitBase)}"
        }
        val usedText = formatCompactBytes(usedBytes, unitBase)
        return if (totalBytes != null && totalBytes > 0) {
            "$usedText/${formatCompactBytes(totalBytes, unitBase)}"
        } else {
            "$usedText/—"
        }
    }

    fun trafficProgressInt(
        trafficPct: Double?,
        usedBytes: Long? = null,
        totalBytes: Long? = null,
    ): Int {
        if (trafficPct != null && trafficPct.isFinite()) {
            return trafficPct.coerceIn(0.0, 100.0).roundToInt()
        }
        if (usedBytes != null && usedBytes >= 0 && totalBytes != null && totalBytes > 0) {
            return ((usedBytes.toDouble() / totalBytes.toDouble()) * 100.0)
                .coerceIn(0.0, 100.0)
                .roundToInt()
        }
        return 0
    }

    fun formatLatency(ms: Int?): String {
        if (ms == null || ms < 0) return "—"
        return ms.toString()
    }

    fun formatLoss(lossPct: Double?): String {
        if (lossPct == null || !lossPct.isFinite() || lossPct < 0) return "—"
        val clamped = lossPct.coerceIn(0.0, 100.0)
        val rounded1 = (clamped * 10.0).roundToInt() / 10.0
        return if (rounded1 % 1.0 == 0.0) {
            "${rounded1.toInt()}%"
        } else {
            String.format(Locale.US, "%.1f%%", rounded1)
        }
    }

    fun formatUpdatedClock(
        updatedMs: Long?,
        zoneId: ZoneId = ZoneId.systemDefault(),
    ): String {
        if (updatedMs == null || updatedMs <= 0) return "--:--"
        return Instant.ofEpochMilli(updatedMs).atZone(zoneId).format(timeFormatter)
    }

    fun flagOrFallback(node: WidgetNode): String {
        return node.flagEmoji?.takeIf { it.isNotBlank() } ?: "🌐"
    }
}
