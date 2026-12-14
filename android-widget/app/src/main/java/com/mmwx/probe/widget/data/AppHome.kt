package com.mmwx.probe.widget.data

object AppHome {
    const val DEFAULT = "https://zsh-web.uk"

    fun migrate(saved: String): String {
        val base = WidgetModelsParser.normalizeBaseUrl(saved)
        return if (base.isEmpty() || base.equals("https://probe.zsh-web.uk", ignoreCase = true)) DEFAULT else base
    }
}
