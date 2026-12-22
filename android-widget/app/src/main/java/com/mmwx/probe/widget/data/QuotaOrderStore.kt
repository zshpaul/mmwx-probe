package com.mmwx.probe.widget.data

import android.content.Context
import org.json.JSONArray

// Persist non-sensitive display order only; shared across the in-app /quota/ page and all Quota widgets.
class QuotaOrderStore(context: Context) {
    private val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    fun read(): List<String> = parseOrderJson(prefs.getString(KEY_ORDER, null))

    fun write(ids: List<String>): List<String> {
        val cleaned = sanitizeOrder(ids)
        if (cleaned.isEmpty()) {
            prefs.edit().remove(KEY_ORDER).apply()
        } else {
            val arr = JSONArray()
            cleaned.forEach { arr.put(it) }
            prefs.edit().putString(KEY_ORDER, arr.toString()).apply()
        }
        return cleaned
    }

    fun reset() {
        prefs.edit().remove(KEY_ORDER).apply()
    }

    fun sort(accounts: List<QuotaAccount>): List<QuotaAccount> = QuotaParser.sortAccounts(accounts, read())

    companion object {
        private const val PREFS_NAME = "quota_widget_order_prefs"
        private const val KEY_ORDER = "account_order"
        private const val MAX_ITEMS = 20
        private const val MAX_ID_LEN = 128

        fun sanitizeOrder(raw: List<String>): List<String> {
            val seen = LinkedHashSet<String>()
            for (item in raw) {
                val cleaned = item.trim()
                if (cleaned.isEmpty() || cleaned.length > MAX_ID_LEN) continue
                if (cleaned.any { it.code < 0x20 || it.code == 0x7f }) continue
                seen.add(cleaned)
                if (seen.size >= MAX_ITEMS) break
            }
            return seen.toList()
        }

        fun parseOrderJson(rawJson: String?): List<String> {
            if (rawJson.isNullOrBlank()) return emptyList()
            return try {
                val arr = JSONArray(rawJson)
                val list = ArrayList<String>(arr.length().coerceAtMost(MAX_ITEMS))
                for (i in 0 until arr.length().coerceAtMost(MAX_ITEMS)) {
                    val value = arr.optString(i, "")
                    if (value.isNotBlank()) list.add(value)
                }
                sanitizeOrder(list)
            } catch (_: Exception) {
                emptyList()
            }
        }
    }
}
