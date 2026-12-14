package com.mmwx.probe.widget.data

import java.math.BigDecimal
import java.math.RoundingMode
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.time.temporal.ChronoUnit
import java.util.Locale

internal enum class WallosDueTier { URGENT, SOON, NORMAL, FAR }

internal object WallosDisplay {
    private val dateFormat = DateTimeFormatter.ofPattern("M月d日 E", Locale.CHINA)

    fun days(today: LocalDate, next: LocalDate?): Long? = next?.let { ChronoUnit.DAYS.between(today, it) }

    fun tier(days: Long?) = when {
        days == null -> WallosDueTier.FAR
        days <= 3 -> WallosDueTier.URGENT
        days <= 7 -> WallosDueTier.SOON
        days <= 30 -> WallosDueTier.NORMAL
        else -> WallosDueTier.FAR
    }

    fun dueLabel(days: Long?) = when {
        days == null -> "—"
        days < 0 -> "逾期 ${-days} 天"
        days == 0L -> "今天"
        days == 1L -> "明天"
        else -> "$days 天"
    }

    fun date(value: LocalDate?) = value?.format(dateFormat) ?: "日期未知"

    fun amount(value: BigDecimal?, currency: String?): String {
        val number = value?.setScale(2, RoundingMode.HALF_UP)?.stripTrailingZeros()?.toPlainString() ?: return "—"
        val symbol = when (currency) {
            "CNY", "JPY" -> "¥"
            "USD" -> "$"
            "EUR" -> "€"
            "GBP" -> "£"
            "HKD" -> "HK$"
            else -> null
        }
        return if (symbol != null) "$symbol$number" else "$number ${currency ?: "—"}"
    }

    fun columns(width: Int) = if (width >= 330) 3 else 2
    fun rows(height: Int) = if (height >= 254) 2 else 1

    fun tileDate(value: LocalDate?) = value?.format(DateTimeFormatter.ofPattern("M月 d", Locale.CHINA)) ?: "日期未知"

    fun tileAmount(value: BigDecimal?, currency: String?): String {
        if (currency == "JPY" && value != null) return "JP¥${value.stripTrailingZeros().toPlainString()}"
        return amount(value?.setScale(2, RoundingMode.HALF_UP), currency).let {
            when {
                value == null -> it
                currency == "CNY" -> "¥${value.setScale(2, RoundingMode.HALF_UP).toPlainString()}"
                else -> it
            }
        }
    }

    fun summary(items: List<WallosRenewal>, today: LocalDate): String {
        val active = items.filter { it.active }
        val week = active.count { days(today, it.nextPayment) in 0L..7L }
        val month = active.filter { days(today, it.nextPayment) in 0L..30L }
        val base = if (week > 0) "7 天内 $week 项" else "共 ${active.size} 项订阅"
        val currency = month.firstOrNull()?.currency ?: return base
        if (month.any { it.currency != currency || it.amount == null }) return base
        return "$base，30 天合计 ${amount(month.fold(BigDecimal.ZERO) { sum, item -> sum + requireNotNull(item.amount) }, currency)}"
    }
}
