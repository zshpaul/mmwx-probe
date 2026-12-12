package com.mmwx.probe.widget

import com.mmwx.probe.widget.data.WidgetFormatter
import com.mmwx.probe.widget.data.WidgetModelsParser
import com.mmwx.probe.widget.data.WidgetNode
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.ZoneOffset

class WidgetModelsAndFormatterTest {

    @Test
    fun parseSummaryParsesOnlineAndOfflineNodes() {
        val raw = """
            {
              "version": 1,
              "enabled": true,
              "title": "ZSH",
              "updated_at": "2026-12-12T07:05:00.000Z",
              "updated_ms": 1797059100000,
              "summary": {
                "online_count": 1,
                "total_count": 2,
                "download_bps": 2097152,
                "upload_bps": 524288
              },
              "nodes": [
                {
                  "id": "0",
                  "name": "香港 · 01",
                  "online": true,
                  "country_code": "HK",
                  "flag_emoji": "🇭🇰",
                  "region_label": "香港",
                  "os": "Debian 12",
                  "cpu_pct": 27.4,
                  "mem_pct": 50.0,
                  "disk_pct": 12.0,
                  "download_bps": 2097152,
                  "upload_bps": 524288,
                  "latency_ms": 49,
                  "loss_pct": 0.8
                },
                {
                  "id": "cfsm-2",
                  "name": "Backup",
                  "online": false,
                  "country_code": null,
                  "flag_emoji": null,
                  "region_label": null,
                  "os": null,
                  "cpu_pct": null,
                  "mem_pct": null,
                  "disk_pct": null,
                  "download_bps": null,
                  "upload_bps": null,
                  "latency_ms": null,
                  "loss_pct": null
                }
              ]
            }
        """.trimIndent()

        val parsed = WidgetModelsParser.parseSummary(raw)
        assertEquals(1, parsed.version)
        assertTrue(parsed.enabled)
        assertEquals(1, parsed.summary.onlineCount)
        assertEquals(2, parsed.summary.totalCount)
        assertEquals(2097152L, parsed.summary.downloadBps)
        assertEquals(2, parsed.nodes.size)

        val first = parsed.nodes[0]
        assertTrue(first.online)
        assertEquals("🇭🇰", first.flagEmoji)
        assertEquals(49, first.latencyMs)
        assertEquals(0.8, first.lossPct ?: -1.0, 0.001)

        val second = parsed.nodes[1]
        assertFalse(second.online)
        assertNull(second.flagEmoji)
        assertNull(second.latencyMs)
        assertEquals("🌐", WidgetFormatter.flagOrFallback(second))
    }

    @Test
    fun urlNormalizationAndPwaDeepLinkWork() {
        assertEquals("https://probe.example.com", WidgetModelsParser.normalizeBaseUrl("probe.example.com/"))
        assertEquals(
            "https://probe.example.com/api/widget/v1/summary",
            WidgetModelsParser.buildSummaryEndpoint("https://probe.example.com/"),
        )
        assertEquals(
            "https://probe.example.com/#server/cfsm-2",
            WidgetModelsParser.buildPwaUrl("probe.example.com", "cfsm-2"),
        )
        assertEquals(
            "https://probe.example.com/",
            WidgetModelsParser.buildPwaUrl("https://probe.example.com/"),
        )
    }

    @Test
    fun formattingMatchesProbeConventions() {
        assertEquals("—", WidgetFormatter.formatSpeed(null))
        assertEquals("512 KB/s", WidgetFormatter.formatSpeed(512 * 1024L))
        assertEquals("2.0 MB/s", WidgetFormatter.formatSpeed(2 * 1024 * 1024L))
        assertEquals("27%", WidgetFormatter.formatPercent(27.4))
        assertEquals(100, WidgetFormatter.progressInt(140.0))
        assertEquals("49ms", WidgetFormatter.formatLatency(49))
        assertEquals("0.8%", WidgetFormatter.formatLoss(0.8))
        assertEquals("07:05", WidgetFormatter.formatUpdatedClock(1797059100000L, ZoneOffset.UTC))
        assertEquals("刚刚", WidgetFormatter.formatFreshness(1797059100000L, 1797059102000L, ZoneOffset.UTC))
        assertEquals("12秒前", WidgetFormatter.formatFreshness(1797059100000L, 1797059112000L, ZoneOffset.UTC))
        assertEquals("5分钟前", WidgetFormatter.formatFreshness(1797059100000L, 1797059400000L, ZoneOffset.UTC))
        assertEquals("07:05", WidgetFormatter.formatFreshness(1797059100000L, 1797063000000L, ZoneOffset.UTC))
    }
}
