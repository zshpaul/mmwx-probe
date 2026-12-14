package com.mmwx.probe.widget.data

import org.json.JSONObject
import java.security.MessageDigest

data class Release(val code: Long, val size: Long, val sha256: String) {
    val url get() = "https://zsh-web.uk/android/zsh-$code.apk"
}

object UpdatePolicy {
    const val FEED = "https://zsh-web.uk/android/latest.json"
    const val PACKAGE = "com.mmwx.probe.widget"
    const val MAX_BYTES = 25L * 1024 * 1024

    fun parse(raw: String, current: Long): Release? {
        val json = JSONObject(raw)
        fun number(key: String): Long {
            val value = json.get(key)
            require(value is Int || value is Long)
            return value.toString().toLong()
        }
        val release = Release(number("versionCode"), number("size"), json.getString("sha256"))
        require(json.getString("packageName") == PACKAGE && json.getString("url") == release.url)
        require(release.code in 1..Int.MAX_VALUE.toLong() && release.size in 1..MAX_BYTES)
        require(Regex("[0-9a-f]{64}").matches(release.sha256))
        return release.takeIf { it.code > current }
    }

    fun verifyBytes(release: Release, digest: ByteArray, size: Long) {
        require(size == release.size && digest.joinToString("") { "%02x".format(it) } == release.sha256)
    }

    fun verify(release: Release, current: Long, archiveCode: Long, packageName: String,
               installedSigner: ByteArray, archiveSigner: ByteArray) {
        require(packageName == PACKAGE && archiveCode == release.code && archiveCode > current)
        require(installedSigner.isNotEmpty() && MessageDigest.isEqual(installedSigner, archiveSigner))
    }
}
