package com.mmwx.probe.widget.ui

import android.appwidget.AppWidgetManager
import android.content.Intent
import android.os.Bundle
import android.R as AndroidResources
import android.text.InputType
import android.view.WindowManager
import android.widget.EditText
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.lifecycle.lifecycleScope
import com.mmwx.probe.widget.R
import com.mmwx.probe.widget.data.WallosApiClient
import com.mmwx.probe.widget.data.WallosConfigStore
import com.mmwx.probe.widget.data.WallosFetchResult
import com.mmwx.probe.widget.widget.WallosWidgetProvider
import com.mmwx.probe.widget.worker.RefreshSyncStore
import com.mmwx.probe.widget.worker.WallosRefreshWorker
import com.mmwx.probe.widget.worker.WidgetAlarmScheduler
import com.mmwx.probe.widget.worker.WidgetKind
import kotlinx.coroutines.launch

class WallosConfigureActivity : AppCompatActivity() {
    companion object { const val EXTRA_EDIT_INSTANCE = "wallos_edit_instance" }
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        setResult(RESULT_CANCELED)
        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        val id = intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID)
        val editingDefault = id == AppWidgetManager.INVALID_APPWIDGET_ID
        if (!editingDefault && !WallosWidgetProvider.owns(this, id)) {
            finish()
            return
        }
        val store = WallosConfigStore(this, id)
        val defaults = WallosConfigStore(this, AppWidgetManager.INVALID_APPWIDGET_ID)
        if (!editingDefault) {
            if (!intent.getBooleanExtra(EXTRA_EDIT_INSTANCE, false)) {
                WallosWidgetProvider.render(this, id)
                if (store.effectiveCredential != null) {
                    WallosRefreshWorker.schedule(this, id, replaceSchedule = true)
                    WallosRefreshWorker.enqueue(this, id, force = true)
                    WidgetAlarmScheduler.align(this, WidgetKind.WALLOS, forceReschedule = true)
                } else openWallosSettings()
                setResult(RESULT_OK, Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, id))
                finish()
            } else if (store.credential == null && defaults.credential == null) {
                openWallosSettings()
                finish()
            } else {
                val dialog = AlertDialog.Builder(this).setTitle(R.string.wallos_configure_title)
                    .setMessage(if (store.credential != null) R.string.wallos_instance_legacy else R.string.wallos_instance_default)
                    .setNegativeButton(AndroidResources.string.cancel) { _, _ -> finish() }
                    .setPositiveButton(R.string.wallos_open_settings) { _, _ -> openWallosSettings(false); finish() }
                    .setOnCancelListener { finish() }
                if (store.credential != null) dialog.setNeutralButton(R.string.wallos_use_default) { _, _ ->
                    store.clear()
                    WallosRefreshWorker.cancel(this, id)
                    RefreshSyncStore.clearWidget(this, WidgetKind.WALLOS, id)
                    WallosWidgetProvider.render(this, id)
                    if (defaults.credential != null) {
                        WallosRefreshWorker.schedule(this, id, replaceSchedule = true)
                        WallosRefreshWorker.enqueue(this, id, force = true)
                        WidgetAlarmScheduler.align(this, WidgetKind.WALLOS, forceReschedule = true)
                    }
                    setResult(RESULT_OK, Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, id))
                    finish()
                }
                dialog.show()
            }
            return
        }
        val input = EditText(this).apply {
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
            isSaveEnabled = false
            hint = getString(R.string.wallos_credential)
            setSingleLine()
        }
        val dialog = AlertDialog.Builder(this).setTitle(R.string.wallos_configure_title)
            .setView(input).setNegativeButton(AndroidResources.string.cancel) { _, _ -> finish() }
            .setPositiveButton(AndroidResources.string.ok, null).create()
        dialog.setOnCancelListener { finish() }
        dialog.setOnShowListener {
            val save = dialog.getButton(AlertDialog.BUTTON_POSITIVE)
            save.setOnClickListener {
                val candidate = input.text.toString().trim().ifBlank { (store.credential ?: defaults.credential).orEmpty() }
                if (candidate.isBlank()) {
                    input.error = getString(R.string.wallos_credential)
                    return@setOnClickListener
                }
                save.isEnabled = false
                input.isEnabled = false
                lifecycleScope.launch {
                    val result = WallosApiClient.fetch(candidate)
                    if (isFinishing || (!editingDefault && !WallosWidgetProvider.owns(this@WallosConfigureActivity, id))) return@launch
                    when (result) {
                        is WallosFetchResult.Failure -> {
                            save.isEnabled = true
                            input.isEnabled = true
                            input.error = result.message
                        }
                        is WallosFetchResult.Success -> {
                            store.save(candidate)
                            WallosWidgetProvider.refreshDefaultInstances(this@WallosConfigureActivity)
                            finish()
                        }
                    }
                }
            }
        }
        dialog.show()
    }

    private fun openWallosSettings(notify: Boolean = true) {
        if (notify) android.widget.Toast.makeText(this, R.string.wallos_configure, android.widget.Toast.LENGTH_LONG).show()
        startActivity(Intent(this, MainWebActivity::class.java)
            .putExtra(MainWebActivity.EXTRA_START_PATH, "/settings/wallos"))
    }

}
