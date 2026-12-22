package com.mmwx.probe.widget.data

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color as AndroidColor
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RadialGradient
import android.graphics.RectF
import android.graphics.Shader
import org.json.JSONObject
import kotlin.math.roundToInt

data class DubiasModelResult(
    val label: String = "",
    val expected: String = "",
    val prediction: String = "",
    val predictionName: String = "",
    val probability: Double? = null,
    val decision: String = "",
    val rank: Int? = null,
    val ok: Boolean = false,
    val error: String = "",
)

data class DubiasInfo(
    val checkedAt: String = "",
    val hasIssue: Boolean = false,
    val models: Map<String, DubiasModelResult> = emptyMap(),
)

data class QuotaAccount(
    val id: String,
    val kind: String,
    val title: String,
    val subtitle: String,
    val remaining5h: Int?,
    val remaining7d: Int?,
    val reset5hIn: String,
    val reset7dIn: String,
    val pace5h: Int?,
    val pace7d: Int?,
    val flyapiDaily: String,
    val flyapiWeekly: String,
    val error: String,
    val plan: String = "",
    val stale: Boolean = false,
    val dubias: DubiasInfo? = null,
)

data class QuotaSnapshot(val updatedLabel: String, val accounts: List<QuotaAccount>)

object QuotaParser {
    private val DUBIAS_ALLOWED_PREDICTIONS = mapOf(
        "gpt-6.2-sol" to setOf("gpt-6.2-sol", "gpt-6.3-astra"),
        "gpt-6.3-astra" to setOf("gpt-6.3-astra"),
    )

    fun percent(value: Double?): Int = value?.takeIf { it.isFinite() }?.coerceIn(0.0, 100.0)?.roundToInt() ?: -1

    private fun JSONObject.text(key: String, maxLen: Int = 64): String = optString(key, "").trim().take(maxLen)
    private fun JSONObject.number(key: String): Int? {
        if (isNull(key) || !has(key)) return null
        val value = optDouble(key, Double.NaN)
        return percent(value).takeIf { it >= 0 }
    }
    private fun JSONObject.pace(key: String): Int? {
        if (isNull(key) || !has(key)) return null
        return optDouble(key, Double.NaN).takeIf { it.isFinite() }?.roundToInt()
    }
    private fun JSONObject.optDubias(): DubiasInfo? {
        val obj = optJSONObject("dubias") ?: return null
        val modelsObj = obj.optJSONObject("models")
        val models = linkedMapOf<String, DubiasModelResult>()
        if (modelsObj != null) {
            val keys = modelsObj.keys()
            while (keys.hasNext()) {
                val modelId = keys.next()
                val entry = modelsObj.optJSONObject(modelId) ?: continue
                val prob = if (entry.isNull("probability") || !entry.has("probability")) {
                    null
                } else {
                    entry.optDouble("probability", Double.NaN).takeIf { it.isFinite() }
                }
                val rank = if (entry.isNull("rank") || !entry.has("rank")) {
                    null
                } else {
                    entry.optInt("rank", -1).takeIf { it > 0 }
                }
                models[modelId] = DubiasModelResult(
                    label = entry.text("label", 32),
                    expected = entry.text("expected", 64),
                    prediction = entry.text("prediction", 64),
                    predictionName = entry.text("prediction_name", 64),
                    probability = prob,
                    decision = entry.text("decision", 32),
                    rank = rank,
                    ok = entry.optBoolean("ok", false),
                    error = if (entry.isNull("error")) "" else entry.text("error", 200),
                )
            }
        }
        return DubiasInfo(
            checkedAt = obj.text("checked_at", 48),
            hasIssue = obj.optBoolean("has_issue", false),
            models = models,
        )
    }

    /** Matches desktop notch_ui.py dubias_entry_ok exactly. */
    fun dubiasEntryOk(modelId: String, entry: DubiasModelResult?): Boolean? {
        if (entry == null) return null
        if (entry.error.isNotBlank()) return false
        val pred = entry.prediction.trim().lowercase()
        val decision = entry.decision.trim().lowercase()
        if (pred.isNotEmpty() && decision !in setOf("not_model", "unscorable", "error")) {
            val allowed = DUBIAS_ALLOWED_PREDICTIONS[modelId] ?: setOf(modelId)
            return pred in allowed
        }
        return entry.ok
    }

    /** Matches desktop notch_ui.py dubias_has_issue exactly. */
    fun dubiasHasIssue(account: QuotaAccount): Boolean {
        val dubias = account.dubias ?: return false
        if (dubias.models.isNotEmpty()) {
            return dubias.models.any { (modelId, entry) -> dubiasEntryOk(modelId, entry) == false }
        }
        return dubias.hasIssue
    }

    fun accountKey(account: QuotaAccount): String {
        val id = account.id.trim()
        if (id.isNotEmpty()) return id
        return "${account.kind}:${account.subtitle.ifBlank { account.title }}"
    }

    fun sortAccounts(accounts: List<QuotaAccount>, order: List<String>): List<QuotaAccount> {
        if (order.isEmpty()) return accounts
        val rank = LinkedHashMap<String, Int>(order.size)
        for (raw in order) {
            val key = raw.trim()
            if (key.isNotEmpty() && key !in rank) {
                rank[key] = rank.size
            }
        }
        val fallback = rank.size
        return accounts
            .withIndex()
            .sortedWith(compareBy({ rank[accountKey(it.value)] ?: fallback }, { it.index }))
            .map { it.value }
    }

    fun parse(raw: String): QuotaSnapshot {
        val root = JSONObject(raw)
        val list = root.optJSONArray("accounts") ?: throw org.json.JSONException("accounts missing")
        val accounts = List(list.length()) { i ->
            val item = list.getJSONObject(i)
            QuotaAccount(
                id = item.text("id", 128),
                kind = item.text("kind").ifBlank { "codex" },
                title = item.text("title").ifBlank { "Account" },
                subtitle = item.text("subtitle"),
                remaining5h = item.number("remaining_5h"),
                remaining7d = item.number("remaining_7d"),
                reset5hIn = item.text("reset_5h_in"),
                reset7dIn = item.text("reset_7d_in"),
                pace5h = item.pace("pace_5h"),
                pace7d = item.pace("pace_7d"),
                flyapiDaily = item.text("flyapi_daily"),
                flyapiWeekly = item.text("flyapi_weekly"),
                error = if (item.isNull("error")) "" else item.text("error", 200),
                plan = item.text("plan", 32),
                stale = item.optBoolean("stale", false),
                dubias = item.optDubias(),
            )
        }
        return QuotaSnapshot(root.text("updated_label").ifBlank { "--:--" }, accounts)
    }

    /** Matches the original desktop pace_color mapping. */
    fun paceColorInt(pace: Int?): Int {
        if (pace == null || pace == 0) return AndroidColor.parseColor("#9AA1AD")
        if (pace > 0) return AndroidColor.parseColor("#28E07B")
        val weight = ((-pace - 3).toFloat() / 22f).coerceIn(0f, 1f)
        val r = (0xF5 + (0xFF - 0xF5) * weight).roundToInt()
        val g = (0xE4 + (0x63 - 0xE4) * weight).roundToInt()
        val b = (0x00 + (0x69 - 0x00) * weight).roundToInt()
        return AndroidColor.rgb(r, g, b)
    }
}

/** Renders the exact desktop dual concentric ring bitmap for each account. */
object QuotaRingRenderer {
    fun render(account: QuotaAccount, hasError: Boolean, sizePx: Int = 192): Bitmap {
        val bitmap = Bitmap.createBitmap(sizePx, sizePx, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        val scale = sizePx / 48f
        canvas.save()
        canvas.scale(scale, scale)

        val outerRect = RectF(4f, 4f, 44f, 44f)
        val innerRect = RectF(9f, 9f, 39f, 39f)
        val cx = 24f
        val cy = 24f

        val hasDubiasIssue = QuotaParser.dubiasHasIssue(account)

        // Radial gradient circle background: red (#d92d3a -> #6e0e18) on dubias issue, dark otherwise.
        val bgPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.FILL
            shader = RadialGradient(
                cx, cy, 18f,
                AndroidColor.parseColor(if (hasDubiasIssue) "#D92D3A" else "#191D23"),
                AndroidColor.parseColor(if (hasDubiasIssue) "#6E0E18" else "#090B0E"),
                Shader.TileMode.CLAMP,
            )
        }
        canvas.drawOval(outerRect, bgPaint)

        // Outer ring = 7d, inner ring = 5h (or 1d for FlyAPI).
        drawRing(canvas, outerRect, account.remaining7d, account.pace7d, 3.0f)
        drawRing(canvas, innerRect, account.remaining5h, account.pace5h, 2.5f)

        // Center provider glyph.
        drawProviderGlyph(canvas, account.kind, cx, cy, 15f)

        // Stale / fetch error / account error badge dot (#FF4500).
        if (hasError || account.stale || account.error.isNotBlank()) {
            val dotStroke = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                style = Paint.Style.STROKE
                strokeWidth = 1.5f
                color = AndroidColor.parseColor("#050505")
            }
            val dotFill = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                style = Paint.Style.FILL
                color = AndroidColor.parseColor("#FF4500")
            }
            canvas.drawCircle(40f, 8f, 3.5f, dotFill)
            canvas.drawCircle(40f, 8f, 3.5f, dotStroke)
        }

        canvas.restore()
        return bitmap
    }

    private fun drawRing(
        canvas: Canvas,
        rect: RectF,
        remaining: Int?,
        pace: Int?,
        strokeWidth: Float,
    ) {
        val trackPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            this.strokeWidth = strokeWidth
            color = AndroidColor.parseColor("#202328")
        }
        canvas.drawOval(rect, trackPaint)

        if (remaining != null && remaining > 0) {
            val color = QuotaParser.paceColorInt(pace)
            val sweep = (remaining.coerceIn(0, 100) / 100f) * 360f
            val glowColor = AndroidColor.argb(
                64,
                AndroidColor.red(color),
                AndroidColor.green(color),
                AndroidColor.blue(color),
            )
            val glowPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                style = Paint.Style.STROKE
                this.strokeWidth = strokeWidth + 2f
                strokeCap = Paint.Cap.ROUND
                this.color = glowColor
            }
            val arcPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                style = Paint.Style.STROKE
                this.strokeWidth = strokeWidth
                strokeCap = Paint.Cap.ROUND
                this.color = color
            }
            canvas.drawArc(rect, -90f, sweep, false, glowPaint)
            canvas.drawArc(rect, -90f, sweep, false, arcPaint)
        }
    }

    private fun drawProviderGlyph(canvas: Canvas, kind: String, cx: Float, cy: Float, size: Float) {
        canvas.save()
        canvas.translate(cx, cy)
        val s = size / 20f
        when (kind) {
            "codex", "flyapi" -> {
                canvas.scale(s, s)
                val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                    style = Paint.Style.STROKE
                    strokeWidth = 1.25f
                    strokeCap = Paint.Cap.ROUND
                    strokeJoin = Paint.Join.ROUND
                    color = AndroidColor.parseColor("#F1F3F5")
                }
                val strand = Path().apply {
                    moveTo(-4f, 4.6f)
                    lineTo(-4f, -4.3f)
                    cubicTo(-4f, -9.8f, 3.0f, -11.2f, 5.5f, -6.6f)
                    lineTo(1.9f, -4.5f)
                    lineTo(-1.8f, -2.4f)
                    lineTo(-1.8f, 2.2f)
                }
                repeat(6) {
                    canvas.drawPath(strand, paint)
                    canvas.rotate(60f)
                }
            }
            "claude" -> {
                val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                    style = Paint.Style.STROKE
                    strokeWidth = 1.9f * s
                    strokeCap = Paint.Cap.ROUND
                    color = AndroidColor.parseColor("#D97757")
                }
                val rays = floatArrayOf(9f, 7f, 8.5f, 6.5f, 9f, 7.5f, 8f, 6.5f, 9f, 7f, 8.5f, 7f)
                rays.forEachIndexed { index, length ->
                    canvas.drawLine(0f, 2.2f * s, 0f, length * s, paint)
                    canvas.rotate(30f + if (index % 2 == 1) 3f else -3f)
                }
            }
            "agy" -> {
                canvas.scale(s, s)
                val sparkle = Path().apply {
                    moveTo(0f, -10f)
                    quadTo(2f, -2f, 10f, 0f)
                    quadTo(2f, 2f, 0f, 10f)
                    quadTo(-2f, 2f, -10f, 0f)
                    quadTo(-2f, -2f, 0f, -10f)
                    close()
                }
                val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                    style = Paint.Style.FILL
                    shader = LinearGradient(
                        -8f, -8f, 8f, 8f,
                        AndroidColor.parseColor("#A884FF"),
                        AndroidColor.parseColor("#5ECBFA"),
                        Shader.TileMode.CLAMP,
                    )
                }
                canvas.drawPath(sparkle, paint)
            }
        }
        canvas.restore()
    }
}
