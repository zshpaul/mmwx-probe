package com.mmwx.probe.widget

import com.mmwx.probe.widget.data.QuotaParser
import org.junit.Assert.*
import org.junit.Test

class QuotaModelsTest {
    @Test fun parsesAccountsAndClampsDisplay() {
        val snapshot = QuotaParser.parse("""{"updated_label":"12:34","accounts":[
            {"title":"Team","subtitle":"A","remaining_5h":72.5,"reset_5h_in":"1h 20m","remaining_7d":0},
            {"title":"Fly","kind":"flyapi","remaining_5h":"45","flyapi_daily":"4/10","remaining_7d":130,"flyapi_weekly":"30/70"}
        ]}""")
        assertEquals("12:34", snapshot.updatedLabel)
        assertEquals(2, snapshot.accounts.size)
        assertEquals("Team", snapshot.accounts[0].title)
        assertEquals(73, snapshot.accounts[0].remaining5h)
        assertEquals("1h 20m", snapshot.accounts[0].reset5hIn)
        assertEquals(0, snapshot.accounts[0].remaining7d)
        assertEquals("4/10", snapshot.accounts[1].flyapiDaily)
        assertEquals(100, snapshot.accounts[1].remaining7d)
    }

    @Test fun distinguishesEmptyMissingAndInvalid() {
        assertTrue(QuotaParser.parse("""{"accounts":[]}""").accounts.isEmpty())
        assertThrows(org.json.JSONException::class.java) { QuotaParser.parse("{}") }
        val account = QuotaParser.parse("""{"accounts":[{"remaining_5h":null,"remaining_7d":-1}]}""").accounts.single()
        assertNull(account.remaining5h)
        assertEquals(0, account.remaining7d)
        assertEquals(-1, QuotaParser.percent(Double.NaN))
    }
}
