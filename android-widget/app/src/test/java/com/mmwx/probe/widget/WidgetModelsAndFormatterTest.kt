package com.mmwx.probe.widget

import com.mmwx.probe.widget.data.NavigationDecision
import com.mmwx.probe.widget.data.WebNavigationPolicy
import com.mmwx.probe.widget.data.WidgetFormatter
import com.mmwx.probe.widget.data.WidgetModelsParser
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.ZoneOffset

class WidgetModelsAndFormatterTest {

    @Test
    fun parseSummaryParsesServerCfsmAndClientNodes() {
        val raw = """
            {
              "version": 1,
              "enabled": true,
              "title": "ZSH",
              "updated_at": "2026-12-12T07:05:00.000Z",
              "updated_ms": 1797059100000,
              "summary": {
                "online_count": 2,
                "total_count": 3,
                "download_bps": 2097152,
                "upload_bps": 524288
              },
              "nodes": [
                {
                  "id": "0",
                  "kind": "server",
                  "name": "KUROIT-US",
                  "online": true,
                  "country_code": "US",
                  "flag_emoji": "🇺🇸",
                  "traffic_used_bytes": 140726566488,
                  "traffic_total_bytes": 2199023255552,
                  "traffic_unit_base": 1024,
                  "traffic_pct": 6.4,
                  "latency_ms": 49,
                  "loss_pct": 0.0
                },
                {
                  "id": "cfsm-1",
                  "kind": "cfsm",
                  "name": "COGENT-US",
                  "online": true,
                  "country_code": "US",
                  "flag_emoji": "🇺🇸",
                  "traffic_used_bytes": 14751521163,
                  "traffic_total_bytes": 100000000000,
                  "traffic_unit_base": 1000,
                  "traffic_pct": 14.8,
                  "latency_ms": 202,
                  "loss_pct": 0.5
                },
                {
                  "id": "client:bwh",
                  "kind": "client",
                  "name": "BWH-US",
                  "online": false,
                  "country_code": null,
                  "flag_emoji": null,
                  "traffic_used_bytes": null,
                  "traffic_total_bytes": null,
                  "traffic_unit_base": 1024,
                  "traffic_pct": null,
                  "latency_ms": null,
                  "loss_pct": null
                }
              ]
            }
        """.trimIndent()

        val parsed = WidgetModelsParser.parseSummary(raw)
        assertEquals(1, parsed.version)
        assertTrue(parsed.enabled)
        assertEquals(2, parsed.summary.onlineCount)
        assertEquals(3, parsed.summary.totalCount)
        assertEquals(2097152L, parsed.summary.downloadBps)
        assertEquals(3, parsed.nodes.size)

        val first = parsed.nodes[0]
        assertTrue(first.online)
        assertEquals("server", first.kind)
        assertEquals("🇺🇸", first.flagEmoji)
        assertEquals(1024, first.trafficUnitBase)
        assertEquals(49, first.latencyMs)
        assertEquals(0.0, first.lossPct ?: -1.0, 0.001)

        val second = parsed.nodes[1]
        assertEquals("cfsm", second.kind)
        assertEquals(1000, second.trafficUnitBase)

        val third = parsed.nodes[2]
        assertFalse(third.online)
        assertNull(third.flagEmoji)
        assertNull(third.latencyMs)
        assertEquals("🌐", WidgetFormatter.flagOrFallback(third))
    }

    @Test
    fun urlNormalizationAndPwaUrlWork() {
        assertEquals("https://probe.example.com", WidgetModelsParser.normalizeBaseUrl("probe.example.com/"))
        assertEquals(
            "https://probe.example.com/api/widget/v1/summary",
            WidgetModelsParser.buildSummaryEndpoint("https://probe.example.com/"),
        )
        assertEquals(
            "https://probe.example.com/",
            WidgetModelsParser.buildPwaUrl("probe.example.com"),
        )
    }

    @Test
    fun formattingMatchesProbeConventions() {
        assertEquals("—", WidgetFormatter.formatSpeed(null))
        assertEquals("512 KB/s", WidgetFormatter.formatSpeed(512 * 1024L))
        assertEquals("2.0 MB/s", WidgetFormatter.formatSpeed(2 * 1024 * 1024L))
        assertEquals("131G/2T", WidgetFormatter.formatTraffic(140726566488L, 2199023255552L, 1024))
        assertEquals("14.8G/100G", WidgetFormatter.formatTraffic(14751521163L, 100000000000L, 1000))
        assertEquals("678M/400G", WidgetFormatter.formatTraffic(710569661L, 429496729600L, 1024))
        assertEquals("131G/—", WidgetFormatter.formatTraffic(140726566488L, null, 1024))
        assertEquals("—/100G", WidgetFormatter.formatTraffic(null, 100000000000L, 1000))
        assertEquals("—", WidgetFormatter.formatTraffic(null, null, 1024))
        assertEquals("42%", WidgetFormatter.formatTraffic(null, null, 1024, 42.3))

        assertEquals(15, WidgetFormatter.trafficProgressInt(14.8))
        assertEquals(0, WidgetFormatter.trafficProgressInt(-5.0))
        assertEquals(100, WidgetFormatter.trafficProgressInt(140.0))
        assertEquals(0, WidgetFormatter.trafficProgressInt(Double.NaN))
        assertEquals(0, WidgetFormatter.trafficProgressInt(null, 140726566488L, null))
        assertEquals(50, WidgetFormatter.trafficProgressInt(null, 500L, 1000L))
        assertEquals("49", WidgetFormatter.formatLatency(49))
        assertEquals("0%", WidgetFormatter.formatLoss(0.0))
        assertEquals("0.8%", WidgetFormatter.formatLoss(0.8))
        assertEquals("07:05", WidgetFormatter.formatUpdatedClock(1797059100000L, ZoneOffset.UTC))
    }

    @Test
    fun navigationPolicyEnforcesHttpsAndHandlesPasskeyAndExternalLinks() {
        assertTrue(WebNavigationPolicy.isAllowedAppUrl("https://probe.example.com"))
        assertTrue(WebNavigationPolicy.isAllowedAppUrl("http://127.0.0.1:8787"))
        assertTrue(WebNavigationPolicy.isAllowedAppUrl("http://10.0.2.2:8787"))
        assertFalse(WebNavigationPolicy.isAllowedAppUrl("http://probe.example.com"))
        assertFalse(WebNavigationPolicy.isAllowedAppUrl("file:///etc/passwd"))
        assertFalse(WebNavigationPolicy.isAllowedAppUrl("javascript:alert(1)"))
        for (url in listOf("https://zsh-web.uk/quota/", "https://probe.zsh-web.uk/", "https://wallos.zsh-web.uk/")) {
            assertEquals(NavigationDecision.ALLOW_IN_WEBVIEW, WebNavigationPolicy.decideNavigation("https://zsh-web.uk", url))
        }
        for (url in listOf("https://ora-mobile.zsh-web.uk/", "https://papers.zsh-web.uk/", "https://monitor.zsh-web.uk:8443/")) {
            assertEquals(NavigationDecision.OPEN_EXTERNAL_BROWSER, WebNavigationPolicy.decideNavigation("https://zsh-web.uk", url))
        }

        assertEquals(
            NavigationDecision.ALLOW_IN_WEBVIEW,
            WebNavigationPolicy.decideNavigation("https://probe.example.com", "https://probe.example.com/#/server/0"),
        )
        assertEquals(
            NavigationDecision.BLOCK,
            WebNavigationPolicy.decideNavigation(
                "https://probe.example.com",
                "https://panel.example.com/#mmwx_token=abc",
            ),
        )
        assertEquals(
            NavigationDecision.OPEN_EXTERNAL_BROWSER,
            WebNavigationPolicy.decideNavigation(
                "https://probe.example.com",
                "https://panel.example.com/login",
                isRedirect = true,
            ),
        )
        assertEquals(
            NavigationDecision.OPEN_EXTERNAL_BROWSER,
            WebNavigationPolicy.decideNavigation("https://probe.example.com", "https://github.com/zshpaul/mmwx-probe"),
        )
        assertEquals(
            NavigationDecision.BLOCK,
            WebNavigationPolicy.decideNavigation("https://probe.example.com", "javascript:alert(1)"),
        )
        assertEquals(
            NavigationDecision.BLOCK,
            WebNavigationPolicy.decideNavigation("https://probe.example.com", "file:///android_asset/index.html"),
        )
    }
}
