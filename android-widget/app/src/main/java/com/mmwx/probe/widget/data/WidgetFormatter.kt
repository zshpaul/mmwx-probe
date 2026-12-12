package com.mmwx.probe.widget.data

import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.roundToInt

object WidgetFormatter {
    private val units = arrayOf("B/s", "KB/s", "MB/s", "GB/s", "TB/s")
    private val timeFormatter = DateTimeFormatter.ofPattern("HH:mm")

    fun formatSpeed(bps: Long?): String {
        if (bps == null || bps < 0) return "—"
        var amount = bps.toDouble()
        var unitIndex = 0
        while (amount >= 1024.0 && unitIndex < units.lastIndex) {
            amount /= 1024.0
            unitIndex++
        }
        return if (unitIndex >= 2) {
            String.format(Locale.US, "%.1f %s", amount, units[unitIndex])
        } else {
            String.format(Locale.US, "%.0f %s", amount, units[unitIndex])
        }
    }

    fun formatPercent(pct: Double?): String {
        if (pct == null || !pct.isFinite()) return "—"
        val clamped = pct.coerceIn(0.0, 100.0)
        return "${clamped.roundToInt()}%"
    }

    fun progressInt(pct: Double?): Int {
        if (pct == null || !pct.isFinite()) return 0
        return pct.coerceIn(0.0, 100.0).roundToInt()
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

    fun formatFreshness(
        updatedMs: Long?,
        nowMs: Long = System.currentTimeMillis(),
        zoneId: ZoneId = ZoneId.systemDefault(),
    ): String {
        if (updatedMs == null || updatedMs <= 0) return "--:--"
        val ageMs = (nowMs - updatedMs).coerceAtLeast(0L)
        val ageSec = ageMs / 1000L
        return when {
            ageSec < 5L -> "刚刚"
            ageSec < 60L -> "${ageSec}秒前"
            ageSec < 3600L -> "${ageSec / 60L}分钟前"
            else -> formatUpdatedClock(updatedMs, zoneId)
        }
    }

    fun flagOrFallback(node: WidgetNode): String {
        return node.flagEmoji?.takeIf { it.isNotBlank() } ?: "🌐"
    }
}
