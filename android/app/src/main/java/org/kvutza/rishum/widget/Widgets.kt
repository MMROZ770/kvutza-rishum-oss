package org.kvutza.rishum.widget

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.webkit.CookieManager
import android.widget.RemoteViews
import org.json.JSONObject
import org.kvutza.rishum.Config
import org.kvutza.rishum.Net
import org.kvutza.rishum.Notifier
import org.kvutza.rishum.Prefs
import org.kvutza.rishum.R
import org.kvutza.rishum.Status
import org.kvutza.rishum.SyncStatus
import java.net.HttpURLConnection
import java.net.URL
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.Executors

/** Registration status on the home screen: connection, and how many marks wait on this device. Updated on every change. */
class StatusWidget : AppWidgetProvider() {
    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) = Widgets.updateStatus(context, Status.current)
}

/** Dashboard numbers for staff phones: the current seder, today's attendance, approvals, absence streaks. */
class DashboardWidget : AppWidgetProvider() {
    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
        Widgets.showDashboard(context)
        Widgets.refreshDashboard(context)
    }

    override fun onReceive(context: Context, intent: Intent) {
        super.onReceive(context, intent)
        if (intent.action == Widgets.REFRESH) Widgets.refreshDashboard(context)
    }
}

object Widgets {
    const val REFRESH = "org.kvutza.rishum.WIDGET_REFRESH"
    private val io = Executors.newSingleThreadExecutor()

    private fun ids(ctx: Context, cls: Class<*>) = AppWidgetManager.getInstance(ctx).getAppWidgetIds(ComponentName(ctx, cls))

    fun updateStatus(ctx: Context, s: SyncStatus) {
        val ids = ids(ctx, StatusWidget::class.java)
        if (ids.isEmpty()) return
        val v = RemoteViews(ctx.packageName, R.layout.widget_status)
        v.setTextViewText(R.id.title, s.title)
        v.setTextViewText(R.id.body, Notifier.line(s))
        val busy = s.tone == "busy" && s.total > 0
        v.setViewVisibility(R.id.progress, if (busy) android.view.View.VISIBLE else android.view.View.GONE)
        if (busy) v.setProgressBar(R.id.progress, s.total, s.done.coerceIn(0, s.total), false)
        v.setTextViewText(R.id.count, if (s.waiting > 0) s.waiting.toString() else "")
        v.setImageViewResource(R.id.icon, if (s.online && s.error == null) R.drawable.ic_wifi else R.drawable.ic_wifi_off)
        v.setOnClickPendingIntent(R.id.root, Notifier.openIntent(ctx, "/register", 10))
        AppWidgetManager.getInstance(ctx).updateAppWidget(ids, v)
    }

    /** Draws the dashboard widget from the last numbers kept on the device */
    fun showDashboard(ctx: Context) {
        val ids = ids(ctx, DashboardWidget::class.java)
        if (ids.isEmpty()) return
        val p = Prefs.of(ctx)
        val data = p.getString("dashboard", null)?.let { try { JSONObject(it) } catch (_: Exception) { null } }
        val v = RemoteViews(ctx.packageName, R.layout.widget_dashboard)
        v.setTextViewText(R.id.today_label, ctx.getString(R.string.widget_today))
        v.setTextViewText(R.id.approvals_label, ctx.getString(R.string.widget_approvals))
        v.setTextViewText(R.id.streaks_label, ctx.getString(R.string.widget_streaks))
        val error = p.getString("dashboardError", null)
        if (data == null) {
            v.setTextViewText(R.id.seder, ctx.getString(when (error) { "auth" -> R.string.widget_need_login; "staff" -> R.string.widget_staff_only; else -> R.string.widget_loading }))
            for (id in listOf(R.id.today, R.id.approvals, R.id.streaks)) v.setTextViewText(id, "–")
        } else {
            val seder = data.optString("seder")
            v.setTextViewText(R.id.seder, if (seder.isNotEmpty()) ctx.getString(R.string.widget_seder, seder, data.optInt("marked"), data.optInt("members")) else ctx.getString(R.string.widget_no_seder))
            v.setTextViewText(R.id.today, if (data.isNull("ratio") || !data.has("ratio")) "–" else "${Math.round(data.optDouble("ratio") * 100)}%")
            v.setTextViewText(R.id.approvals, data.optInt("approvals").toString())
            v.setTextViewText(R.id.streaks, data.optInt("streaks").toString())
            val at = p.getLong("dashboardAt", 0)
            v.setTextViewText(R.id.updated, if (at > 0) SimpleDateFormat("HH:mm", Locale.getDefault()).format(Date(at)) else "")
        }
        v.setOnClickPendingIntent(R.id.root, Notifier.openIntent(ctx, "/dashboard", 11))
        v.setOnClickPendingIntent(R.id.refresh, PendingIntent.getBroadcast(ctx, 12, Intent(ctx, DashboardWidget::class.java).setAction(REFRESH),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE))
        AppWidgetManager.getInstance(ctx).updateAppWidget(ids, v)
    }

    /** Only the numbers the widget shows are kept on the device (no student names) */
    private fun summarize(d: JSONObject): JSONObject {
        var marked = 0; var members = 0
        d.optJSONArray("progress")?.let { a -> for (i in 0 until a.length()) a.optJSONObject(i)?.let { marked += it.optInt("marked"); members += it.optInt("members") } }
        val ratio = d.optJSONObject("kpis")?.optJSONObject("today")?.let { if (it.isNull("ratio")) null else it.optDouble("ratio") }
        val attention = d.optJSONObject("attention")
        return JSONObject().put("seder", d.optJSONObject("current")?.optString("name") ?: "").put("marked", marked).put("members", members)
            .put("ratio", ratio ?: JSONObject.NULL).put("approvals", attention?.optInt("approvalsToday") ?: 0).put("streaks", attention?.optInt("streakCount") ?: 0)
    }

    /** Fetches /api/dashboard with the signed-in session (the WebView's cookie), keeps the numbers and redraws */
    fun refreshDashboard(ctx: Context) {
        val app = ctx.applicationContext
        if (ids(app, DashboardWidget::class.java).isEmpty() || !Net.online) return
        val base = Config.baseUrl(app)
        io.execute {
            val p = Prefs.of(app)
            try {
                val c = URL("$base/api/dashboard").openConnection() as HttpURLConnection
                c.connectTimeout = 10_000; c.readTimeout = 20_000
                CookieManager.getInstance().getCookie(base)?.let { c.setRequestProperty("Cookie", it) }
                when (c.responseCode) {
                    200 -> p.edit().putString("dashboard", summarize(JSONObject(c.inputStream.bufferedReader().use { it.readText() })).toString())
                        .putLong("dashboardAt", System.currentTimeMillis()).remove("dashboardError").apply()
                    401 -> p.edit().remove("dashboard").putString("dashboardError", "auth").apply()
                    403 -> p.edit().remove("dashboard").putString("dashboardError", "staff").apply()
                }
                c.disconnect()
            } catch (_: Exception) { /* keep the last numbers */ }
            showDashboard(app)
        }
    }
}
