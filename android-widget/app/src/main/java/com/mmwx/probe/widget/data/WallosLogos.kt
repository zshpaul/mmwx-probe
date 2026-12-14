package com.mmwx.probe.widget.data

import android.graphics.*
import android.util.LruCache
import java.net.URL
import javax.net.ssl.HttpsURLConnection

internal object WallosLogos {
    private val cache = LruCache<String, Bitmap>(48)
    private val filename = Regex("[A-Za-z0-9_-][A-Za-z0-9_.-]{0,120}\\.(png|jpe?g|webp|gif)", RegexOption.IGNORE_CASE)

    fun cached(name: String?): Bitmap? = name?.let(cache::get)

    fun load(names: List<String>) {
        for (name in names.distinct()) {
            if (!filename.matches(name) || cache.get(name) != null) continue
            val image = runCatching { download(name) }.getOrNull() ?: continue
            cache.put(name, image)
        }
    }

    private fun download(name: String): Bitmap? {
        val connection = URL("https://wallos.zsh-web.uk/images/uploads/logos/$name").openConnection() as HttpsURLConnection
        try {
            connection.instanceFollowRedirects = false
            connection.connectTimeout = 1200
            connection.readTimeout = 1200
            if (connection.responseCode != 200 || connection.contentType?.startsWith("image/") != true) return null
            val bytes = connection.inputStream.use { input ->
                val output = java.io.ByteArrayOutputStream()
                val buffer = ByteArray(4096)
                while (true) {
                    val count = input.read(buffer)
                    if (count < 0) break
                    if (output.size() + count > 256 * 1024) return null
                    output.write(buffer, 0, count)
                }
                output.toByteArray()
            }
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
            if (bounds.outWidth !in 1..1024 || bounds.outHeight !in 1..1024) return null
            val bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.size) ?: return null
            val scale = minOf(128f / bitmap.width, 64f / bitmap.height)
            val width = (bitmap.width * scale).toInt().coerceAtLeast(1)
            val height = (bitmap.height * scale).toInt().coerceAtLeast(1)
            val result = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
            val canvas = Canvas(result)
            canvas.clipPath(Path().apply { addRoundRect(RectF(0f, 0f, width.toFloat(), height.toFloat()), 7f, 7f, Path.Direction.CW) })
            canvas.drawBitmap(bitmap, null, RectF(0f, 0f, width.toFloat(), height.toFloat()), Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG))
            bitmap.recycle()
            return result
        } finally {
            connection.disconnect()
        }
    }
}
