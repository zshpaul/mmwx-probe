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
import android.webkit.CookieManager
import android.webkit.SslErrorHandler
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.ImageButton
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
import com.mmwx.probe.widget.data.NavigationDecision
import com.mmwx.probe.widget.data.WebNavigationPolicy
import com.mmwx.probe.widget.data.WidgetConfigStore
import com.mmwx.probe.widget.data.WidgetModelsParser
import com.mmwx.probe.widget.widget.CfmonitorWidgetProvider

class MainWebActivity : AppCompatActivity() {

    private lateinit var store: WidgetConfigStore
    private lateinit var webView: WebView
    private lateinit var progressBar: ProgressBar
    private lateinit var toolbarTitle: TextView
    private lateinit var setupPanel: View
    private lateinit var inputBaseUrl: TextInputEditText
    private lateinit var errorText: TextView
    private lateinit var btnCancelSetup: MaterialButton
    private lateinit var btnSaveAndOpen: MaterialButton
    private lateinit var btnPinWidget: MaterialButton

    private var activeBaseUrl: String = ""

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main_web)

        store = WidgetConfigStore(this)
        webView = findViewById(R.id.web_view)
        progressBar = findViewById(R.id.web_progress)
        toolbarTitle = findViewById(R.id.web_toolbar_title)
        setupPanel = findViewById(R.id.setup_panel)
        inputBaseUrl = findViewById(R.id.input_app_base_url)
        errorText = findViewById(R.id.web_error_text)
        btnCancelSetup = findViewById(R.id.btn_cancel_setup)
        btnSaveAndOpen = findViewById(R.id.btn_save_and_open)
        btnPinWidget = findViewById(R.id.btn_pin_widget)

        configureWebView()
        setupToolbarAndForm()
        registerBackHandler()

        loadFromIntentOrStore(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        loadFromIntentOrStore(intent)
    }

    override fun onDestroy() {
        webView.stopLoading()
        webView.destroy()
        super.onDestroy()
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun configureWebView() {
        val cookies = CookieManager.getInstance()
        cookies.setAcceptCookie(true)
        cookies.setAcceptThirdPartyCookies(webView, false)

        with(webView.settings) {
            javaScriptEnabled = true
            domStorageEnabled = true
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

        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_AUTHENTICATION)) {
            WebSettingsCompat.setWebAuthenticationSupport(
                webView.settings,
                WebSettingsCompat.WEB_AUTHENTICATION_SUPPORT_FOR_BROWSER,
            )
        }

        webView.webChromeClient = object : WebChromeClient() {
            override fun onProgressChanged(view: WebView?, newProgress: Int) {
                if (newProgress in 1..99) {
                    progressBar.visibility = View.VISIBLE
                    progressBar.progress = newProgress
                } else {
                    progressBar.visibility = View.GONE
                }
            }

            override fun onReceivedTitle(view: WebView?, title: String?) {
                if (!title.isNullOrBlank()) {
                    toolbarTitle.text = title
                }
            }

            override fun onCreateWindow(
                view: WebView?,
                isDialog: Boolean,
                isUserGesture: Boolean,
                resultMsg: Message?,
            ): Boolean {
                val transport = resultMsg?.obj as? WebView.WebViewTransport ?: return false
                val temp = WebView(this@MainWebActivity)
                temp.webViewClient = object : WebViewClient() {
                    override fun shouldOverrideUrlLoading(
                        v: WebView?,
                        request: WebResourceRequest?,
                    ): Boolean {
                        val url = request?.url?.toString().orEmpty()
                        handleNavigation(url, request?.isRedirect == true)
                        temp.destroy()
                        return true
                    }
                }
                transport.webView = temp
                resultMsg.sendToTarget()
                return true
            }
        }

        webView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(
                view: WebView?,
                request: WebResourceRequest?,
            ): Boolean {
                val targetUrl = request?.url?.toString().orEmpty()
                return handleNavigation(targetUrl, request?.isRedirect == true)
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
    }

    private fun handleNavigation(targetUrl: String, isRedirect: Boolean): Boolean {
        return when (WebNavigationPolicy.decideNavigation(activeBaseUrl, targetUrl, isRedirect)) {
            NavigationDecision.ALLOW_IN_WEBVIEW -> false
            NavigationDecision.OPEN_EXTERNAL_BROWSER -> {
                openExternalUrl(targetUrl)
                true
            }
            NavigationDecision.BLOCK -> true
        }
    }

    private fun setupToolbarAndForm() {
        findViewById<ImageButton>(R.id.web_btn_reload).setOnClickListener {
            if (activeBaseUrl.isNotBlank()) {
                hideSetupPanel()
                webView.reload()
            } else {
                showSetupPanel(null)
            }
        }

        findViewById<ImageButton>(R.id.web_btn_external).setOnClickListener {
            val current = webView.url?.takeIf { WebNavigationPolicy.isAllowedAppUrl(it) }
                ?: WidgetModelsParser.buildPwaUrl(activeBaseUrl)
            if (current.isNotBlank()) {
                openExternalUrl(current)
            } else {
                showSetupPanel("请先设置服务地址")
            }
        }

        findViewById<ImageButton>(R.id.web_btn_settings).setOnClickListener {
            if (setupPanel.visibility == View.VISIBLE && activeBaseUrl.isNotBlank()) {
                hideSetupPanel()
            } else {
                showSetupPanel(null)
            }
        }

        btnCancelSetup.setOnClickListener { hideSetupPanel() }
        btnSaveAndOpen.setOnClickListener { saveBaseUrlAndLoad() }

        val manager = AppWidgetManager.getInstance(this)
        if (manager.isRequestPinAppWidgetSupported) {
            btnPinWidget.visibility = View.VISIBLE
            btnPinWidget.setOnClickListener {
                manager.requestPinAppWidget(
                    ComponentName(this, CfmonitorWidgetProvider::class.java),
                    null,
                    null,
                )
            }
        }
    }

    private fun registerBackHandler() {
        onBackPressedDispatcher.addCallback(
            this,
            object : OnBackPressedCallback(true) {
                override fun handleOnBackPressed() {
                    if (setupPanel.visibility == View.VISIBLE && activeBaseUrl.isNotBlank()) {
                        hideSetupPanel()
                        return
                    }
                    if (webView.canGoBack()) {
                        webView.goBack()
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
        val candidate = store.getEffectiveBaseUrl(widgetId)
        if (candidate.isBlank() || !WebNavigationPolicy.isAllowedAppUrl(candidate)) {
            inputBaseUrl.setText(candidate)
            showSetupPanel(if (candidate.isNotBlank()) "仅支持 HTTPS 服务地址（本地调试允许 localhost/127.0.0.1/10.0.2.2）" else null)
            return
        }

        val targetUrl = WidgetModelsParser.buildPwaUrl(candidate)
        if (activeBaseUrl != candidate || webView.url.isNullOrBlank()) {
            activeBaseUrl = candidate
            inputBaseUrl.setText(candidate)
            hideSetupPanel()
            webView.loadUrl(targetUrl)
        } else {
            hideSetupPanel()
        }
    }

    private fun saveBaseUrlAndLoad() {
        val normalized = WidgetModelsParser.normalizeBaseUrl(inputBaseUrl.text?.toString().orEmpty())
        if (!WebNavigationPolicy.isAllowedAppUrl(normalized)) {
            showSetupPanel("请输入有效的 HTTPS 服务地址（如 https://probe.example.com）")
            return
        }
        store.saveAppBaseUrl(normalized)
        activeBaseUrl = normalized
        hideSetupPanel()
        webView.loadUrl(WidgetModelsParser.buildPwaUrl(normalized))
    }

    private fun showSetupPanel(errorMessage: String?) {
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
