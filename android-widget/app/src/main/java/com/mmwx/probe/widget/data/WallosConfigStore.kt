package com.mmwx.probe.widget.data

import android.content.Context

internal class WallosConfigStore(context: Context, id: Int) {
    private val prefs = context.applicationContext.getSharedPreferences("wallos_widget_prefs", Context.MODE_PRIVATE)
    private val securePrefs = ProtectedPreference(context, prefs, "wallos_widget_prefs")
    private val key = "wallos_widget_${id}_credential"
    val credential: String? get() = securePrefs.read(key)

    val effectiveCredential: String? get() = credential ?: securePrefs.read("wallos_widget_0_credential")

    fun save(value: String) { securePrefs.write(key, value) }
    fun clear() { securePrefs.clear(key) }
}
