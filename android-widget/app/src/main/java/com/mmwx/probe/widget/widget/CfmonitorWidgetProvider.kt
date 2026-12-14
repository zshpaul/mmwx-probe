package com.mmwx.probe.widget.widget

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.widget.RemoteViews
import com.mmwx.probe.widget.R
import com.mmwx.probe.widget.data.WidgetConfigStore
import com.mmwx.probe.widget.data.WidgetFormatter
import com.mmwx.probe.widget.ui.MainWebActivity
import com.mmwx.probe.widget.ui.WidgetConfigureActivity
import com.mmwx.probe.widget.worker.RefreshSyncStore
import com.mmwx.probe.widget.worker.WidgetAlarmScheduler
import com.mmwx.probe.widget.worker.WidgetKind
import com.mmwx.probe.widget.worker.WidgetRefreshWorker

class CfmonitorWidgetProvider : AppWidgetProvider() {

    override fun onUpdate(
        context: Context,
        appWidgetManager: AppWidgetManager,
        appWidgetIds: IntArray,
    ) {
        refreshWidgets(context, appWidgetManager, appWidgetIds)
    }

    private fun refreshWidgets(context: Context, appWidgetManager: AppWidgetManager, appWidgetIds: IntArray, replaceSchedule: Boolean = false) {
        val store = WidgetConfigStore(context)
        for (appWidgetId in appWidgetIds) {
            updateAppWidget(context, appWidgetManager, appWidgetId)
            val config = store.getConfig(appWidgetId)
            if (config != null) {
                WidgetRefreshWorker.schedulePeriodic(context, appWidgetId, config.refreshMinutes, replaceSchedule)
                if (store.getSnapshot(appWidgetId) == null && store.getError(appWidgetId) == null) {
                    WidgetRefreshWorker.enqueueImmediate(context, appWidgetId, initialOnly = true)
                }
            }
        }
        WidgetAlarmScheduler.align(context, WidgetKind.PROBE, forceReschedule = replaceSchedule)
    }

    override fun onReceive(context: Context, intent: Intent) {
        super.onReceive(context, intent)
        when (intent.action) {
            Intent.ACTION_MY_PACKAGE_REPLACED -> {
                val manager = AppWidgetManager.getInstance(context)
                val ids = manager.getAppWidgetIds(
                    ComponentName(context, CfmonitorWidgetProvider::class.java),
                )
                if (ids.isNotEmpty()) {
                    refreshWidgets(context, manager, ids, replaceSchedule = true)
                }
            }
            ACTION_REFRESH -> {
                val appWidgetId = intent.getIntExtra(
                    AppWidgetManager.EXTRA_APPWIDGET_ID,
                    AppWidgetManager.INVALID_APPWIDGET_ID,
                )
                if (appWidgetId != AppWidgetManager.INVALID_APPWIDGET_ID) {
                    val manager = AppWidgetManager.getInstance(context)
                    val views = buildBaseViews(context, appWidgetId, refreshing = true)
                    manager.partiallyUpdateAppWidget(appWidgetId, views)
                    WidgetRefreshWorker.enqueueImmediate(context, appWidgetId, force = true)
                }
            }
        }
    }

    override fun onDeleted(context: Context, appWidgetIds: IntArray) {
        val store = WidgetConfigStore(context)
        for (appWidgetId in appWidgetIds) {
            WidgetRefreshWorker.cancel(context, appWidgetId)
            RefreshSyncStore.clearWidget(context, WidgetKind.PROBE, appWidgetId)
            store.deleteWidget(appWidgetId)
        }
        WidgetAlarmScheduler.syncAfterDelete(context, WidgetKind.PROBE, appWidgetIds)
    }

    override fun onDisabled(context: Context) {
        WidgetAlarmScheduler.cancel(context, WidgetKind.PROBE)
    }

    companion object {
        const val ACTION_REFRESH = "com.mmwx.probe.widget.ACTION_REFRESH"

        fun updateAppWidget(
            context: Context,
            appWidgetManager: AppWidgetManager,
            appWidgetId: Int,
        ) {
            val views = buildBaseViews(context, appWidgetId, refreshing = false)
            appWidgetManager.updateAppWidget(appWidgetId, views)
        }

        private fun buildBaseViews(
            context: Context,
            appWidgetId: Int,
            refreshing: Boolean,
        ): RemoteViews {
            val store = WidgetConfigStore(context)
            val config = store.getConfig(appWidgetId)
            val snapshot = store.getSnapshot(appWidgetId)
            val lastError = store.getError(appWidgetId)

            val views = RemoteViews(context.packageName, R.layout.widget_cfmonitor)

            if (snapshot != null) {
                views.setTextViewText(
                    R.id.widget_online_count,
                    "在线 ${snapshot.summary.onlineCount}/${snapshot.summary.totalCount}",
                )
                views.setTextViewText(
                    R.id.widget_download_speed,
                    "↓ ${WidgetFormatter.formatSpeed(snapshot.summary.downloadBps)}",
                )
                views.setTextViewText(
                    R.id.widget_upload_speed,
                    "↑ ${WidgetFormatter.formatSpeed(snapshot.summary.uploadBps)}",
                )
                val clock = WidgetFormatter.formatUpdatedClock(snapshot.updatedMs)
                val statusLabel = when {
                    refreshing -> "$clock · 刷新中"
                    lastError != null -> "$clock · 异常"
                    else -> clock
                }
                views.setTextViewText(R.id.widget_updated_at, statusLabel)
            } else {
                views.setTextViewText(R.id.widget_online_count, "在线 0/0")
                views.setTextViewText(R.id.widget_download_speed, "↓ —")
                views.setTextViewText(R.id.widget_upload_speed, "↑ —")
                views.setTextViewText(
                    R.id.widget_updated_at,
                    if (refreshing) "刷新中" else "--:--",
                )
            }

            val emptyMessage = when {
                config == null -> context.getString(R.string.empty_placeholder)
                lastError != null -> "获取失败：$lastError"
                snapshot != null && snapshot.nodes.isEmpty() -> "当前暂无在线或已配置节点"
                else -> context.getString(R.string.empty_placeholder)
            }
            views.setTextViewText(R.id.widget_empty_view, emptyMessage)

            // Attach RemoteViewsService adapter for scrollable node list
            val serviceIntent = Intent(context, CfmonitorRemoteViewsService::class.java).apply {
                putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, appWidgetId)
                data = Uri.parse("cfmonitor://widget/$appWidgetId")
            }
            views.setRemoteAdapter(R.id.widget_node_list, serviceIntent)
            views.setEmptyView(R.id.widget_node_list, R.id.widget_empty_view)

            // Row click template -> unified in-app MainWebActivity (never passes WIDGET_TOKEN)
            val rowTemplateIntent = Intent(context, MainWebActivity::class.java)
            val rowTemplatePendingIntent = PendingIntent.getActivity(
                context,
                appWidgetId * 10 + 1,
                rowTemplateIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE,
            )
            views.setPendingIntentTemplate(R.id.widget_node_list, rowTemplatePendingIntent)

            // Header click -> open unified MainWebActivity or configure activity if unconfigured
            val headerIntent = if (config != null) {
                Intent(context, MainWebActivity::class.java).apply {
                    putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, appWidgetId)
                }
            } else {
                configureIntent(context, appWidgetId)
            }
            val headerPendingIntent = PendingIntent.getActivity(
                context,
                appWidgetId * 10 + 2,
                headerIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
            views.setOnClickPendingIntent(R.id.widget_header_open_pwa, headerPendingIntent)
            views.setOnClickPendingIntent(R.id.widget_empty_view, headerPendingIntent)

            // Refresh button -> broadcast ACTION_REFRESH
            val refreshIntent = Intent(context, CfmonitorWidgetProvider::class.java).apply {
                action = ACTION_REFRESH
                putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, appWidgetId)
            }
            val refreshPendingIntent = PendingIntent.getBroadcast(
                context,
                appWidgetId * 10 + 3,
                refreshIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
            views.setOnClickPendingIntent(R.id.widget_btn_refresh, refreshPendingIntent)

            // Settings button -> open WidgetConfigureActivity
            val settingsPendingIntent = PendingIntent.getActivity(
                context,
                appWidgetId * 10 + 4,
                configureIntent(context, appWidgetId),
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
            views.setOnClickPendingIntent(R.id.widget_btn_settings, settingsPendingIntent)

            return views
        }

        private fun configureIntent(context: Context, appWidgetId: Int): Intent {
            return Intent(context, WidgetConfigureActivity::class.java).apply {
                action = AppWidgetManager.ACTION_APPWIDGET_CONFIGURE
                putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, appWidgetId)
            }
        }
    }
}
