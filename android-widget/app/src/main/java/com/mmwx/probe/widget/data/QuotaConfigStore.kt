package com.mmwx.probe.widget.data

import android.content.Context

// Persist configuration only. Keep the no-store response out of preferences and WorkManager.
class QuotaConfigStore(context: Context, id: Int) {
    private val prefs = context.applicationContext.getSharedPreferences("quota_widget_prefs", Context.MODE_PRIVATE)
    private val securePrefs = ProtectedPreference(context, prefs, "quota_widget_prefs")
    private val prefix = "quota_widget_${id}_"
    val token get() = securePrefs.read(prefix + "token")
    val interval get() = prefs.getInt(prefix + "interval", 15)

    fun save(value: String, minutes: Int) {
        securePrefs.write(prefix + "token", value)
        prefs.edit().putInt(prefix + "interval", minutes).apply()
    }

    fun delete() {
        securePrefs.clear(prefix + "token")
        prefs.edit().remove(prefix + "interval").apply()
    }
}
