package com.mmwx.probe.widget.data

import java.net.URI

enum class NavigationDecision {
    ALLOW_IN_WEBVIEW,
    OPEN_EXTERNAL_BROWSER,
    BLOCK,
}

object WebNavigationPolicy {
    private val localDebugHosts = setOf("localhost", "127.0.0.1", "10.0.2.2")

    private val internalOrigins = listOf(
        "https://zsh-web.uk", "https://probe.zsh-web.uk", "https://mmw.zsh-web.uk",
        "https://wallos.zsh-web.uk", "https://papers.zsh-web.uk", "https://monitor.zsh-web.uk:8443",
        "https://ora-mobile.zsh-web.uk", "https://zsh-web.cloudflareaccess.com",
    ).map(::URI)

    fun basicOrigin(url: String?, challengeHost: String, realm: String): String? {
        val expected = when (realm) {
            "Private Research Library" -> "https://papers.zsh-web.uk"
            "Private Monitor" -> "https://monitor.zsh-web.uk:8443"
            else -> return null
        }
        val origin = URI(expected)
        val actual = url?.let(::parseUri) ?: return null
        return expected.takeIf { actual.rawUserInfo == null && isSameOrigin(origin, actual) &&
            (challengeHost.equals(origin.host, true) || challengeHost.equals(origin.rawAuthority, true)) }
    }

    fun isAllowedAppUrl(rawUrl: String): Boolean {
        val uri = parseUri(rawUrl) ?: return false
        val scheme = uri.scheme?.lowercase() ?: return false
        val host = uri.host?.lowercase() ?: return false
        return when (scheme) {
            "https" -> host.isNotBlank()
            "http" -> host in localDebugHosts
            else -> false
        }
    }

    fun decideNavigation(
        configuredBaseUrl: String,
        targetUrl: String,
        isRedirect: Boolean = false,
    ): NavigationDecision {
        val target = parseUri(targetUrl) ?: return NavigationDecision.BLOCK
        val targetScheme = target.scheme?.lowercase() ?: return NavigationDecision.BLOCK
        val targetHost = target.host?.lowercase()

        if (targetScheme != "https" && targetScheme != "http") {
            return NavigationDecision.BLOCK
        }
        if (targetHost.isNullOrBlank()) {
            return NavigationDecision.BLOCK
        }

        val base = parseUri(WidgetModelsParser.normalizeBaseUrl(configuredBaseUrl))
        if (base != null && isSameOrigin(base, target)) {
            return NavigationDecision.ALLOW_IN_WEBVIEW
        }

        if (target.rawUserInfo != null) return NavigationDecision.BLOCK
        if (internalOrigins.any { isSameOrigin(it, target) }) return NavigationDecision.ALLOW_IN_WEBVIEW

        if (target.rawFragment?.contains("mmwx_token=") == true) return NavigationDecision.BLOCK
        return NavigationDecision.OPEN_EXTERNAL_BROWSER
    }

    private fun isSameOrigin(base: URI, target: URI): Boolean {
        val baseScheme = base.scheme?.lowercase() ?: return false
        val targetScheme = target.scheme?.lowercase() ?: return false
        val baseHost = base.host?.lowercase() ?: return false
        val targetHost = target.host?.lowercase() ?: return false
        if (baseScheme != targetScheme || baseHost != targetHost) return false
        return effectivePort(baseScheme, base.port) == effectivePort(targetScheme, target.port)
    }

    private fun effectivePort(scheme: String, port: Int): Int {
        if (port > 0) return port
        return if (scheme == "https") 443 else 80
    }

    private fun parseUri(raw: String): URI? {
        val trimmed = raw.trim()
        if (trimmed.isEmpty()) return null
        return runCatching { URI(trimmed) }.getOrNull()
    }
}
