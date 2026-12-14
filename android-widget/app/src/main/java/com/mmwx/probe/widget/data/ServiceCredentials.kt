package com.mmwx.probe.widget.data

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import org.json.JSONArray
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

internal class ServiceCredentials(context: Context) {
    private val prefs = context.getSharedPreferences("service_login_v1", Context.MODE_PRIVATE)

    private fun key(create: Boolean): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getKey("service_login_v1", null) as? SecretKey)?.let { return it }
        check(create && prefs.all.isEmpty()) { "Existing credential key unavailable" }
        return KeyGenerator.getInstance("AES", "AndroidKeyStore").apply {
            init(KeyGenParameterSpec.Builder("service_login_v1", KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build())
        }.generateKey()
    }

    fun save(origin: String, user: String, password: String) {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding").apply {
            init(Cipher.ENCRYPT_MODE, key(create = true))
            updateAAD(origin.toByteArray())
        }
        val encrypted = cipher.doFinal(JSONArray(listOf(user, password)).toString().toByteArray())
        check(prefs.edit().putString(origin, Base64.encodeToString(cipher.iv + encrypted, Base64.NO_WRAP)).commit())
    }

    fun read(origin: String): Pair<String, String>? = runCatching {
        val value = prefs.getString(origin, null) ?: return null
        val bytes = Base64.decode(value, Base64.NO_WRAP)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding").apply {
            init(Cipher.DECRYPT_MODE, key(create = false), GCMParameterSpec(128, bytes.copyOfRange(0, 12)))
            updateAAD(origin.toByteArray())
        }
        val json = JSONArray(cipher.doFinal(bytes.copyOfRange(12, bytes.size)).decodeToString())
        json.getString(0) to json.getString(1)
    }.getOrNull()

    fun contains(origin: String) = prefs.contains(origin)

    fun clear(origin: String) { prefs.edit().remove(origin).apply() }
}
