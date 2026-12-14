package com.mmwx.probe.widget

import com.mmwx.probe.widget.data.WebBackPolicy
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class WebBackPolicyTest {
    private val home = "https://zsh-web.uk/#app"

    private fun back(vararg urls: String): Int? = WebBackPolicy.previous(
        urls.map { WebBackPolicy.Entry(it, it) }, urls.lastIndex,
    )

    @Test fun independentEntriesSkipAuthAndDuplicates() {
        for ((root, login) in listOf(
            "https://wallos.zsh-web.uk/" to "https://wallos.zsh-web.uk/login.php",
            "https://ora-mobile.zsh-web.uk/" to "https://zsh-web.cloudflareaccess.com/cdn-cgi/access/login",
            "https://papers.zsh-web.uk/" to "https://papers.zsh-web.uk/_papers/session",
            "https://monitor.zsh-web.uk:8443/" to "https://monitor.zsh-web.uk:8443/login",
        )) {
            assertNull(back(home, root, login, root))
            assertNull(back(root, login, root))
            assertEquals(-2, back(home, root, login, "${root}details"))
            assertNull(back(home, root, login))
        }
    }

    @Test fun ignoresRedirectHistoryAndExitsAtHome() {
        val root = "https://wallos.zsh-web.uk/"
        assertNull(WebBackPolicy.previous(listOf(
            WebBackPolicy.Entry(root, "https://wallos.zsh-web.uk/login.php"),
            WebBackPolicy.Entry("${root}details", "${root}details"),
        ), 1))
        assertNull(back(root, home))
    }

    @Test fun keepsRealProbeAndQuotaHistory() {
        assertEquals(-1, back(home, "https://zsh-web.uk/probe/", "https://zsh-web.uk/probe/#/node"))
        assertNull(back("https://appassets.androidplatform.net/quota/index.html"))
    }
}
