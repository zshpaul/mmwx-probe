package com.mmwx.probe.widget.widget

import android.appwidget.AppWidgetManager
import android.content.Context
import android.content.Intent
import android.widget.RemoteViews
import android.widget.RemoteViewsService
import androidx.core.content.ContextCompat
import com.mmwx.probe.widget.R
import com.mmwx.probe.widget.data.WidgetConfigStore
import com.mmwx.probe.widget.data.WidgetFormatter
import com.mmwx.probe.widget.data.WidgetNode

class CfmonitorRemoteViewsService : RemoteViewsService() {
    override fun onGetViewFactory(intent: Intent): RemoteViewsFactory {
        val appWidgetId = intent.getIntExtra(
            AppWidgetManager.EXTRA_APPWIDGET_ID,
            AppWidgetManager.INVALID_APPWIDGET_ID,
        )
        return CfmonitorRemoteViewsFactory(applicationContext, appWidgetId)
    }
}

private class CfmonitorRemoteViewsFactory(
    private val context: Context,
    private val appWidgetId: Int,
) : RemoteViewsService.RemoteViewsFactory {

    private val store = WidgetConfigStore(context)
    private var nodes: List<WidgetNode> = emptyList()
    private var baseUrl: String = ""

    override fun onCreate() {
        loadFromStore()
    }

    override fun onDataSetChanged() {
        loadFromStore()
    }

    override fun onDestroy() {
        nodes = emptyList()
    }

    override fun getCount(): Int = nodes.size

    override fun getViewAt(position: Int): RemoteViews {
        val views = RemoteViews(context.packageName, R.layout.widget_cfmonitor_row)
        val node = nodes.getOrNull(position) ?: return views

        views.setImageViewResource(
            R.id.row_status_dot,
            if (node.online) R.drawable.dot_online else R.drawable.dot_offline,
        )
        views.setTextViewText(R.id.row_flag, WidgetFormatter.flagOrFallback(node))
        views.setTextViewText(R.id.row_name, node.name)
        views.setTextColor(
            R.id.row_name,
            ContextCompat.getColor(
                context,
                if (node.online) R.color.text_primary else R.color.text_muted,
            ),
        )

        views.setTextViewText(
            R.id.row_traffic,
            WidgetFormatter.formatTraffic(
                node.trafficUsedBytes,
                node.trafficTotalBytes,
                node.trafficUnitBase,
                node.trafficPct,
            ),
        )
        views.setTextColor(
            R.id.row_traffic,
            ContextCompat.getColor(
                context,
                if (node.online) R.color.text_secondary else R.color.text_muted,
            ),
        )
        views.setProgressBar(
            R.id.row_traffic_bar,
            100,
            WidgetFormatter.trafficProgressInt(
                node.trafficPct,
                node.trafficUsedBytes,
                node.trafficTotalBytes,
            ),
            false,
        )

        views.setTextViewText(R.id.row_latency, WidgetFormatter.formatLatency(node.latencyMs))
        val latencyColorRes = when {
            !node.online || node.latencyMs == null -> R.color.text_muted
            node.latencyMs <= 120 -> R.color.latency_good
            node.latencyMs <= 200 -> R.color.latency_warn
            else -> R.color.latency_bad
        }
        views.setTextColor(R.id.row_latency, ContextCompat.getColor(context, latencyColorRes))

        views.setTextViewText(R.id.row_loss, WidgetFormatter.formatLoss(node.lossPct))
        val lossColorRes = when {
            !node.online || node.lossPct == null -> R.color.text_muted
            node.lossPct <= 0.5 -> R.color.loss_good
            node.lossPct <= 3.0 -> R.color.latency_warn
            else -> R.color.latency_bad
        }
        views.setTextColor(R.id.row_loss, ContextCompat.getColor(context, lossColorRes))

        if (baseUrl.isNotBlank()) {
            val fillInIntent = Intent().apply {
                putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, appWidgetId)
            }
            views.setOnClickFillInIntent(R.id.row_root, fillInIntent)
        }

        return views
    }

    override fun getLoadingView(): RemoteViews? = null

    override fun getViewTypeCount(): Int = 1

    override fun getItemId(position: Int): Long {
        return nodes.getOrNull(position)?.id?.hashCode()?.toLong() ?: position.toLong()
    }

    override fun hasStableIds(): Boolean = true

    private fun loadFromStore() {
        baseUrl = store.getConfig(appWidgetId)?.baseUrl.orEmpty()
        nodes = store.getSnapshot(appWidgetId)?.nodes.orEmpty()
    }
}
