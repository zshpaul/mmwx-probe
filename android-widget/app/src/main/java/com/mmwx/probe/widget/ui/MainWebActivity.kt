package com.mmwx.probe.widget.ui

import android.annotation.SuppressLint
import android.appwidget.AppWidgetManager
import android.content.ActivityNotFoundException
import android.content.ComponentName
import android.content.Intent
import android.net.Uri
import android.net.http.SslError
import android.os.Bundle
import android.os.Message
import android.view.View
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.SslErrorHandler
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import androidx.webkit.WebViewAssetLoader
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.ProgressBar
import android.widget.TextView
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AppCompatActivity
import androidx.webkit.WebSettingsCompat
import androidx.webkit.WebViewFeature
import com.google.android.material.button.MaterialButton
import com.google.android.material.textfield.TextInputEditText
import com.mmwx.probe.widget.R
import com.mmwx.probe.widget.data.AppHome
import kotlinx.coroutines.runBlocking
import com.mmwx.probe.widget.data.NavigationDecision
import com.mmwx.probe.widget.data.WebNavigationPolicy
import com.mmwx.probe.widget.data.WidgetConfigStore
import com.mmwx.probe.widget.data.WidgetModelsParser
import com.mmwx.probe.widget.widget.CfmonitorWidgetProvider

class MainWebActivity : AppCompatActivity() {

    private val updater = AppUpdater(this)
    private lateinit var store: WidgetConfigStore
    private lateinit var webContainer: FrameLayout
    private lateinit var progressBar: ProgressBar
    private lateinit var loading: View
    private var loadGeneration = 0L
    private var pendingFrame = false
    private var loadingPulse: android.animation.ObjectAnimator? = null
    private lateinit var setupPanel: View
    private lateinit var inputBaseUrl: TextInputEditText
    private lateinit var errorText: TextView
    private lateinit var btnCancelSetup: MaterialButton
    private lateinit var btnSaveAndOpen: MaterialButton

    private data class Entry(val name: String, val logo: Int, val badge: Int, val url: String, val subtitle: String)
    private val services = listOf(
        Entry("额度监测", R.drawable.ic_service_quota, R.color.service_quota_badge, "https://zsh-web.uk/quota/", "额度与用量"),
        Entry("Probe", R.drawable.ic_service_probe, R.color.service_probe_badge, "https://zsh-web.uk/probe/", "节点与链路"),
        Entry("Wallos", R.drawable.ic_service_wallos, R.color.service_wallos_badge, "https://wallos.zsh-web.uk/", "近期续费"),
        Entry("ORA 移动工作台", R.drawable.ic_service_ora, R.color.service_ora_badge, "https://ora-mobile.zsh-web.uk/", "云端终端"),
        Entry("Papers", R.drawable.ic_service_papers, R.color.service_papers_badge, "https://papers.zsh-web.uk/", "文献阅读"),
        Entry("研究工作台", R.drawable.ic_service_research, R.color.service_research_badge, "https://monitor.zsh-web.uk:8443/", "研究空间"),
    )
    private lateinit var nativeHome: android.widget.LinearLayout
    private var atHome = false
    private var activeEntry: Entry? = null
    private var quotaInstance = AppWidgetManager.INVALID_APPWIDGET_ID
    private val parked = mutableMapOf<String, WebView>()
    private var warmed: WebView? = null

    private var webView: WebView? = null
    private var activeBaseUrl: String = ""
    private var backFrom: String? = null
    private var authPage: String? = null
    private var attemptedBasic = false

    private var quotaView = false
    private val configureQuota = registerForActivityResult(androidx.activity.result.contract.ActivityResultContracts.StartActivityForResult()) { result ->
        if (result.resultCode == RESULT_OK) {
            if (quotaView) {
                webView?.let { webContainer.removeView(it); it.destroy() }
                webView = null
                quotaView = false
            }
            parked.remove("quota")?.destroy()
            openQuota()
        }
        else if (webView == null) goHome()
    }



    companion object { const val EXTRA_START_PATH = "start_path" }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main_web)

        store = WidgetConfigStore(this)
        webContainer = findViewById(R.id.web_container)
        progressBar = findViewById(R.id.web_progress)
        loading = findViewById(R.id.web_loading)
        nativeHome = findViewById(R.id.native_home)
        buildHome()
        setupPanel = findViewById(R.id.setup_panel)
        inputBaseUrl = findViewById(R.id.input_app_base_url)
        errorText = findViewById(R.id.web_error_text)
        btnCancelSetup = findViewById(R.id.btn_cancel_setup)
        btnSaveAndOpen = findViewById(R.id.btn_save_and_open)

        setupToolbarAndForm()
        registerBackHandler()

        preconnectServices()
        loadFromIntentOrStore(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        loadFromIntentOrStore(intent)
    }

    override fun onDestroy() {
        loadingPulse?.cancel()
        webView?.let { wv ->
            runCatching {
                wv.stopLoading()
                webContainer.removeView(wv)
                wv.destroy()
            }
        }
        webView = null
        parked.values.forEach { it.destroy() }
        parked.clear()
        warmed?.destroy()
        warmed = null
        super.onDestroy()
    }

    // WebKit exposes WEB_AUTHENTICATION, but its lint allowlist omits it.
    @SuppressLint("SetJavaScriptEnabled", "WrongConstant")
    private fun ensureWebView(): WebView? {
        webView?.let { return it }
        return try {
            val created = warmed?.also { warmed = null } ?: WebView(this)
            created.setBackgroundColor(getColor(R.color.web_canvas))
            created.layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            )

            runCatching {
                val cookies = CookieManager.getInstance()
                cookies.setAcceptCookie(true)
                cookies.setAcceptThirdPartyCookies(created, false)
            }

            with(created.settings) {
                cacheMode = WebSettings.LOAD_DEFAULT
                javaScriptEnabled = true
                domStorageEnabled = true
                @Suppress("DEPRECATION")
                databaseEnabled = true
                javaScriptCanOpenWindowsAutomatically = false
                setSupportMultipleWindows(true)
                allowFileAccess = false
                allowContentAccess = false
                @Suppress("DEPRECATION")
                allowFileAccessFromFileURLs = false
                @Suppress("DEPRECATION")
                allowUniversalAccessFromFileURLs = false
                mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
                useWideViewPort = true
                loadWithOverviewMode = true
            }

            runCatching {
                if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_AUTHENTICATION)) {
                    WebSettingsCompat.setWebAuthenticationSupport(
                        created.settings,
                        WebSettingsCompat.WEB_AUTHENTICATION_SUPPORT_FOR_BROWSER,
                    )
                }
            }

            created.webChromeClient = object : WebChromeClient() {
                override fun onProgressChanged(view: WebView?, newProgress: Int) {
                    if (view === webView && pendingFrame) progressBar.progress = newProgress
                }

                override fun onCreateWindow(
                    view: WebView?,
                    isDialog: Boolean,
                    isUserGesture: Boolean,
                    resultMsg: Message?,
                ): Boolean {
                    val transport = resultMsg?.obj as? WebView.WebViewTransport ?: return false
                    return try {
                        val temp = WebView(this@MainWebActivity)
                        temp.webViewClient = object : WebViewClient() {
                            override fun shouldOverrideUrlLoading(
                                v: WebView?,
                                request: WebResourceRequest?,
                            ): Boolean {
                                val url = request?.url?.toString().orEmpty()
                                if (!handleNavigation(url, request?.isRedirect == true)) loadUrlSafely(url)
                                runCatching { temp.destroy() }
                                return true
                            }
                        }
                        transport.webView = temp
                        resultMsg.sendToTarget()
                        true
                    } catch (_: Throwable) {
                        false
                    }
                }
            }

            created.webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(
                    view: WebView?,
                    request: WebResourceRequest?,
                ): Boolean {
                    if (request?.isForMainFrame != true) return false
                    val targetUrl = request.url.toString()
                    return handleNavigation(targetUrl, request?.isRedirect == true)
                }

                override fun doUpdateVisitedHistory(view: WebView, url: String?, isReload: Boolean) {
                    updateNavigation(url)
                }

                override fun onPageStarted(view: WebView, url: String, favicon: android.graphics.Bitmap?) {
                    beginLoading(view)
                    if (authPage != url) {
                        authPage = url
                        attemptedBasic = false
                    }
                }

                override fun onPageCommitVisible(view: WebView, url: String) {
                    finishLoading(view)
                    val previous = backFrom
                    backFrom = null
                    if (previous != null && previous == url) goHome()
                }

                override fun onReceivedHttpAuthRequest(view: WebView, authHandler: android.webkit.HttpAuthHandler, host: String, realm: String) {
                    val origin = WebNavigationPolicy.basicOrigin(authPage, host, realm)
                    val saved = origin?.let { com.mmwx.probe.widget.data.ServiceCredentials(this@MainWebActivity).read(it) }
                    if (saved == null || attemptedBasic) {
                        authHandler.cancel()
                        showSetupPanel("请在服务设置中检查账号和密码")
                    } else {
                        attemptedBasic = true
                        authHandler.proceed(saved.first, saved.second)
                    }
                }

                override fun onReceivedSslError(
                    view: WebView?,
                    handler: SslErrorHandler?,
                    error: SslError?,
                ) {
                    handler?.cancel()
                    showSetupPanel("HTTPS 证书校验失败，已阻止不安全连接")
                }

                override fun onReceivedError(
                    view: WebView?,
                    request: WebResourceRequest?,
                    error: WebResourceError?,
                ) {
                    if (request?.isForMainFrame == true) {
                        val detail = error?.description?.toString()?.takeIf { it.isNotBlank() } ?: "网络不可用"
                        showSetupPanel("页面加载失败：$detail")
                    }
                }
            }

            webContainer.removeAllViews()
            webContainer.addView(created)
            webView = created
            created
        } catch (err: Throwable) {
            showSetupPanel("系统 WebView 初始化失败（${err.javaClass.simpleName}），请使用右上角在外部浏览器中打开")
            null
        }
    }

    private fun beginLoading(view: WebView) {
        if (view !== webView) return
        val entry = activeEntry
        findViewById<android.widget.ImageView>(R.id.web_loading_icon).apply {
            setImageResource(entry?.logo ?: R.drawable.ic_launcher_foreground)
            background = badgeBackground(entry?.badge ?: R.color.web_tile)
        }
        findViewById<TextView>(R.id.web_loading_label).text = "正在打开 ${entry?.name ?: "服务"}…"
        val generation = ++loadGeneration
        pendingFrame = true
        loadingPulse?.cancel()
        loading.animate().cancel()
        loading.alpha = 1f
        progressBar.progress = 0
        progressBar.visibility = View.VISIBLE
        loading.postDelayed({
            if (pendingFrame && generation == loadGeneration) {
                loading.visibility = View.VISIBLE
                if (android.animation.ValueAnimator.areAnimatorsEnabled()) {
                    loading.alpha = 0f
                    loading.animate().alpha(1f).setDuration(160).start()
                    loadingPulse = android.animation.ObjectAnimator.ofFloat(findViewById<View>(R.id.web_loading_icon), View.ALPHA, .65f, 1f).apply {
                        duration = 800
                        repeatMode = android.animation.ValueAnimator.REVERSE
                        repeatCount = android.animation.ValueAnimator.INFINITE
                        start()
                    }
                }
            }
        }, 140)
        loading.postDelayed({
            if (generation == loadGeneration) finishLoading(view)
        }, 10_000)
    }

    private fun finishLoading(view: WebView) {
        if (view !== webView || !pendingFrame) return
        pendingFrame = false
        loadingPulse?.cancel()
        loadingPulse = null
        findViewById<View>(R.id.web_loading_icon).alpha = 1f
        val generation = loadGeneration
        progressBar.visibility = View.GONE
        if (loading.visibility == View.VISIBLE) {
            loading.animate().alpha(0f).setDuration(140).withEndAction {
                if (generation == loadGeneration) loading.visibility = View.GONE
            }.start()
        }
    }

    private fun preconnectServices() {
        // Best-effort TLS warmup only. No HTTP request, cookies or credentials.
        val destinations = listOf(
            "zsh-web.uk" to 443, "probe.zsh-web.uk" to 443, "wallos.zsh-web.uk" to 443,
            "ora-mobile.zsh-web.uk" to 443, "papers.zsh-web.uk" to 443, "monitor.zsh-web.uk" to 8443,
        )
        val pool = java.util.concurrent.Executors.newFixedThreadPool(2)
        for ((host, port) in destinations) pool.execute {
            runCatching {
                java.net.Socket().use { tcp ->
                    tcp.connect(java.net.InetSocketAddress(host, port), 1500)
                    val factory = javax.net.ssl.SSLSocketFactory.getDefault() as javax.net.ssl.SSLSocketFactory
                    (factory.createSocket(tcp, host, port, true) as javax.net.ssl.SSLSocket).use { tls ->
                        tls.soTimeout = 1500
                        tls.sslParameters = tls.sslParameters.apply { endpointIdentificationAlgorithm = "HTTPS" }
                        tls.startHandshake()
                    }
                }
            }
        }
        pool.shutdown()
    }

    private fun loadUrlSafely(url: String) {
        hideNativeHome()
        val wv = ensureWebView() ?: return
        hideSetupPanel()
        updateNavigation(url)
        authPage = url
        attemptedBasic = false
        beginLoading(wv)
        wv.loadUrl(url)
    }

    private fun openService(url: String) {
        if (url == "${AppHome.DEFAULT}/quota/") {
            openQuota()
            return
        }
        if (quotaView || atHome) detachService()
        activeEntry = services.find { url.startsWith(it.url) }
        if (url == "https://wallos.zsh-web.uk/" && restoreService("wallos", false)) return
        loadUrlSafely(url)
    }

    private fun handleNavigation(targetUrl: String, isRedirect: Boolean): Boolean {
        if (targetUrl == "${AppHome.DEFAULT}/wallos/") {
            openService("https://wallos.zsh-web.uk/")
            return true
        }
        if (targetUrl == "${AppHome.DEFAULT}/quota/") {
            openQuota()
            return true
        }
        if (targetUrl == "${AppHome.DEFAULT}/" && activeBaseUrl == AppHome.DEFAULT) {
            goHome()
            return true
        }
        return when (WebNavigationPolicy.decideNavigation(activeBaseUrl, targetUrl, isRedirect)) {
            NavigationDecision.ALLOW_IN_WEBVIEW -> false
            NavigationDecision.OPEN_EXTERNAL_BROWSER -> {
                openExternalUrl(targetUrl)
                true
            }
            NavigationDecision.BLOCK -> true
        }
    }

    private fun updateNavigation(url: String?) {
        if (atHome && url != null) return
        findViewById<View>(R.id.web_btn_home_settings).visibility = if (atHome) View.VISIBLE else View.GONE
    }

    private fun badgeBackground(color: Int) = android.graphics.drawable.GradientDrawable().apply {
        setColor(getColor(color))
        cornerRadius = 15 * resources.displayMetrics.density
    }

    private fun buildHome() {
        fun dp(value: Int) = (value * resources.displayMetrics.density).toInt()
        for (entries in services.chunked(2)) {
            val row = android.widget.LinearLayout(this)
            for (entry in entries) {
                val card = android.widget.LinearLayout(this).apply {
                    orientation = android.widget.LinearLayout.VERTICAL
                    gravity = android.view.Gravity.CENTER
                    setPadding(dp(6), dp(10), dp(6), dp(10))
                    setBackgroundResource(R.drawable.bg_portal_service)
                    elevation = dp(1).toFloat()
                    isFocusable = true
                    setOnClickListener { openService(entry.url) }
                }
                card.addView(android.widget.ImageView(this).apply {
                    setImageResource(entry.logo)
                    background = badgeBackground(entry.badge)
                    setPadding(dp(10), dp(10), dp(10), dp(10))
                    importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
                }, android.widget.LinearLayout.LayoutParams(dp(48), dp(48)))
                card.addView(TextView(this).apply {
                    text = entry.name
                    textSize = 14f
                    typeface = android.graphics.Typeface.create("sans-serif-medium", android.graphics.Typeface.NORMAL)
                    setTextColor(getColor(R.color.web_label))
                    gravity = android.view.Gravity.CENTER
                }, android.widget.LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(8) })
                card.addView(TextView(this).apply {
                    text = entry.subtitle
                    textSize = 11f
                    setTextColor(getColor(R.color.service_subtitle))
                    gravity = android.view.Gravity.CENTER
                }, android.widget.LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(2) })
                row.addView(card, android.widget.LinearLayout.LayoutParams(0, dp(126), 1f).apply {
                    setMargins(dp(5), dp(5), dp(5), dp(5))
                })
            }
            nativeHome.addView(row, android.widget.LinearLayout.LayoutParams(-1, -2))
        }
    }

    private fun hideNativeHome() {
        atHome = false
        findViewById<View>(R.id.native_home_scroll).visibility = View.GONE
        updateNavigation(null)
    }

    private fun detachService() {
        val view = webView ?: return
        finishLoading(view)
        webContainer.removeView(view)
        val key = when {
            quotaView && quotaInstance == AppWidgetManager.INVALID_APPWIDGET_ID -> "quota"
            view.url?.startsWith("https://wallos.zsh-web.uk/") == true -> "wallos"
            else -> null
        }
        if (key == null) view.destroy() else {
            view.onPause()
            parked.put(key, view)?.destroy()
        }
        webView = null
        quotaView = false
    }

    private fun restoreService(key: String, quota: Boolean): Boolean {
        val view = parked.remove(key) ?: return false
        hideNativeHome()
        hideSetupPanel()
        webView = view
        quotaView = quota
        authPage = view.url
        attemptedBasic = false
        webContainer.addView(view, FrameLayout.LayoutParams(-1, -1))
        view.onResume()
        return true
    }

    private fun goHome() {
        backFrom = null
        detachService()
        hideSetupPanel()
        findViewById<View>(R.id.native_home_scroll).visibility = View.VISIBLE
        atHome = true
        updateNavigation(null)
        nativeHome.post {
            if (atHome && !isDestroyed && warmed == null && parked.isEmpty()) {
                warmed = runCatching { WebView(this) }.getOrNull()
            }
        }
    }

    private fun setupToolbarAndForm() {
        findViewById<View>(R.id.web_btn_home_settings).setOnClickListener { showServiceSettings() }
        btnCancelSetup.setOnClickListener { hideSetupPanel() }
        btnSaveAndOpen.setOnClickListener { saveBaseUrlAndLoad() }
    }

    private fun showServiceSettings() {
        ServiceSettings(this, store, updater, ::openService) { loadFromIntentOrStore(null) }.show()
    }

    private fun registerBackHandler() {
        onBackPressedDispatcher.addCallback(
            this,
            object : OnBackPressedCallback(true) {
                override fun handleOnBackPressed() {
                    val wv = webView
                    if (!atHome) {
                        if (wv != null && backFrom == null) {
                            val history = wv.copyBackForwardList()
                            val entries = List(history.size) { index ->
                                val item = history.getItemAtIndex(index)
                                com.mmwx.probe.widget.data.WebBackPolicy.Entry(item?.url, item?.originalUrl)
                            }
                            val offset = com.mmwx.probe.widget.data.WebBackPolicy.previous(entries, history.currentIndex)
                            if (offset != null && wv.canGoBackOrForward(offset)) {
                                backFrom = wv.url
                                wv.goBackOrForward(offset)
                                return
                            }
                        }
                        goHome()
                        return
                    }
                    isEnabled = false
                    onBackPressedDispatcher.onBackPressed()
                }
            },
        )
    }

    private fun loadFromIntentOrStore(intent: Intent?) {
        val widgetId = intent?.getIntExtra(
            AppWidgetManager.EXTRA_APPWIDGET_ID,
            AppWidgetManager.INVALID_APPWIDGET_ID,
        ) ?: AppWidgetManager.INVALID_APPWIDGET_ID
        if (intent?.getStringExtra(EXTRA_START_PATH) == "/settings/wallos") {
            loadFromIntentOrStore(null)
            ServiceSettings(this, store, updater, ::openService) { loadFromIntentOrStore(null) }.showWallos()
            return
        }
        val quota = intent?.getStringExtra(EXTRA_START_PATH) == "/quota/"
        if (quota) {
            openQuota(widgetId)
            return
        }
        detachService()
        val candidate = store.getEffectiveBaseUrl(widgetId)
        val probeWidget = widgetId > 0 && candidate == AppHome.DEFAULT
        val targetUrl = when {
            probeWidget -> "${AppHome.DEFAULT}/probe/"
            candidate == AppHome.DEFAULT -> "${AppHome.DEFAULT}/#app"
            else -> WidgetModelsParser.buildPwaUrl(candidate)
        }
        activeBaseUrl = candidate
        inputBaseUrl.setText(candidate)
        if (targetUrl == "${AppHome.DEFAULT}/#app") goHome() else loadUrlSafely(targetUrl)
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun openQuota(widgetId: Int = AppWidgetManager.INVALID_APPWIDGET_ID) {
        if (quotaToken(widgetId) == null) {
            configureQuota.launch(Intent(this, QuotaConfigureActivity::class.java))
            return
        }


        detachService()
        quotaInstance = widgetId
        activeEntry = services.first()
        if (widgetId == AppWidgetManager.INVALID_APPWIDGET_ID && restoreService("quota", true)) return
        hideNativeHome()
        quotaView = true
        updateNavigation(null)
        val view = WebView(this)
        view.setBackgroundColor(getColor(R.color.web_canvas))
        val assets = WebViewAssetLoader.Builder()
            .addPathHandler("/quota/", WebViewAssetLoader.PathHandler { path ->
                val mime = when (path) {
                    "index.html" -> "text/html"
                    "app.js" -> "text/javascript"
                    "styles.css" -> "text/css"
                    else -> return@PathHandler null
                }
                WebResourceResponse(mime, "UTF-8", this.assets.open("quota/$path")).also {
                    it.responseHeaders = mapOf("Content-Security-Policy" to
                        "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'")
                }
            }).build()
        view.settings.apply {
            javaScriptEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
        }
        view.webViewClient = object : WebViewClient() {
            override fun onPageCommitVisible(view: WebView, url: String) {
                finishLoading(view)
            }

            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                if (request.isForMainFrame && request.hasGesture() &&
                    request.url.toString() == "https://appassets.androidplatform.net/quota/configure") {
                    configureQuota.launch(Intent(this@MainWebActivity, QuotaConfigureActivity::class.java))
                }
                if (request.isForMainFrame && request.url.toString() == "https://appassets.androidplatform.net/") {
                    loadFromIntentOrStore(null)
                }
                return true
            }

            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse {
                val uri = request.url
                val url = uri.toString()
                val origin = "https://appassets.androidplatform.net"
                if (request.method != "GET" || !url.startsWith("$origin/")) return quotaResponse(404)
                if (url in setOf("$origin/quota/index.html", "$origin/quota/app.js", "$origin/quota/styles.css")) {
                    return assets.shouldInterceptRequest(uri) ?: quotaResponse(404)
                }
                val endpoint = "$origin/quota/quota-widget.json"
                if (url == "$origin/quota/order/reset") {
                    com.mmwx.probe.widget.data.QuotaOrderStore(this@MainWebActivity).reset()
                    view.post {
                        com.mmwx.probe.widget.widget.QuotaWidgetProvider.rerenderAll(this@MainWebActivity)
                    }
                    return quotaResponse(200, """{"order":[]}""")
                }
                if (url.startsWith("$origin/quota/order/set?")) {
                    val saved = com.mmwx.probe.widget.data.QuotaOrderStore(this@MainWebActivity)
                        .write(com.mmwx.probe.widget.data.QuotaOrderStore.parseOrderJson(uri.getQueryParameter("ids")))
                    view.post {
                        com.mmwx.probe.widget.widget.QuotaWidgetProvider.rerenderAll(this@MainWebActivity)
                    }
                    val resp = org.json.JSONObject().put("order", org.json.JSONArray(saved)).toString()
                    return quotaResponse(200, resp)
                }
                if (url != endpoint && url != "$endpoint?refresh=1") return quotaResponse(404)
                val token = quotaToken(widgetId) ?: return quotaResponse(401)
                return when (val result = runBlocking { com.mmwx.probe.widget.data.QuotaApiClient().fetch(token, uri.query != null) }) {
                    is com.mmwx.probe.widget.data.QuotaFetchResult.Success -> {
                        view.post {
                            val manager = AppWidgetManager.getInstance(this@MainWebActivity)
                            manager.getAppWidgetIds(ComponentName(this@MainWebActivity, com.mmwx.probe.widget.widget.QuotaWidgetProvider::class.java))
                                .filter { com.mmwx.probe.widget.data.QuotaConfigStore(this@MainWebActivity, it).token == token }
                                .forEach { com.mmwx.probe.widget.widget.QuotaWidgetProvider.render(this@MainWebActivity, it, result) }
                        }
                        val order = com.mmwx.probe.widget.data.QuotaOrderStore(this@MainWebActivity).read()
                        val body = try {
                            org.json.JSONObject(result.json).put("account_order", org.json.JSONArray(order)).toString()
                        } catch (_: Exception) {
                            result.json
                        }
                        quotaResponse(200, body)
                    }
                    is com.mmwx.probe.widget.data.QuotaFetchResult.Failure -> quotaResponse(if (result.expired) 401 else 503)
                }
            }
        }
        hideSetupPanel()
        webView = view
        webContainer.addView(view, FrameLayout.LayoutParams(-1, -1))
        beginLoading(view)
        view.loadUrl("https://appassets.androidplatform.net/quota/index.html")
    }

    private fun quotaToken(widgetId: Int): String? =
        widgetId.takeIf { com.mmwx.probe.widget.widget.QuotaWidgetProvider.owns(this, it) }
            ?.let { com.mmwx.probe.widget.data.QuotaConfigStore(this, it).token }
            ?: com.mmwx.probe.widget.data.QuotaConfigStore(this, AppWidgetManager.INVALID_APPWIDGET_ID).token

    private fun quotaResponse(status: Int, body: String = "{}"): WebResourceResponse = WebResourceResponse(
        "application/json", "UTF-8", status, when (status) {
            200 -> "OK"
            401 -> "Unauthorized"
            503 -> "Unavailable"
            else -> "Not Found"
        }, mapOf("Cache-Control" to "no-store"), body.byteInputStream(),
    )

    private fun saveBaseUrlAndLoad() {
        val normalized = WidgetModelsParser.normalizeBaseUrl(inputBaseUrl.text?.toString().orEmpty())
        if (!WebNavigationPolicy.isAllowedAppUrl(normalized)) {
            showSetupPanel("请输入有效的 HTTPS 服务地址（如 https://probe.example.com）")
            return
        }
        store.saveAppBaseUrl(normalized)
        activeBaseUrl = normalized
        loadUrlSafely(WidgetModelsParser.buildPwaUrl(normalized))
    }

    private fun showSetupPanel(errorMessage: String?) {
        webView?.let(::finishLoading)
        if (inputBaseUrl.text.isNullOrBlank() && activeBaseUrl.isNotBlank()) {
            inputBaseUrl.setText(activeBaseUrl)
        }
        btnCancelSetup.visibility = if (activeBaseUrl.isNotBlank()) View.VISIBLE else View.GONE
        if (!errorMessage.isNullOrBlank()) {
            errorText.text = errorMessage
            errorText.visibility = View.VISIBLE
        } else {
            errorText.visibility = View.GONE
        }
        setupPanel.visibility = View.VISIBLE
    }

    private fun hideSetupPanel() {
        errorText.visibility = View.GONE
        setupPanel.visibility = View.GONE
    }

    private fun openExternalUrl(url: String) {
        val parsed = runCatching { Uri.parse(url) }.getOrNull() ?: return
        if (parsed.scheme != "https" && parsed.scheme != "http") return
        val externalIntent = Intent(Intent.ACTION_VIEW, parsed).apply {
            addCategory(Intent.CATEGORY_BROWSABLE)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        try {
            startActivity(externalIntent)
        } catch (_: ActivityNotFoundException) {
            Toast.makeText(this, "未找到可用的外部浏览器", Toast.LENGTH_SHORT).show()
        }
    }
}
