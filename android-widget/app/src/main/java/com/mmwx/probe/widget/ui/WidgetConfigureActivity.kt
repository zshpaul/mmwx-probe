package com.mmwx.probe.widget.ui

import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Intent
import android.os.Bundle
import android.view.WindowManager
import android.view.View
import android.widget.RadioGroup
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import com.google.android.material.button.MaterialButton
import com.google.android.material.textfield.TextInputEditText
import com.mmwx.probe.widget.R
import com.mmwx.probe.widget.data.FetchResult
import com.mmwx.probe.widget.data.WebNavigationPolicy
import com.mmwx.probe.widget.data.WidgetApiClient
import com.mmwx.probe.widget.data.WidgetConfig
import com.mmwx.probe.widget.data.WidgetConfigStore
import com.mmwx.probe.widget.data.WidgetModelsParser
import com.mmwx.probe.widget.widget.CfmonitorWidgetProvider
import com.mmwx.probe.widget.worker.RefreshSyncStore
import com.mmwx.probe.widget.worker.WidgetAlarmScheduler
import com.mmwx.probe.widget.worker.WidgetKind
import com.mmwx.probe.widget.worker.WidgetRefreshWorker
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

class WidgetConfigureActivity : AppCompatActivity() {

    private val uiScope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private lateinit var store: WidgetConfigStore
    private val apiClient = WidgetApiClient()

    private var appWidgetId: Int = AppWidgetManager.INVALID_APPWIDGET_ID

    private lateinit var inputUrl: TextInputEditText
    private lateinit var inputToken: TextInputEditText
    private lateinit var intervalGroup: RadioGroup
    private lateinit var textStatus: TextView
    private lateinit var btnTest: MaterialButton
    private lateinit var btnSave: MaterialButton
    private lateinit var btnOpenPwa: MaterialButton
    private lateinit var btnPinWidget: MaterialButton

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        setResult(RESULT_CANCELED)
        setContentView(R.layout.activity_widget_configure)

        store = WidgetConfigStore(this)
        appWidgetId = intent?.extras?.getInt(
            AppWidgetManager.EXTRA_APPWIDGET_ID,
            AppWidgetManager.INVALID_APPWIDGET_ID,
        ) ?: AppWidgetManager.INVALID_APPWIDGET_ID

        if (appWidgetId != AppWidgetManager.INVALID_APPWIDGET_ID &&
            AppWidgetManager.getInstance(this).getAppWidgetInfo(appWidgetId)?.provider !=
            ComponentName(this, CfmonitorWidgetProvider::class.java)) {
            finish()
            return
        }

        inputUrl = findViewById(R.id.input_base_url)
        inputToken = findViewById(R.id.input_token)
        intervalGroup = findViewById(R.id.group_interval)
        textStatus = findViewById(R.id.text_status)
        btnTest = findViewById(R.id.btn_test)
        btnSave = findViewById(R.id.btn_save)
        btnOpenPwa = findViewById(R.id.btn_open_pwa)
        btnPinWidget = findViewById(R.id.btn_pin_widget)

        val existing = if (appWidgetId != AppWidgetManager.INVALID_APPWIDGET_ID) {
            store.getConfig(appWidgetId)
        } else {
            null
        }
        val initial = existing ?: store.getDraftDefaults()
        inputUrl.setText(initial.baseUrl)
        inputToken.isSaveEnabled = false
        if (initial.token.isNotEmpty()) inputToken.hint = "已保存，留空沿用"
        when (initial.refreshMinutes) {
            30 -> intervalGroup.check(R.id.radio_30m)
            60 -> intervalGroup.check(R.id.radio_60m)
            else -> intervalGroup.check(R.id.radio_15m)
        }

        runCatching {
            val manager = AppWidgetManager.getInstance(this)
            if (appWidgetId == AppWidgetManager.INVALID_APPWIDGET_ID && manager.isRequestPinAppWidgetSupported) {
                btnPinWidget.visibility = View.VISIBLE
                btnPinWidget.setOnClickListener {
                    runCatching {
                        manager.requestPinAppWidget(
                            ComponentName(this, CfmonitorWidgetProvider::class.java),
                            null,
                            null,
                        )
                    }
                }
            }
        }

        btnTest.setOnClickListener { testConnection() }
        btnSave.setOnClickListener { saveAndApply() }
        btnOpenPwa.setOnClickListener { openPwa() }
    }

    override fun onDestroy() {
        super.onDestroy()
        uiScope.cancel()
    }

    private fun readConfigFromForm(): WidgetConfig? {
        val url = WidgetModelsParser.normalizeBaseUrl(inputUrl.text?.toString().orEmpty())
        val saved = store.getConfig(appWidgetId) ?: store.getDraftDefaults()
        val token = inputToken.text?.toString()?.trim().orEmpty().ifBlank {
            saved.token.takeIf { it.isNotBlank() && saved.baseUrl == url }.orEmpty()
        }
        val address = runCatching { java.net.URI(url) }.getOrNull()
        if (address?.scheme != "https" || address.host.isNullOrBlank() ||
            address.rawUserInfo != null || address.rawQuery != null || address.rawFragment != null) {
            showStatus("请填写有效的 HTTPS 服务地址（如 https://probe.example.com）")
            return null
        }
        if (token.isBlank()) {
            showStatus("请填写 Widget Token")
            return null
        }
        val minutes = when (intervalGroup.checkedRadioButtonId) {
            R.id.radio_30m -> 30
            R.id.radio_60m -> 60
            else -> 15
        }
        return WidgetConfig(baseUrl = url, token = token, refreshMinutes = minutes)
    }

    private fun testConnection() {
        val config = readConfigFromForm() ?: return
        setBusy(true, "正在连接 ${config.baseUrl}…")
        uiScope.launch {
            when (val result = apiClient.fetchSummary(config)) {
                is FetchResult.Success -> {
                    val s = result.payload.summary
                    showStatus("连接成功：在线 ${s.onlineCount}/${s.totalCount} 个节点")
                }
                is FetchResult.Failure -> {
                    showStatus("连接失败：${result.message}")
                }
            }
            setBusy(false)
        }
    }

    private fun saveAndApply() {
        val config = readConfigFromForm() ?: return
        if (appWidgetId == AppWidgetManager.INVALID_APPWIDGET_ID) {
            store.saveDefaults(config)
            finish()
            return
        }

        setBusy(true, "正在验证并保存…")
        uiScope.launch {
            store.saveConfig(appWidgetId, config)
            when (val result = apiClient.fetchSummary(config)) {
                is FetchResult.Success -> {
                    store.saveSnapshot(appWidgetId, result.rawJson)
                    RefreshSyncStore.recordSuccess(this@WidgetConfigureActivity, WidgetKind.PROBE, appWidgetId)
                }
                is FetchResult.Failure -> store.saveError(appWidgetId, result.message)
            }

            val manager = AppWidgetManager.getInstance(this@WidgetConfigureActivity)
            CfmonitorWidgetProvider.updateAppWidget(this@WidgetConfigureActivity, manager, appWidgetId)
            manager.notifyAppWidgetViewDataChanged(appWidgetId, R.id.widget_node_list)
            WidgetRefreshWorker.schedulePeriodic(
                this@WidgetConfigureActivity,
                appWidgetId,
                config.refreshMinutes,
                replaceSchedule = true,
            )
            WidgetAlarmScheduler.align(this@WidgetConfigureActivity, WidgetKind.PROBE, forceReschedule = true)

            val resultIntent = Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, appWidgetId)
            setResult(RESULT_OK, resultIntent)
            finish()
        }
    }

    private fun openPwa() {
        val url = WidgetModelsParser.normalizeBaseUrl(inputUrl.text?.toString().orEmpty())
        if (!WebNavigationPolicy.isAllowedAppUrl(url)) {
            showStatus("请先填写有效的 HTTPS 服务地址")
            return
        }
        val preview = if (appWidgetId > 0 && url == store.getEffectiveBaseUrl(appWidgetId)) {
            Intent(this, MainWebActivity::class.java).putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, appWidgetId)
        } else {
            Intent(Intent.ACTION_VIEW, android.net.Uri.parse(WidgetModelsParser.buildPwaUrl(url)))
        }
        runCatching { startActivity(preview) }.onFailure { showStatus("无法打开预览") }
    }

    private fun setBusy(busy: Boolean, message: String? = null) {
        btnTest.isEnabled = !busy
        btnSave.isEnabled = !busy
        if (message != null) showStatus(message)
    }

    private fun showStatus(message: String) {
        textStatus.visibility = View.VISIBLE
        textStatus.text = message
    }
}
