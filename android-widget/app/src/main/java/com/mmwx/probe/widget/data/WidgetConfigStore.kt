package com.mmwx.probe.widget.data

import android.content.Context
import android.content.SharedPreferences

class WidgetConfigStore(context: Context) {
    private val prefs: SharedPreferences = context.applicationContext.getSharedPreferences(
        PREFS_NAME,
        Context.MODE_PRIVATE,
    )

    private val securePrefs = ProtectedPreference(context, prefs, PREFS_NAME)

    fun saveConfig(appWidgetId: Int, config: WidgetConfig) {
        val normalized = config.copy(
            baseUrl = WidgetModelsParser.normalizeBaseUrl(config.baseUrl),
            token = config.token.trim(),
            refreshMinutes = config.refreshMinutes.coerceAtLeast(15),
        )
        securePrefs.write(key(appWidgetId, KEY_BASE_URL), normalized.baseUrl)
        securePrefs.write(key(appWidgetId, KEY_TOKEN), normalized.token)
        securePrefs.write(KEY_LAST_BASE_URL, normalized.baseUrl)
        prefs.edit()
            .putInt(key(appWidgetId, KEY_INTERVAL), normalized.refreshMinutes)
            .putInt(KEY_LAST_INTERVAL, normalized.refreshMinutes)
            .apply()
    }

    fun saveAppBaseUrl(baseUrl: String) {
        val normalized = WidgetModelsParser.normalizeBaseUrl(baseUrl)
        securePrefs.write(KEY_APP_BASE_URL, normalized)
        prefs.edit()
            .putBoolean("portal_home_migrated", true)
            .apply()
    }

    fun getAppBaseUrl(): String {
        val saved = securePrefs.read(KEY_APP_BASE_URL)?.takeIf { it.isNotBlank() }
            ?: securePrefs.read(KEY_LAST_BASE_URL).orEmpty()
        if (prefs.getBoolean("portal_home_migrated", false)) return saved.ifBlank { AppHome.DEFAULT }
        return AppHome.migrate(saved).also(::saveAppBaseUrl)
    }

    fun getEffectiveBaseUrl(appWidgetId: Int): String {
        if (appWidgetId > 0) {
            val widgetUrl = securePrefs.read(key(appWidgetId, KEY_BASE_URL))?.trim().orEmpty()
            if (widgetUrl.isNotEmpty()) return widgetUrl
        }
        return getAppBaseUrl()
    }

    fun getConfig(appWidgetId: Int): WidgetConfig? {
        val baseUrl = securePrefs.read(key(appWidgetId, KEY_BASE_URL)) ?: return null
        val token = securePrefs.read(key(appWidgetId, KEY_TOKEN)) ?: return null
        val interval = prefs.getInt(key(appWidgetId, KEY_INTERVAL), WidgetConfig.DEFAULT_REFRESH_MINUTES)
        val config = WidgetConfig(baseUrl = baseUrl, token = token, refreshMinutes = interval)
        return config.takeIf { it.isValid }
    }

    fun saveDefaults(config: WidgetConfig) {
        securePrefs.write("probe_default_url", config.baseUrl)
        securePrefs.write("probe_default_token", config.token)
        prefs.edit()
            .putInt("probe_default_interval", config.refreshMinutes).apply()
    }

    fun clearDefaults() {
        securePrefs.clear("probe_default_url")
        securePrefs.clear("probe_default_token")
        prefs.edit()
            .remove("probe_default_interval").apply()
    }

    fun getDraftDefaults(): WidgetConfig = WidgetConfig(
        baseUrl = securePrefs.read("probe_default_url")
            ?: securePrefs.read(KEY_LAST_BASE_URL) ?: AppHome.DEFAULT,
        token = securePrefs.read("probe_default_token").orEmpty(),
        refreshMinutes = prefs.getInt("probe_default_interval",
            prefs.getInt(KEY_LAST_INTERVAL, WidgetConfig.DEFAULT_REFRESH_MINUTES)),
    )

    fun saveSnapshot(appWidgetId: Int, rawJson: String) {
        prefs.edit()
            .putString(key(appWidgetId, KEY_SNAPSHOT_JSON), rawJson)
            .remove(key(appWidgetId, KEY_LAST_ERROR))
            .apply()
    }

    fun getSnapshot(appWidgetId: Int): WidgetSummaryResponse? {
        val raw = prefs.getString(key(appWidgetId, KEY_SNAPSHOT_JSON), null) ?: return null
        return runCatching { WidgetModelsParser.parseSummary(raw) }.getOrNull()
    }

    fun saveError(appWidgetId: Int, message: String) {
        prefs.edit()
            .putString(key(appWidgetId, KEY_LAST_ERROR), message)
            .apply()
    }

    fun getError(appWidgetId: Int): String? {
        return prefs.getString(key(appWidgetId, KEY_LAST_ERROR), null)
    }

    fun deleteWidget(appWidgetId: Int) {
        securePrefs.clear(key(appWidgetId, KEY_BASE_URL))
        securePrefs.clear(key(appWidgetId, KEY_TOKEN))
        prefs.edit()
            .remove(key(appWidgetId, KEY_INTERVAL))
            .remove(key(appWidgetId, KEY_SNAPSHOT_JSON))
            .remove(key(appWidgetId, KEY_LAST_ERROR))
            .apply()
    }

    private fun key(appWidgetId: Int, suffix: String): String = "widget_${appWidgetId}_$suffix"

    companion object {
        private const val PREFS_NAME = "cfmonitor_widget_prefs"
        private const val KEY_BASE_URL = "base_url"
        private const val KEY_TOKEN = "token"
        private const val KEY_INTERVAL = "refresh_minutes"
        private const val KEY_SNAPSHOT_JSON = "snapshot_json"
        private const val KEY_LAST_ERROR = "last_error"
        private const val KEY_APP_BASE_URL = "app_base_url"
        private const val KEY_LAST_BASE_URL = "last_base_url"
        private const val KEY_LAST_INTERVAL = "last_refresh_minutes"
    }
}
