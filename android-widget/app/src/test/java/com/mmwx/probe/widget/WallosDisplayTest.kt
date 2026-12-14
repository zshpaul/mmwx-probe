package com.mmwx.probe.widget

import com.mmwx.probe.widget.data.WallosDisplay
import com.mmwx.probe.widget.data.WallosDueTier
import com.mmwx.probe.widget.data.WallosRenewal
import org.junit.Assert.assertEquals
import org.junit.Test
import java.math.BigDecimal
import java.time.LocalDate

class WallosDisplayTest {
    @Test fun dueThresholdsAndLabels() {
        for ((days, tier) in listOf(-1L to WallosDueTier.URGENT, 0L to WallosDueTier.URGENT,
            1L to WallosDueTier.URGENT, 3L to WallosDueTier.URGENT, 4L to WallosDueTier.SOON,
            7L to WallosDueTier.SOON, 8L to WallosDueTier.NORMAL, 30L to WallosDueTier.NORMAL,
            31L to WallosDueTier.FAR, null to WallosDueTier.FAR)) {
            assertEquals(tier, WallosDisplay.tier(days))
        }
        assertEquals("\u903e\u671f 1 \u5929", WallosDisplay.dueLabel(-1))
        assertEquals("\u4eca\u5929", WallosDisplay.dueLabel(0))
        assertEquals("\u660e\u5929", WallosDisplay.dueLabel(1))
        assertEquals("\u2014", WallosDisplay.dueLabel(null))
    }

    @Test fun amountsAndSummaryKeepCurrency() {
        val today = LocalDate.of(2026, 12, 12)
        val item = WallosRenewal("Fixture", today.plusDays(4), BigDecimal("12.500"), "TRY", true)
        assertEquals("12.5 TRY", WallosDisplay.amount(item.amount, item.currency))
        assertEquals("7 \u5929\u5185 1 \u9879\uff0c30 \u5929\u5408\u8ba1 12.5 TRY", WallosDisplay.summary(listOf(item), today))
        assertEquals("7 \u5929\u5185 2 \u9879", WallosDisplay.summary(listOf(item, item.copy(currency = "HKD")), today))
        assertEquals("\u2014", WallosDisplay.amount(null, "JPY"))
    }
}
