package com.mmwx.probe.widget.data

import java.net.URI

internal object WebBackPolicy {
    data class Entry(val url: String?, val originalUrl: String?)

    fun isHome(url: String?): Boolean = url == "${AppHome.DEFAULT}/#app" || url == "${AppHome.DEFAULT}/"

    private fun uri(url: String?): URI? = runCatching { URI(url ?: return null) }.getOrNull()

    private fun service(uri: URI): String? {
        val authority = uri.rawAuthority?.lowercase() ?: return null
        if (uri.scheme != "https" || uri.rawUserInfo != null) return null
        if (authority == "zsh-web.uk") return when (val section = uri.path.orEmpty().split('/').getOrNull(1)) {
            "wallos" -> "wallos.zsh-web.uk"
            "papers" -> "papers.zsh-web.uk"
            "quota", "probe" -> section
            else -> authority
        }
        return when (authority) {
            "probe.zsh-web.uk" -> "probe"
            "zsh-web.cloudflareaccess.com", "mmw.zsh-web.uk" -> null
            else -> authority
        }
    }

    private fun isAuth(uri: URI): Boolean {
        val path = uri.path.orEmpty().trimEnd('/').lowercase()
        return path == "/_papers/session" || path.startsWith("/cdn-cgi/access/") ||
            path.substringAfterLast('/') in setOf("login", "login.php", "logout", "logout.php", "totp.php") ||
            uri.rawFragment?.contains("mmwx_token=") == true
    }

    /** Returns a negative WebView history offset, or null when the app should go home. */
    fun previous(entries: List<Entry>, currentIndex: Int): Int? {
        val current = uri(entries.getOrNull(currentIndex)?.url) ?: return null
        if (isHome(current.toString()) || isAuth(current)) return null
        val scope = service(current) ?: return null
        for (index in currentIndex - 1 downTo 0) {
            val entry = entries[index]
            if (isHome(entry.url)) return null
            val target = uri(entry.url) ?: continue
            val targetScope = service(target)
            if (targetScope != null && targetScope != scope) return null
            if (targetScope != scope || isAuth(target) || target == current) continue
            if (entry.originalUrl != null && entry.originalUrl != entry.url) continue
            return index - currentIndex
        }
        return null
    }
}
