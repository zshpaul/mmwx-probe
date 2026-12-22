package com.mmwx.probe.widget.widget

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.view.View
import android.widget.RemoteViews
import com.mmwx.probe.widget.R
import com.mmwx.probe.widget.data.QuotaConfigStore
import com.mmwx.probe.widget.data.QuotaFetchResult
import com.mmwx.probe.widget.data.QuotaOrderStore
import com.mmwx.probe.widget.data.QuotaRingRenderer
import com.mmwx.probe.widget.data.WidgetFormatter
import com.mmwx.probe.widget.ui.MainWebActivity
import com.mmwx.probe.widget.ui.QuotaConfigureActivity
import com.mmwx.probe.widget.worker.QuotaRefreshWorker
import com.mmwx.probe.widget.worker.RefreshSyncStore
import com.mmwx.probe.widget.worker.WidgetAlarmScheduler
import com.mmwx.probe.widget.worker.WidgetKind
import java.util.concurrent.ConcurrentHashMap

class QuotaWidgetProvider : AppWidgetProvider() {
    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
        refreshWidgets(context, ids)
    }

    private fun refreshWidgets(context: Context, ids: IntArray, replaceSchedule: Boolean = false) {
        for (id in ids) {
            if (!owns(context, id)) continue
            val store = QuotaConfigStore(context, id)
            val cached = displayed[id]
            render(context, id, cached)
            if (store.token != null) {
                QuotaRefreshWorker.schedule(context, id, store.interval, replaceSchedule)
                if (cached == null) QuotaRefreshWorker.enqueue(context, id, initialOnly = true)
            }
        }
        WidgetAlarmScheduler.align(context, WidgetKind.QUOTA, forceReschedule = replaceSchedule)
    }

    override fun onReceive(context: Context, intent: Intent) {
        val manager = AppWidgetManager.getInstance(context)
        when (intent.action) {
            Intent.ACTION_MY_PACKAGE_REPLACED -> refreshWidgets(context,
                manager.getAppWidgetIds(ComponentName(context, QuotaWidgetProvider::class.java)), replaceSchedule = true)
            ACTION_REFRESH -> {
                val id = intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, -1)
                if (owns(context, id) && QuotaConfigStore(context, id).token != null) {
                    QuotaRefreshWorker.enqueue(context, id, force = true)
                }
            }
            else -> super.onReceive(context, intent)
        }
    }

    override fun onAppWidgetOptionsChanged(context: Context, manager: AppWidgetManager, id: Int, options: Bundle) {
        render(context, id, displayed[id])
    }

    override fun onDeleted(context: Context, ids: IntArray) {
        for (id in ids) {
            displayed.remove(id)
            staleErrors.remove(id)
            QuotaConfigStore(context, id).delete()
            RefreshSyncStore.clearWidget(context, WidgetKind.QUOTA, id)
            QuotaRefreshWorker.cancel(context, id)
        }
        WidgetAlarmScheduler.syncAfterDelete(context, WidgetKind.QUOTA, ids)
    }

    override fun onDisabled(context: Context) {
        WidgetAlarmScheduler.cancel(context, WidgetKind.QUOTA)
    }

    companion object {
        const val ACTION_REFRESH = "com.mmwx.probe.widget.ACTION_QUOTA_REFRESH"
        internal val displayed = ConcurrentHashMap<Int, QuotaFetchResult>()
        private val staleErrors = ConcurrentHashMap<Int, String>()

        fun owns(context: Context, id: Int) = id > 0 &&
            AppWidgetManager.getInstance(context).getAppWidgetInfo(id)?.provider == ComponentName(context, QuotaWidgetProvider::class.java)

        fun open(context: Context) = Intent(context, MainWebActivity::class.java)
            .setAction("com.mmwx.probe.widget.OPEN_QUOTA").putExtra(MainWebActivity.EXTRA_START_PATH, "/quota/")

        fun rerenderAll(context: Context) {
            val manager = AppWidgetManager.getInstance(context)
            val ids = manager.getAppWidgetIds(ComponentName(context, QuotaWidgetProvider::class.java))
            for (id in ids) {
                if (owns(context, id)) render(context, id, displayed[id])
            }
        }

        // Called on the main thread so a completed request cannot race a configuration change.
        fun render(context: Context, id: Int, result: QuotaFetchResult?) {
            if (!owns(context, id)) return
            val previousSuccess = displayed[id] as? QuotaFetchResult.Success
            val snapshot: com.mmwx.probe.widget.data.QuotaSnapshot?
            val fetchError: QuotaFetchResult.Failure?
            var hasFetchError = false
            when {
                result == null -> {
                    displayed.remove(id)
                    staleErrors.remove(id)
                    snapshot = null
                    fetchError = null
                }
                result is QuotaFetchResult.Success -> {
                    displayed[id] = result
                    staleErrors.remove(id)
                    snapshot = result.snapshot
                    fetchError = null
                }
                result is QuotaFetchResult.Failure && !result.expired && previousSuccess != null -> {
                    staleErrors[id] = result.message
                    snapshot = previousSuccess.snapshot
                    fetchError = result
                    hasFetchError = true
                }
                else -> {
                    displayed[id] = result
                    staleErrors.remove(id)
                    snapshot = null
                    fetchError = result as? QuotaFetchResult.Failure
                    hasFetchError = true
                }
            }
            val manager = AppWidgetManager.getInstance(context)
            val configured = QuotaConfigStore(context, id).token != null
            val error = fetchError
            val orderedAccounts = snapshot?.accounts?.let { QuotaOrderStore(context).sort(it) }.orEmpty()
            val views = RemoteViews(context.packageName, R.layout.widget_quota)
            val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            val settings = PendingIntent.getActivity(context, id, Intent(context, QuotaConfigureActivity::class.java)
                .putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, id), flags)
            val page = PendingIntent.getActivity(context, id, open(context)
                .putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, id), flags)
            val refresh = PendingIntent.getBroadcast(context, id, Intent(context, QuotaWidgetProvider::class.java)
                .setAction(ACTION_REFRESH).putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, id), flags)
            val emptyText = when {
                error != null -> error.message
                !configured -> "点击设置额度令牌"
                snapshot == null -> "正在读取额度…"
                else -> "暂无额度账号"
            }
            val hasAccounts = orderedAccounts.isNotEmpty()
            views.setTextViewText(R.id.quota_empty, emptyText)
            views.setViewVisibility(R.id.quota_empty, if (hasAccounts) View.GONE else View.VISIBLE)
            val updatedClock = if (hasAccounts) {
                val lastSuccessMs = RefreshSyncStore.getLastSuccessMs(context, WidgetKind.QUOTA, id)
                WidgetFormatter.formatUpdatedClock(lastSuccessMs.takeIf { it > 0L })
            } else {
                "--:--"
            }
            val showUpdated = hasAccounts && updatedClock != "--:--"
            views.setTextViewText(R.id.quota_updated, updatedClock)
            views.setViewVisibility(R.id.quota_updated, if (showUpdated) View.VISIBLE else View.GONE)
            if (showUpdated) {
                views.setOnClickPendingIntent(R.id.quota_updated, page)
            }
            val options = manager.getAppWidgetOptions(id)
            val config = com.mmwx.probe.widget.data.QuotaLayout.calculate(
                options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH).takeIf { it > 0 } ?: 160,
                options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT).takeIf { it > 0 } ?: 48,
                orderedAccounts.size,
            )
            val ringLayout = when (config.diameter) {
                62 -> R.layout.widget_quota_ring_62
                54 -> R.layout.widget_quota_ring_54
                46 -> R.layout.widget_quota_ring_46
                36 -> R.layout.widget_quota_ring_36
                28 -> R.layout.widget_quota_ring_28
                else -> R.layout.widget_quota_ring_20
            }
            views.removeAllViews(R.id.quota_rings)
            for (accounts in orderedAccounts.take(config.shown).chunked(config.columns)) {
                val line = RemoteViews(context.packageName, R.layout.widget_quota_line)
                for (account in accounts) {
                    val accountError = hasFetchError || account.stale || account.error.isNotBlank()
                    line.addView(R.id.quota_line, RemoteViews(context.packageName, ringLayout).apply {
                        setImageViewBitmap(R.id.quota_ring, QuotaRingRenderer.render(account, accountError))
                        setContentDescription(R.id.quota_ring, account.title)
                        setOnClickPendingIntent(R.id.quota_ring, page)
                    })
                }
                views.addView(R.id.quota_rings, line)
            }
            views.setOnClickPendingIntent(R.id.quota_empty, when {
                !configured || error?.expired == true -> settings
                error != null -> refresh
                else -> page
            })
            manager.updateAppWidget(id, views)
        }
    }
}


