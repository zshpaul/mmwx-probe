package com.mmwx.probe.widget.ui

import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Intent
import android.net.Uri
import android.text.InputType
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import com.google.android.material.dialog.MaterialAlertDialogBuilder
import com.mmwx.probe.widget.R
import com.mmwx.probe.widget.data.AppHome
import com.mmwx.probe.widget.data.QuotaConfigStore
import com.mmwx.probe.widget.data.WebNavigationPolicy
import com.mmwx.probe.widget.data.WidgetConfigStore
import com.mmwx.probe.widget.data.WidgetModelsParser
import com.mmwx.probe.widget.widget.CfmonitorWidgetProvider
import com.mmwx.probe.widget.widget.QuotaWidgetProvider
import com.mmwx.probe.widget.worker.QuotaRefreshWorker
import com.mmwx.probe.widget.worker.WidgetRefreshWorker

import com.mmwx.probe.widget.data.WallosConfigStore

import com.mmwx.probe.widget.widget.WallosWidgetProvider

import com.mmwx.probe.widget.worker.WallosRefreshWorker

internal class ServiceSettings(
    private val activity: AppCompatActivity,
    private val store: WidgetConfigStore,
    private val updater: AppUpdater,
    private val openService: (String) -> Unit,
    private val refreshHome: () -> Unit,
) {
    private val manager = AppWidgetManager.getInstance(activity)

    private fun dp(value: Int) = (value * activity.resources.displayMetrics.density).toInt()

    private fun color(id: Int) = ContextCompat.getColor(activity, id)

    private fun dialogBuilder() = MaterialAlertDialogBuilder(activity)
        .setBackground(ContextCompat.getDrawable(activity, R.drawable.bg_settings_sheet))

    fun show() {
        // Preference list: one rounded card per service, rows with chevrons (ComposePreferences / Now in Android style).
        val rows = LinearLayout(activity).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(16), 0, dp(16), dp(8))
        }
        val scroll = ScrollView(activity).apply { addView(rows) }
        val dialog = dialogBuilder().setTitle("设置").setView(scroll)
            .setPositiveButton("完成", null).create()
        var card = rows
        fun group(title: String) {
            rows.addView(TextView(activity).apply {
                text = title
                textSize = 13f
                letterSpacing = 0.04f
                setTypeface(typeface, android.graphics.Typeface.BOLD)
                setTextColor(color(R.color.z_indigo))
                setPadding(dp(12), dp(16), dp(12), dp(6))
            })
            card = LinearLayout(activity).apply {
                orientation = LinearLayout.VERTICAL
                background = ContextCompat.getDrawable(activity, R.drawable.bg_card)
                clipToOutline = true
            }
            rows.addView(card, ViewGroup.LayoutParams(-1, -2))
        }
        fun action(label: String, work: () -> Unit) {
            if (card.childCount > 0) {
                card.addView(View(activity).apply { setBackgroundColor(color(R.color.z_bg)) },
                    LinearLayout.LayoutParams(-1, dp(1)).apply { marginStart = dp(16); marginEnd = dp(16) })
            }
            val danger = label.startsWith("清除")
            card.addView(TextView(activity).apply {
                text = label
                textSize = 15f
                minHeight = dp(52)
                gravity = Gravity.CENTER_VERTICAL
                setPadding(dp(16), 0, dp(14), 0)
                setTextColor(color(if (danger) R.color.z_danger else R.color.z_ink))
                compoundDrawablePadding = dp(8)
                setCompoundDrawablesRelativeWithIntrinsicBounds(0, 0, R.drawable.ic_chevron_right, 0)
                val ripple = TypedValue()
                activity.theme.resolveAttribute(android.R.attr.selectableItemBackground, ripple, true)
                setBackgroundResource(ripple.resourceId)
                isClickable = true
                isFocusable = true
                setOnClickListener { dialog.dismiss(); work() }
            }, ViewGroup.LayoutParams(-1, -2))
        }
        group("服务入口")
        action("额度") { activity.startActivity(Intent(activity, QuotaConfigureActivity::class.java)) }
        action("Probe") { activity.startActivity(Intent(activity, WidgetConfigureActivity::class.java)) }
        action("Wallos") { showWallos() }
        action("ORA 移动工作台") { basicSettings("ORA 移动工作台", "https://ora-mobile.zsh-web.uk") }
        action("Papers") { basicSettings("Papers", "https://papers.zsh-web.uk") }
        action("研究工作台") { basicSettings("研究工作台", "https://monitor.zsh-web.uk:8443") }
        group("桌面组件")
        action("桌面组件") { showWidgets() }
        action("iPhone 小组件") { open("https://zsh-web.uk/scriptable/") }
        group("应用")
        action("登录支持与验收状态") {
            dialogBuilder().setTitle("登录支持与验收状态").setMessage(
                "额度：App 内读取，令牌在额度组件默认配置中设置。\n" +
                "Probe：App 内使用现有 Passkey 登录，组件令牌独立。\n" +
                "Wallos：网页账号与组件数据密钥分开保存，网页登录由原站表单处理。\n" +
                "ORA：App 内打开 Access 登录，身份提供商兼容性和工作台连接待真机确认。\n" +
                "Papers、研究工作台：原生保存 Basic 凭据；认证、会话及 PDF 待真机确认。\n" +
                "Wallos 登录、注销与会话保留仍待真机确认。"
            ).setPositiveButton("关闭", null).show()
        }

        action("自定义首页") { editHome() }
        val power = activity.getSystemService(android.os.PowerManager::class.java)
        val exempt = power.isIgnoringBatteryOptimizations(activity.packageName)
        action(if (exempt) "允许后台运行（已忽略电池优化）" else "允许后台运行（未忽略电池优化）") {
            try {
                activity.startActivity(Intent(android.provider.Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
            } catch (_: android.content.ActivityNotFoundException) {
                activity.startActivity(Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                    Uri.fromParts("package", activity.packageName, null)))
            }
        }
        action("检查应用更新") { updater.check() }
        dialog.show()
    }

    fun showWallos() {
        val origin = WallosWidgetProvider.HOME.trimEnd('/')
        val vault = com.mmwx.probe.widget.data.ServiceCredentials(activity)
        val saved = vault.read(origin)
        val key = WallosConfigStore(activity, AppWidgetManager.INVALID_APPWIDGET_ID)
        val actions = mutableListOf<Pair<String, () -> Unit>>()
        actions += (if (saved == null) "配置网页账号密码" else "编辑网页账号密码（已保存）") to {
            editBasic("Wallos", origin, vault, saved, ::showWallos)
        }
        if (saved != null) actions += "清除网页账号密码" to { confirmClear { vault.clear(origin); showWallos() } }
        actions += (if (key.credential == null) "Wallos 组件数据密钥（未配置）" else "Wallos 组件数据密钥（已保存）") to {
            activity.startActivity(Intent(activity, WallosConfigureActivity::class.java))
        }
        if (key.credential != null) actions += "清除默认组件数据密钥" to { confirmClear {
            key.clear(); WallosWidgetProvider.refreshDefaultInstances(activity); showWallos()
        } }
        actions += "打开 Wallos" to { openService(WallosWidgetProvider.HOME) }
        dialogBuilder().setTitle("Wallos").setItems(actions.map { it.first }.toTypedArray()) { _, i -> actions[i].second() }.show()
    }

    private fun basicSettings(name: String, origin: String) {
        val vault = com.mmwx.probe.widget.data.ServiceCredentials(activity)
        val saved = vault.read(origin)
        val interactive = origin == "https://ora-mobile.zsh-web.uk"
        if (saved == null) {
            editBasic(name, origin, vault, null)
            return
        }
        val dialog = dialogBuilder().setTitle(name)
            .setMessage(if (interactive) "已加密保存，Access 仍需在页面中完成登录" else "已保存登录信息，打开入口时验证")
            .setPositiveButton("打开入口") { _, _ -> openService("$origin/") }
            .setNeutralButton("编辑") { _, _ -> editBasic(name, origin, vault, saved) }
        dialog.setNegativeButton("清除") { _, _ ->
            vault.clear(origin)
            if (!interactive) android.webkit.WebViewDatabase.getInstance(activity).clearHttpAuthUsernamePassword()
            show()
        }
        dialog.show()
    }

    private fun editBasic(name: String, origin: String, vault: com.mmwx.probe.widget.data.ServiceCredentials, saved: Pair<String, String>?, afterSave: () -> Unit = { basicSettings(name, origin) }) {
        val fields = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL; setPadding(dp(24), 0, dp(24), 0) }
        val user = EditText(activity).apply { hint = "账号"; setText(saved?.first); isSaveEnabled = false }
        val password = EditText(activity).apply {
            hint = "密码"
            isSaveEnabled = false
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
        }
        fields.addView(user)
        fields.addView(password)
        val dialog = dialogBuilder().setTitle(name).setView(fields)
            .setNeutralButton("打开入口") { _, _ -> openService("$origin/") }
            .setNegativeButton("取消", null)
            .setPositiveButton("保存", null).create()
        dialog.window?.addFlags(android.view.WindowManager.LayoutParams.FLAG_SECURE)
        dialog.setOnShowListener {
            dialog.window?.addFlags(android.view.WindowManager.LayoutParams.FLAG_SECURE)
            dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener {
                if (user.text.isNullOrBlank() || password.text.isNullOrEmpty()) {
                    password.error = "请输入账号和密码"
                } else if (runCatching { vault.save(origin, user.text.toString(), password.text.toString()) }.isSuccess) {
                    password.text.clear()
                    dialog.dismiss()
                    afterSave()
                } else password.error = "无法安全保存"
            }
        }
        dialog.show()
    }

    private fun showWidgets() {
        val rows = LinearLayout(activity).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(16), 0, dp(16), dp(12))
        }
        fun line(parent: LinearLayout, label: String, size: Float) {
            parent.addView(TextView(activity).apply {
                text = label
                textSize = size
                setTextColor(color(R.color.z_ink))
                setPadding(0, dp(4), 0, dp(4))
            })
        }
        line(rows, "添加时由 Android 桌面显示系统界面。这里只显示本 App 可管理的实例。", 13f)
        val dialog = dialogBuilder().setTitle("桌面组件")
            .setView(ScrollView(activity).apply { addView(rows) })
            .setPositiveButton("完成", null).create()
        fun widgets(
            name: String,
            purpose: String,
            component: ComponentName,
            config: Class<out AppCompatActivity>,
            saved: Boolean,
            clearDefault: () -> Unit,
            refresh: (Int) -> Unit,
        ) {
            val ids = manager.getAppWidgetIds(component)
            val card = LinearLayout(activity).apply {
                orientation = LinearLayout.VERTICAL
                background = ContextCompat.getDrawable(activity, R.drawable.bg_card)
                setPadding(dp(14), dp(10), dp(14), dp(8))
            }
            rows.addView(card, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(10) })
            line(card, name, 18f)
            line(card, purpose, 14f)
            line(card, "已添加实例：${ids.size}", 13f)
            fun action(label: String, enabled: Boolean = true, work: () -> Unit) {
                card.addView(com.google.android.material.button.MaterialButton(activity).apply {
                    text = label
                    isEnabled = enabled
                    setOnClickListener { work() }
                })
            }
            fun edit(id: Int) {
                dialog.dismiss()
                activity.startActivity(Intent(activity, config).putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, id)
                    .putExtra(WallosConfigureActivity.EXTRA_EDIT_INSTANCE, config == WallosConfigureActivity::class.java))
            }
            action("添加到桌面") {
                if (!manager.isRequestPinAppWidgetSupported || !manager.requestPinAppWidget(component, null, null)) {
                    Toast.makeText(activity, "请长按桌面，打开系统小组件选择器", Toast.LENGTH_LONG).show()
                }
            }
            action("配置默认凭据") { edit(AppWidgetManager.INVALID_APPWIDGET_ID) }
            if (saved) action("清除默认凭据") { confirmClear { clearDefault(); dialog.dismiss(); refreshHome() } }
            action("配置已添加实例", ids.isNotEmpty()) {
                val current = manager.getAppWidgetIds(component)
                if (current.size == 1) edit(current.single())
                else dialogBuilder().setTitle("配置已添加实例")
                    .setMessage("请在桌面长按要配置的 $name，选择「重新配置」。")
                    .setPositiveButton("关闭", null).show()
            }
            action("刷新已添加实例", ids.isNotEmpty()) {
                manager.getAppWidgetIds(component).forEach(refresh)
                Toast.makeText(activity, "已请求刷新 $name", Toast.LENGTH_SHORT).show()
            }
            action("从桌面移除", ids.isNotEmpty()) {
                dialogBuilder().setTitle("从桌面移除")
                    .setMessage("请在桌面长按要移除的 $name，选择「移除」。随后会清除该实例的配置。")
                    .setPositiveButton("关闭", null).show()
            }
        }
        val defaultId = AppWidgetManager.INVALID_APPWIDGET_ID
        widgets("Probe监控", "查看节点状态、流量、延迟和丢包。", ComponentName(activity, CfmonitorWidgetProvider::class.java), WidgetConfigureActivity::class.java,
            store.getDraftDefaults().token.isNotBlank(), store::clearDefaults, { WidgetRefreshWorker.enqueueImmediate(activity, it, force = true) })
        val quota = QuotaConfigStore(activity, defaultId)
        widgets("额度圆环", "查看账号短期和每周剩余额度。", ComponentName(activity, QuotaWidgetProvider::class.java), QuotaConfigureActivity::class.java,
            quota.token != null, quota::delete, { QuotaRefreshWorker.enqueue(activity, it, force = true) })
        val wallos = WallosConfigStore(activity, defaultId)
        widgets("Wallos续费", "查看近期续费日期和原币金额。", ComponentName(activity, WallosWidgetProvider::class.java), WallosConfigureActivity::class.java,
            wallos.credential != null, wallos::clear, { WallosRefreshWorker.enqueue(activity, it, force = true) })
        dialog.show()
    }

    private fun confirmClear(clear: () -> Unit) {
        dialogBuilder().setTitle("清除所选令牌？")
            .setNegativeButton("取消", null).setPositiveButton("清除") { _, _ -> clear() }.show()
    }

    private fun editHome() {
        val input = EditText(activity).apply {
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
            setSingleLine()
            setText(store.getAppBaseUrl())
        }
        val field = FrameLayout(activity).apply {
            setPadding(dp(24), dp(8), dp(24), 0)
            addView(input)
        }
        val dialog = dialogBuilder().setTitle("自定义首页").setView(field)
            .setNeutralButton("恢复统一首页") { _, _ -> store.saveAppBaseUrl(AppHome.DEFAULT); refreshHome() }
            .setNegativeButton("取消", null).setPositiveButton("保存", null).create()
        dialog.setOnShowListener {
            dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener {
                val url = WidgetModelsParser.normalizeBaseUrl(input.text.toString())
                if (!WebNavigationPolicy.isAllowedAppUrl(url)) {
                    input.error = "请输入有效的 HTTPS 地址"
                } else {
                    store.saveAppBaseUrl(url)
                    dialog.dismiss()
                    refreshHome()
                }
            }
        }
        dialog.show()
    }

    private fun open(url: String) {
        activity.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
    }
}
