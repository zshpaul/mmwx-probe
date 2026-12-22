package com.mmwx.probe.widget

import com.mmwx.probe.widget.data.QuotaOrderStore
import com.mmwx.probe.widget.data.QuotaParser
import org.junit.Assert.*
import org.junit.Test

class QuotaModelsTest {
    @Test fun parsesAccountsAndClampsDisplay() {
        val snapshot = QuotaParser.parse("""{"updated_label":"12:34","accounts":[
            {"id":"codex:team","title":"Team","subtitle":"A","plan":"team","remaining_5h":72.5,"reset_5h_in":"1h 20m","remaining_7d":0,"stale":false},
            {"id":"flyapi:FlyAPI","title":"Fly","kind":"flyapi","remaining_5h":"45","flyapi_daily":"4/10","remaining_7d":130,"flyapi_weekly":"30/70","error":"Timeout"}
        ]}""")
        assertEquals("12:34", snapshot.updatedLabel)
        assertEquals(2, snapshot.accounts.size)
        assertEquals("Team", snapshot.accounts[0].title)
        assertEquals("team", snapshot.accounts[0].plan)
        assertEquals(73, snapshot.accounts[0].remaining5h)
        assertEquals("1h 20m", snapshot.accounts[0].reset5hIn)
        assertEquals(0, snapshot.accounts[0].remaining7d)
        assertFalse(snapshot.accounts[0].stale)
        assertEquals("4/10", snapshot.accounts[1].flyapiDaily)
        assertEquals(100, snapshot.accounts[1].remaining7d)
        assertEquals("Timeout", snapshot.accounts[1].error)
    }

    @Test fun distinguishesEmptyMissingAndInvalid() {
        assertTrue(QuotaParser.parse("""{"accounts":[]}""").accounts.isEmpty())
        assertThrows(org.json.JSONException::class.java) { QuotaParser.parse("{}") }
        val account = QuotaParser.parse("""{"accounts":[{"remaining_5h":null,"remaining_7d":-1}]}""").accounts.single()
        assertNull(account.remaining5h)
        assertEquals(0, account.remaining7d)
        assertEquals(-1, QuotaParser.percent(Double.NaN))
    }

    @Test fun evaluatesDubiasFingerprintRulesMatchingDesktop() {
        val upgradedSolOk = QuotaParser.parse("""{"accounts":[{
            "id":"codex:ok","title":"Codex",
            "dubias":{"checked_at":"2026-12-22T10:07:09+08:00","has_issue":false,"models":{
                "gpt-6.2-sol":{"label":"Sol","prediction":"gpt-6.3-astra","prediction_name":"GPT-6.3 Astra","probability":0.96,"decision":"scored","rank":2,"ok":true,"error":null},
                "gpt-6.3-astra":{"label":"Astra","prediction":"gpt-6.3-astra","prediction_name":"GPT-6.3 Astra","probability":0.91,"decision":"scored","rank":1,"ok":true,"error":null}
            }}
        }]}""").accounts.single()
        assertFalse(QuotaParser.dubiasHasIssue(upgradedSolOk))
        assertEquals("GPT-6.3 Astra", upgradedSolOk.dubias?.models?.get("gpt-6.2-sol")?.predictionName)

        val downgradedAstraFail = QuotaParser.parse("""{"accounts":[{
            "id":"codex:bad","title":"Codex",
            "dubias":{"has_issue":false,"models":{
                "gpt-6.3-astra":{"label":"Astra","prediction":"gpt-6.2-sol","decision":"scored","ok":true}
            }}
        }]}""").accounts.single()
        assertTrue(QuotaParser.dubiasHasIssue(downgradedAstraFail))

        val errorEntryFail = QuotaParser.parse("""{"accounts":[{
            "id":"codex:err","title":"Codex",
            "dubias":{"has_issue":false,"models":{
                "gpt-6.2-sol":{"label":"Sol","ok":true,"error":"probe timeout"}
            }}
        }]}""").accounts.single()
        assertTrue(QuotaParser.dubiasHasIssue(errorEntryFail))

        val fallbackFlag = QuotaParser.parse("""{"accounts":[{
            "id":"codex:flag","title":"Codex",
            "dubias":{"has_issue":true,"models":{}}
        }]}""").accounts.single()
        assertTrue(QuotaParser.dubiasHasIssue(fallbackFlag))
    }

    @Test fun sortsAccountsBySavedOrderAndAppendsUnknown() {
        val snapshot = QuotaParser.parse("""{"accounts":[
            {"id":"codex:a","title":"A"},
            {"id":"codex:b","title":"B"},
            {"id":"claude:c","title":"C"},
            {"id":"flyapi:FlyAPI","title":"Fly"}
        ]}""")
        assertEquals(listOf("codex:a", "codex:b", "claude:c", "flyapi:FlyAPI"), QuotaParser.sortAccounts(snapshot.accounts, emptyList()).map { it.id })
        val custom = listOf("flyapi:FlyAPI", "codex:b", "missing:id", "codex:b")
        assertEquals(listOf("flyapi:FlyAPI", "codex:b", "codex:a", "claude:c"), QuotaParser.sortAccounts(snapshot.accounts, custom).map { it.id })
        assertEquals(listOf("codex:b", "flyapi:FlyAPI"), QuotaOrderStore.sanitizeOrder(listOf(" codex:b ", "", "bad\nid", "codex:b", "flyapi:FlyAPI")))
        assertEquals(listOf("codex:b", "codex:a"), QuotaOrderStore.parseOrderJson("""["codex:b","codex:a"]"""))
        assertTrue(QuotaOrderStore.parseOrderJson("not-json").isEmpty())
    }
}
