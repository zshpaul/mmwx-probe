package com.mmwx.probe.widget.ui

import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.FileProvider
import androidx.core.content.pm.PackageInfoCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import com.mmwx.probe.widget.data.Release
import com.mmwx.probe.widget.data.UpdatePolicy
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.OutputStream
import java.net.URL
import java.security.DigestOutputStream
import java.security.MessageDigest
import javax.net.ssl.HttpsURLConnection

// Only reachable from the native settings button. No WebView context, JS bridge,
// configurable origin, Intent parameters or widget credentials are used here.
@Suppress("DEPRECATION")
class AppUpdater(private val activity: AppCompatActivity) {
    private var job: Job? = null
    private var pending: Release? = null
    private val permission = activity.registerForActivityResult(ActivityResultContracts.StartActivityForResult()) {
        val release = pending ?: return@registerForActivityResult
        pending = null
        if (activity.packageManager.canRequestPackageInstalls()) download(release)
        else notice("未允许安装，已取消更新。")
    }

    private fun notice(text: String) {
        AlertDialog.Builder(activity).setMessage(text).setPositiveButton("知道了", null).show()
    }

    private fun <T> runTask(message: String, work: suspend () -> T, done: (T) -> Unit) {
        if (job?.isActive == true) return
        lateinit var task: Job
        val dialog = AlertDialog.Builder(activity).setMessage(message)
            .setNegativeButton("取消") { _, _ -> task.cancel() }
            .setOnCancelListener { task.cancel() }.show()
        task = activity.lifecycleScope.launch {
            try {
                val result = withContext(Dispatchers.IO) { work() }
                ensureActive()
                if (activity.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) done(result)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                ensureActive()
                if (!activity.isFinishing && !activity.isDestroyed) notice("检查、下载或验证失败，未安装。请检查网络和可用空间后重试。")
            } finally {
                if (!activity.isDestroyed) dialog.dismiss()
            }
        }
        job = task
    }

    fun check() {
        runTask("正在检查应用更新…", {
            val installed = activity.packageManager.getPackageInfo(activity.packageName, 0)
            val buffer = ByteArrayOutputStream()
            fetch(UpdatePolicy.FEED, 16 * 1024L, buffer)
            val code = PackageInfoCompat.getLongVersionCode(installed)
            code to UpdatePolicy.parse(buffer.toString("UTF-8"), code)
        }) { (current, release) ->
            if (release == null) notice("已是最新版本（v$current）。")
            else AlertDialog.Builder(activity).setTitle("发现新版本 v${release.code}")
                .setMessage("从 zsh-web.uk 下载 ${release.size / 1024} KiB？验证通过后由系统确认覆盖安装。")
                .setNegativeButton("取消", null)
                .setPositiveButton("下载更新") { _, _ ->
                    if (activity.packageManager.canRequestPackageInstalls()) download(release)
                    else AlertDialog.Builder(activity).setMessage("请在系统设置中允许此应用安装更新，返回后继续下载。")
                        .setNegativeButton("取消", null).setPositiveButton("前往设置") { _, _ ->
                            pending = release
                            try {
                                permission.launch(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                                    Uri.parse("package:${activity.packageName}")))
                            } catch (_: Exception) {
                                pending = null
                                notice("无法打开安装权限设置，请在系统设置中检查。")
                            }
                        }.show()
                }.show()
        }
    }

    private suspend fun fetch(address: String, limit: Long, output: OutputStream) {
        val connection = URL(address).openConnection() as HttpsURLConnection
        try {
            connection.instanceFollowRedirects = false
            connection.useCaches = false
            connection.connectTimeout = 10000
            connection.readTimeout = 15000
            connection.setRequestProperty("Accept-Encoding", "identity")
            connection.setRequestProperty("Cache-Control", "no-cache")
            require(connection.responseCode == 200 && connection.url.toString() == address)
            require(connection.contentLengthLong <= limit)
            connection.inputStream.use { stream ->
                val buffer = ByteArray(32768)
                var total = 0L
                while (true) {
                    currentCoroutineContext().ensureActive()
                    val count = stream.read(buffer)
                    if (count < 0) break
                    total += count
                    require(total <= limit)
                    output.write(buffer, 0, count)
                }
            }
        } finally {
            connection.disconnect()
        }
    }

    private fun PackageInfo.signer(): ByteArray {
        val signatures = if (Build.VERSION.SDK_INT >= 28) signingInfo?.apkContentsSigners else signatures
        return requireNotNull(signatures?.singleOrNull()).toByteArray()
    }

    private fun download(release: Release) {
        runTask("正在下载并校验 v${release.code}…", {
            val directory = File(activity.cacheDir, "updates").apply { mkdirs() }
            directory.listFiles()?.filter { it.lastModified() < System.currentTimeMillis() - 86400000L }
                ?.forEach { it.delete() }
            val file = File.createTempFile("update-", ".apk", directory)
            try {
                val digest = MessageDigest.getInstance("SHA-256")
                DigestOutputStream(file.outputStream(), digest).use { fetch(release.url, release.size, it) }
                currentCoroutineContext().ensureActive()
                UpdatePolicy.verifyBytes(release, digest.digest(), file.length())
                val flags = if (Build.VERSION.SDK_INT >= 28) PackageManager.GET_SIGNING_CERTIFICATES else PackageManager.GET_SIGNATURES
                val pm = activity.packageManager
                val installed = pm.getPackageInfo(activity.packageName, flags)
                val archive = requireNotNull(pm.getPackageArchiveInfo(file.path, flags))
                UpdatePolicy.verify(release, PackageInfoCompat.getLongVersionCode(installed),
                    PackageInfoCompat.getLongVersionCode(archive), archive.packageName,
                    installed.signer(), archive.signer())
                file
            } catch (e: Exception) {
                file.delete()
                throw e
            }
        }) { file ->
            val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.updates", file)
            activity.startActivity(Intent(Intent.ACTION_INSTALL_PACKAGE, uri).apply {
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            })
        }
    }
}
