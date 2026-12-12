package com.mmwx.probe.widget.ui

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.widget.Toast

class OpenPwaActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val rawUrl = intent.getStringExtra(EXTRA_TARGET_URL)
        val parsed = rawUrl?.let { runCatching { Uri.parse(it) }.getOrNull() }
        if (parsed != null && (parsed.scheme == "https" || parsed.scheme == "http")) {
            val viewIntent = Intent(Intent.ACTION_VIEW, parsed).apply {
                addCategory(Intent.CATEGORY_BROWSABLE)
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            try {
                startActivity(viewIntent)
            } catch (_: ActivityNotFoundException) {
                Toast.makeText(this, "未找到可用的浏览器打开 PWA", Toast.LENGTH_SHORT).show()
            }
        }
        finish()
    }

    companion object {
        const val EXTRA_TARGET_URL = "target_url"
    }
}
