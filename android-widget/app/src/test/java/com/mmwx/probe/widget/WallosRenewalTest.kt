package com.mmwx.probe.widget

import com.mmwx.probe.widget.data.WallosRenewal
import com.mmwx.probe.widget.data.WallosAuthException
import com.mmwx.probe.widget.data.parseWallosRenewals
import com.mmwx.probe.widget.data.upcomingWallosRenewals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test
import org.json.JSONObject
import java.math.BigDecimal
import java.time.LocalDate

class WallosRenewalTest {
    private val currencies = JSONObject("""{"success":true,"currencies":[{"id":9,"code":"HKD"}]}""")

    @Test fun parsesCalendarDatesAndOriginalAmounts() {
        val data = JSONObject("""{"success":true,"subscriptions":[
          {"name":"Manual renewal","inactive":"0","auto_renew":0,"next_payment":"2026-12-19","price":"12.30","currency_id":9,"cancelation_date":"2026-12-20"},
          {"name":"Disabled","inactive":1},
          {"name":"Cancelled","inactive":0,"cancelation_date":"2025-01-01"},
          {"name":"Cancellation before renewal","inactive":0,"next_payment":"2026-12-19","cancellation_date":"2026-12-18"},
          {"name":"Unknown","inactive":0,"next_payment":"bad","currency_id":99}
        ]}""")
        val items = upcomingWallosRenewals(parseWallosRenewals(data, currencies, LocalDate.of(2026, 12, 12)), 5)
        assertEquals(listOf("Manual renewal", "Unknown"), items.map { it.name })
        assertEquals(LocalDate.of(2026, 12, 19), items.first().nextPayment)
        assertEquals("12.30 HKD", items.first().displayAmount())
        assertNull(items.last().nextPayment)
        assertNull(items.last().currency)
    }

    @Test fun rejectsApiErrorsInSuccessfulHttpResponses() {
        assertThrows(WallosAuthException::class.java) {
            parseWallosRenewals(JSONObject("""{"success":false,"title":"Invalid API key"}"""), currencies)
        }
    }

    @Test fun excludesInactiveAndKeepsOriginalCurrency() {
        fun renewal(name: String, day: Int, currency: String, active: Boolean = true): WallosRenewal =
            WallosRenewal(name, LocalDate.of(2026, 12, day), BigDecimal("1.20"), currency, active)
        val items = listOf(renewal("Later", 20, "HKD"), renewal("Inactive", 13, "USD", false), renewal("Next", 14, "JPY"))
        val selected = upcomingWallosRenewals(items, 2)
        assertEquals(listOf("Next", "Later"), selected.map { it.name })
        assertEquals(listOf("1.20 JPY", "1.20 HKD"), selected.map { it.displayAmount() })
        assertEquals("Next", upcomingWallosRenewals(items, 1).single().name)
    }
}
