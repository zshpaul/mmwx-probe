package com.mmwx.probe.widget.data

import java.math.BigDecimal
import java.time.LocalDate

internal data class WallosRenewal(
    val name: String,
    val nextPayment: LocalDate?,
    val amount: BigDecimal?,
    val currency: String?,
    val active: Boolean,
    val logo: String? = null,
) {
    fun displayAmount() = "${amount?.toPlainString() ?: "?"} ${currency ?: "?"}"
}

internal fun upcomingWallosRenewals(items: List<WallosRenewal>, limit: Int): List<WallosRenewal> =
    items.asSequence().filter { it.active }.sortedBy { it.nextPayment ?: LocalDate.MAX }.take(limit).toList()
