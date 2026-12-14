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
)

data class QuotaSnapshot(val updatedLabel: String, val accounts: List<QuotaAccount>)

object QuotaParser {
    fun percent(value: Double?): Int = value?.takeIf { it.isFinite() }?.coerceIn(0.0, 100.0)?.roundToInt() ?: -1

    private fun JSONObject.text(key: String): String = optString(key, "").trim().take(64)
    private fun JSONObject.number(key: String): Int? {
        if (isNull(key) || !has(key)) return null
        val value = optDouble(key, Double.NaN)
        return percent(value).takeIf { it >= 0 }
    }
    private fun JSONObject.pace(key: String): Int? {
        if (isNull(key) || !has(key)) return null
        return optDouble(key, Double.NaN).takeIf { it.isFinite() }?.roundToInt()
    }

    fun parse(raw: String): QuotaSnapshot {
        val root = JSONObject(raw)
        val list = root.optJSONArray("accounts") ?: throw org.json.JSONException("accounts missing")
        val accounts = List(list.length()) { i ->
            val item = list.getJSONObject(i)
            QuotaAccount(
                id = item.text("id"),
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
                error = item.text("error"),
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

        // Dark radial gradient circle background (transparent outside the ring).
        val bgPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.FILL
            shader = RadialGradient(
                cx, cy, 18f,
                AndroidColor.parseColor("#191D23"),
                AndroidColor.parseColor("#090B0E"),
                Shader.TileMode.CLAMP,
            )
        }
        canvas.drawOval(outerRect, bgPaint)

        // Outer ring = 7d, inner ring = 5h (or 1d for FlyAPI).
        drawRing(canvas, outerRect, account.remaining7d, account.pace7d, 3.0f)
        drawRing(canvas, innerRect, account.remaining5h, account.pace5h, 2.5f)

        // Center provider glyph.
        drawProviderGlyph(canvas, account.kind, cx, cy, 15f)

        // Stale / error badge dot.
        if (hasError || account.error.isNotBlank()) {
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
