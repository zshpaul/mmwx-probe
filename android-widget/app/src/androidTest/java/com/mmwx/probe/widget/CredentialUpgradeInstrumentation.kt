package com.mmwx.probe.widget

import android.app.Activity
import android.app.Instrumentation
import android.os.Bundle
import android.webkit.CookieManager
import com.mmwx.probe.widget.data.ServiceCredentials

/** Run against disposable test installs only, before and after an APK replacement. */
class CredentialUpgradeInstrumentation : Instrumentation() {
    private lateinit var arguments: Bundle

    override fun onCreate(arguments: Bundle) {
        super.onCreate(arguments)
        this.arguments = arguments
        start()
    }

    override fun onStart() {
        val outcome = runCatching {
            val vault = ServiceCredentials(targetContext)
            val origins = listOf("quota", "probe", "wallos", "ora", "papers", "research")
                .map { "https://$it.upgrade-fixture.invalid" }
            val phase = arguments.getString("phase")
            check(phase == "seed" || phase == "verify")
            val appSettings = com.mmwx.probe.widget.data.WidgetConfigStore(targetContext)
            if (phase == "seed") appSettings.saveAppBaseUrl(origins.first())
            check(appSettings.getAppBaseUrl() == origins.first())
            for (origin in origins) {
                if (phase == "seed") vault.save(origin, "fixture-user", "fixture-password")
                check(vault.read(origin) == ("fixture-user" to "fixture-password"))
            }
            val quotaPrefs = targetContext.getSharedPreferences("quota_widget_prefs", 0)
            val fixtureId = Int.MAX_VALUE
            val legacyKey = "quota_widget_${fixtureId}_token"
            if (phase == "seed") check(quotaPrefs.edit().putString(legacyKey, "fixture-token").commit())
            check(com.mmwx.probe.widget.data.QuotaConfigStore(targetContext, fixtureId).token == "fixture-token")
            check(!quotaPrefs.contains(legacyKey))
            runOnMainSync {
                val cookies = CookieManager.getInstance()
                val url = origins.first()
                if (phase == "seed") {
                    cookies.setCookie(url, "upgrade_fixture=1; Max-Age=3600; Path=/; Secure; HttpOnly")
                    cookies.flush()
                }
                check(cookies.getCookie(url)?.contains("upgrade_fixture=1") == true)
            }
        }
        val result = Bundle().apply {
            putString("stream", if (outcome.isSuccess) "\nCredential upgrade check passed\n" else "\nCredential upgrade check failed\n")
        }
        finish(if (outcome.isSuccess) Activity.RESULT_OK else Activity.RESULT_CANCELED, result)
    }
}
