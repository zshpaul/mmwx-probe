package com.mmwx.probe.widget.data

import android.content.Context
import android.content.SharedPreferences

/** Moves existing strings only after encrypted persistence succeeds. */
internal class ProtectedPreference(context: Context, private val prefs: SharedPreferences, private val namespace: String) {
    private val vault = ServiceCredentials(context.applicationContext)
    private fun slot(key: String) = "preferences/$namespace/$key"

    fun read(key: String): String? {
        val slot = slot(key)
        if (vault.contains(slot)) return vault.read(slot)?.second
        val legacy = prefs.getString(key, null) ?: return null
        runCatching { write(key, legacy) }
        return legacy
    }

    fun write(key: String, value: String) {
        vault.save(slot(key), "", value)
        prefs.edit().remove(key).apply()
    }

    fun clear(key: String) {
        if (prefs.edit().remove(key).commit()) vault.clear(slot(key))
    }
}
