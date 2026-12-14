package com.mmwx.probe.widget.ui

import android.appwidget.AppWidgetManager
import android.content.Intent
import android.os.Bundle
import android.view.View
import android.view.WindowManager
import android.widget.RadioGroup
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import androidx.lifecycle.lifecycleScope
import com.google.android.material.button.MaterialButton
import com.google.android.material.textfield.TextInputEditText
import com.mmwx.probe.widget.R
import com.mmwx.probe.widget.data.QuotaApiClient
import com.mmwx.probe.widget.data.QuotaConfigStore
import com.mmwx.probe.widget.data.QuotaFetchResult
import com.mmwx.probe.widget.widget.QuotaWidgetProvider
import com.mmwx.probe.widget.worker.QuotaRefreshWorker
import com.mmwx.probe.widget.worker.RefreshSyncStore
import com.mmwx.probe.widget.worker.WidgetAlarmScheduler
import com.mmwx.probe.widget.worker.WidgetKind
import kotlinx.coroutines.launch

class QuotaConfigureActivity : AppCompatActivity() {
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        setResult(RESULT_CANCELED)
        val id = intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID)
        val isDefault = id == AppWidgetManager.INVALID_APPWIDGET_ID
        if (!isDefault && !QuotaWidgetProvider.owns(this, id)) {
            finish()
            return
        }
        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        setContentView(R.layout.activity_quota_configure)
        val store = QuotaConfigStore(this, id)
        val input = findViewById<TextInputEditText>(R.id.quota_input_token)
        input.isSaveEnabled = false
        val defaults = QuotaConfigStore(this, AppWidgetManager.INVALID_APPWIDGET_ID)
        val initial = if (!isDefault && store.token == null) defaults else store
        val status = findViewById<TextView>(R.id.quota_config_status)
        val group = findViewById<RadioGroup>(R.id.quota_group_interval)
        val test = findViewById<MaterialButton>(R.id.quota_test)
        val save = findViewById<MaterialButton>(R.id.quota_save)
        group.check(when (initial.interval) {
            30 -> R.id.quota_radio_30
            60 -> R.id.quota_radio_60
            else -> R.id.quota_radio_15
        })
        status.visibility = View.VISIBLE
        status.text = if (initial.token == null) "请输入额度页使用的令牌" else "已配置。留空可沿用现有令牌。"
        fun verify(apply: Boolean) {
            val value = input.text?.toString()?.trim().orEmpty().ifBlank { initial.token.orEmpty() }
            if (value.isBlank()) {
                status.text = "请填写额度令牌"
                return
            }
            status.text = "正在验证…"
            test.isEnabled = false
            save.isEnabled = false
            input.isEnabled = false
            lifecycleScope.launch {
                val result = QuotaApiClient().fetch(value)
                if (isFinishing || (!isDefault && !QuotaWidgetProvider.owns(this@QuotaConfigureActivity, id))) return@launch
                test.isEnabled = true
                save.isEnabled = true
                input.isEnabled = true
                when (result) {
                    is QuotaFetchResult.Failure -> status.text = if (result.expired) "请检查额度令牌是否正确或已过期" else result.message
                    is QuotaFetchResult.Success -> {
                        status.text = "验证成功：${result.snapshot.accounts.size} 个账号"
                        if (!apply) return@launch
                        val minutes = when (group.checkedRadioButtonId) {
                            R.id.quota_radio_30 -> 30
                            R.id.quota_radio_60 -> 60
                            else -> 15
                        }
                        val context = this@QuotaConfigureActivity
                        store.save(value, minutes)
                        if (isDefault) {
                            setResult(RESULT_OK)
                            finish()
                            return@launch
                        }
                        QuotaRefreshWorker.cancel(context, id)
                        QuotaRefreshWorker.schedule(context, id, minutes, replaceSchedule = true)
                        RefreshSyncStore.recordSuccess(context, WidgetKind.QUOTA, id)
                        WidgetAlarmScheduler.align(context, WidgetKind.QUOTA, forceReschedule = true)
                        QuotaWidgetProvider.render(context, id, result)
                        setResult(RESULT_OK, Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, id))
                        finish()
                    }
                }
            }
        }
        test.setOnClickListener { verify(false) }
        save.setOnClickListener { verify(true) }
        findViewById<MaterialButton>(R.id.quota_open).setOnClickListener { startActivity(QuotaWidgetProvider.open(this)) }
    }
}
