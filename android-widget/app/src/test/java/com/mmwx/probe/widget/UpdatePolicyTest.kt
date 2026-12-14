package com.mmwx.probe.widget

import com.mmwx.probe.widget.data.AppHome
import com.mmwx.probe.widget.data.UpdatePolicy
import com.mmwx.probe.widget.data.WidgetModelsParser
import org.junit.Assert.*
import org.junit.Test
import java.security.MessageDigest

class UpdatePolicyTest {
    private val digest = MessageDigest.getInstance("SHA-256").digest("abc".toByteArray())
    private val sha = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    private fun feed(version: Int) = """{"versionCode":$version,"url":"https://zsh-web.uk/android/zsh-$version.apk","packageName":"com.mmwx.probe.widget","size":3,"sha256":"$sha"}"""

    @Test fun firstLaunchAndCustomHome() {
        for (old in listOf("", "https://probe.zsh-web.uk/", "probe.zsh-web.uk")) {
            assertEquals("https://zsh-web.uk/", WidgetModelsParser.buildPwaUrl(AppHome.migrate(old)))
        }
        for (custom in listOf("https://probe.example.com", "https://probe.zsh-web.uk/custom", "https://zsh-web.uk/probe")) {
            assertEquals(custom, AppHome.migrate(custom))
        }
        assertEquals("https://probe.zsh-web.uk/api/widget/v1/summary", WidgetModelsParser.buildSummaryEndpoint("https://probe.zsh-web.uk/"))
        assertEquals("https://zsh-web.uk/probe/api/widget/v1/summary", WidgetModelsParser.buildSummaryEndpoint(AppHome.DEFAULT))
    }

    @Test fun feedRejectsReplayAndUntrustedPaths() {
        assertNull(UpdatePolicy.parse(feed(3), 4))
        assertNull(UpdatePolicy.parse(feed(4), 4))
        assertEquals(4L, UpdatePolicy.parse(feed(4), 3)?.code)
        for (bad in listOf("http://zsh-web.uk/android/zsh-5.apk", "https://zsh-web.uk.other/android/zsh-5.apk",
            "https://zsh-web.uk/android/zsh-5.apk?redirect=x", "https://zsh-web.uk/android/zsh-6.apk",
            "https://zsh-web.uk/android/../zsh-5.apk")) {
            assertThrows(IllegalArgumentException::class.java) { UpdatePolicy.parse(feed(5).replace("https://zsh-web.uk/android/zsh-5.apk", bad), 4) }
        }
        for (bad in listOf(feed(5).replace(sha, "abcd"), feed(5).replace("com.mmwx", "other"), feed(5).replace(":3,", ":30000000,"))) {
            assertThrows(IllegalArgumentException::class.java) { UpdatePolicy.parse(bad, 4) }
        }
    }

    @Test fun sameSignerUpgradeOnly() {
        val next = requireNotNull(UpdatePolicy.parse(feed(5), 4))
        fun verify(code: Long = 5, name: String = UpdatePolicy.PACKAGE, signer: Byte = 1, hash: ByteArray = digest, size: Long = 3) {
            UpdatePolicy.verifyBytes(next, hash, size)
            UpdatePolicy.verify(next, 4, code, name, byteArrayOf(1), byteArrayOf(signer))
        }
        verify()
        assertThrows(IllegalArgumentException::class.java) { verify(code = 4) }
        assertThrows(IllegalArgumentException::class.java) { verify(code = 6) }
        assertThrows(IllegalArgumentException::class.java) { verify(name = "other") }
        assertThrows(IllegalArgumentException::class.java) { verify(signer = 2) }
        assertThrows(IllegalArgumentException::class.java) { verify(hash = byteArrayOf(0)) }
        assertThrows(IllegalArgumentException::class.java) { verify(size = 2) }
    }
}
