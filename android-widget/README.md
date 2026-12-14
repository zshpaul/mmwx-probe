# MMWX Probe Android App & Home-Screen Widget

`android-widget/` 是独立隔离的 Android Kotlin 工程，在同一 APK 内同时封装了：

1. **内置网页 App 入口（`MainWebActivity`）**：安全 WebView 封装现有 `mmwx-probe` React PWA；
2. **主屏列表型小组件（`CfmonitorWidgetProvider`）**：桌面实时概览小组件，点击可直达统一网页入口。

> 注：本仓库代码内不含 `cfmonitor` 标识符；前端页面与 Worker 对应的是 `mmwx-probe`（MiaoMiaoWuX / `ZSH` 探针）。本模块为原生客户端提供与主站一致的网页入口与桌面列表概览。

## 为什么新增 `/api/widget/v1/summary`

核查 `worker/index.ts` 与现有接口后，不能直接从原生 Android 客户端请求 `/api/probe` 或 `/api/cfsm/nodes`：

1. **同源浏览器校验**：`/api/probe` 与 `/api/cfsm/nodes` 均通过 `fromOwnPage()` 强制要求 `Origin`、`Sec-Fetch-Site: same-origin` 或 `Referer` 匹配 Worker 自身域名，原生 HTTP 客户端请求会收到 `404`；伪造请求头绕开同源校验是不安全且不允许的。
2. **现有公开授权接口范围不同**：`/api/client-latency/v1/samples`、`/api/client-quota/v1/snapshot` 与 `/api/client-rate/v1/snapshot` 仅服务于本地代理测速组，不包含服务器节点列表。
3. **缺省聚合字段与载荷体积**：`/api/probe` 无顶层 `updated_at` / `updated_ms` 时间戳、无预聚合的节点 `latency_ms` / `loss_pct` / `mem_pct`，且包含大量延迟历史 `buckets`、`forward` 链与 `daily_traffic`，不适合小组件后台省电拉取。

因此新增只读轻量接口 `GET /api/widget/v1/summary`，使用独立 Worker Secret `WIDGET_TOKEN` 的 `Authorization: Bearer <token>` 鉴权，并动态聚合网页端全部三类节点来源（不硬编码节点数）：

1. 上游探针 `/api/public/probe-servers`（请求上游时携带 `Accept: application/json` 与 `User-Agent`，避免被上游 WAF/BIC 拦截）；
2. 本地 D1 `CFSM_NODES`；
3. 本地 D1 客户端代理测速/流量/速率组（`client_latency`、`client_quota`、`client_rate`）。

## 字段映射

| 小组件区域 | UI 展示 | 接口字段 (`GET /api/widget/v1/summary`) | 源探针口径 (`ProbeServer` / `CFSM` / `Client`) |
| --- | --- | --- | --- |
| 顶部在线数 | `在线 8/8` | `summary.online_count` / `summary.total_count` | `online === true` 计数 / 总节点数 |
| 顶部下行速度 | `↓ 1.2 MB/s` | `summary.download_bps` | 在线服务器有效 `download_speed` 合计（B/s） |
| 顶部上行速度 | `↑ 642 KB/s` | `summary.upload_bps` | 在线服务器有效 `upload_speed` 合计（B/s） |
| 顶部更新时间 | `15:02` | `updated_ms` / `updated_at` | Worker 上次响应生成时刻（绝对本地时钟） |
| 行状态点 | 绿点 / 红点 | `nodes[].online` | 服务器 `online` / 客户端组新鲜速率或测速心跳 |
| 行旗帜/图标 | `🇺🇸` 或 `🌐` | `nodes[].flag_emoji` / `country_code` | `region_country` → `region` → 名称前缀国旗 / 后缀地区码 |
| 行名称 | `KUROIT-US` | `nodes[].name` | 节点名称（已去除重复前缀国旗） |
| 行流量情况 | `131G/2T` + 横向进度条 | `nodes[].traffic_used_bytes` / `traffic_total_bytes` / `traffic_pct` / `traffic_unit_base` | `billableTraffic` / `cfsm_traffic` / `client_quota`（`0..100` 钳位） |
| 行延迟 | `49` / `—` | `nodes[].latency_ms` | 在线有效测点（排除 100% 丢包）均值 / 客户端最新测速 |
| 行丢包率 | `0%` / `0.8%` | `nodes[].loss_pct` | 在线有效测点 `loss_pct` 均值 / 客户端近 10 次失败率 |

## Worker 端配置

在 Cloudflare Worker Secrets 中设置独立只读密钥（不要复用 `PROBE_TOKEN`）：

```sh
wrangler secret put WIDGET_TOKEN
```

本地使用 `wrangler dev` 调试时，可在 `.dev.vars` 中设置 `WIDGET_TOKEN`（参考 `.dev.vars.example`）。

## 网页 App 封装与安全边界（`MainWebActivity`）

- **启动与配置**：从桌面图标启动默认打开 `https://zsh-web.uk/`，网页直接读取线上版本。首次升级仅把旧默认 `https://probe.zsh-web.uk/` 迁到统一首页，保留自定义地址。齿轮可保存自定义首页或恢复默认。桌面小组件仍优先用各自的独立配置，支持旧域和主域 `/probe/`，主域根地址也会自动补探针前缀。
- **WebView 能力**：启用 `javaScriptEnabled`、`domStorageEnabled`（`localStorage`）、`databaseEnabled`、首方 Cookie（禁用第三方 Cookie），并通过 `androidx.webkit` 在系统支持时开启 `WEB_AUTHENTICATION_SUPPORT_FOR_BROWSER`，支持 `mmwx-probe` 的 Passkey 登录流程及 `#mmwx_token=` / `/login` 鉴权跳转。
- **安全约束**：
  - 禁用 `file://`、`content://` 访问与混合内容（`MIXED_CONTENT_NEVER_ALLOW`），拒绝任何非法证书（`onReceivedSslError` 仅执行 `cancel()`）；
  - 拦截并阻断 `javascript:` / `data:` / `file:` 等非 HTTP(S) 导航，外部 HTTP(S) 链接与 `target="_blank"` 交由系统浏览器打开；
  - 顶部工具栏提供“在系统浏览器中打开”按钮，方便在旧版系统 WebView 不支持 Credential Manager 时完成 Passkey 登录；
  - **严格隔离 `WIDGET_TOKEN`**：`MainWebActivity` 与 WebView 仅读取 `Base URL`，绝不读取、拼接或注入 `WIDGET_TOKEN` 到 APK 常量、URL 或网页环境。
- **返回键与小组件联动**：`OnBackPressedCallback` 优先触发 `webView.goBack()`；点击桌面小组件顶部栏或节点行均打开统一应用内入口 `MainWebActivity`（`${baseUrl}/`）。

## 小组件行为与刷新限制

- **渲染实现**：`AppWidgetProvider` (`CfmonitorWidgetProvider`) + `RemoteViews` + `RemoteViewsService` (`ListView`)，支持桌面可滚动节点列表与横竖向缩放，默认浅色卡片（支持夜间模式）。
- **配置界面**：`WidgetConfigureActivity` 支持填写服务 Base URL（仅允许 `https://`，本地调试允许 `localhost`/`10.0.2.2`/`127.0.0.1`）、`WIDGET_TOKEN`、刷新周期（15 / 30 / 60 分钟）、测试连接及保存。
- **后台刷新频率**：受 Android `WorkManager` 系统约束，后台定时刷新最短周期为 **15 分钟**（无法实现也不承诺 2 秒后台轮询）；顶部时间显示上次获取数据的绝对时刻（`HH:mm`），避免 `RemoteViews` 静态显示“刚刚”失真，可随时点击小组件右上角刷新按钮触发 `OneTimeWorkRequest` 立即更新。
- **点击跳转**：
  - 点击小组件顶部栏或任意节点行均打开应用内统一网页入口 `MainWebActivity`（加载 `${baseUrl}/`，不传递任何 `WIDGET_TOKEN`）。
  - 说明：`src/server-detail-route.ts` 仅识别 `#/server/<index>` 数字下标，而小组件后台快照与网页实时列表顺序可能存在时间差或混合排序，因此当前版本统一打开 PWA 首页，避免跳入错误节点或失效路由。

## 构建与运行（需 Android Studio / JDK 17 / Android SDK 35）

1. 使用 Android Studio（Ladybug / Meerkat 或更新版本）打开 `android-widget/` 目录，同步 Gradle。
2. 若需命令行构建，请确保本机已配置 JDK 17、Android SDK 35 与 Gradle 8.9+：

```sh
cd android-widget
gradle testDebugUnitTest
gradle assembleDebug
```

> 注：本仓库未提交二进制 `gradle/wrapper/gradle-wrapper.jar`，可在已安装 Gradle 的环境中执行 `gradle wrapper` 生成，或直接由 Android Studio 打开同步。
>
### v5 双桌面小组件

`0.5.0` 可从 v4 的齿轮 → 检查应用更新覆盖安装，或下载 `https://zsh-web.uk/android/zsh-5.apk`。长按桌面 → 小组件 → ZSH 服务，分别选择「额度」和「MMWX Probe 节点状态列表」。支持固定小组件的启动器也可以从 App 齿轮分别添加。如跳过配置，点击额度组件的齿轮设置。使用额度页的原令牌，不是 Probe 的 Widget Token；每个实例独立保存，修改时留空沿用。点击标题或账号打开 App 内额度页，网页登录与原生令牌分离。

周期为 15/30/60 分钟，由系统调度，可能受省电影响。手动刷新才发送 `refresh=1`。只用 HTTPS Bearer 请求，禁止重定向，不持久化额度响应。401/403 清除对应失效令牌并提示重新配置。普通账号显示 5h、7d，FlyAPI 显示 1d、7d。

### v4 覆盖升级与发布

v4 (`0.4.0`) 包名仍为 `com.mmwx.probe.widget`。旧包首次需手动下载 `https://zsh-web.uk/android/zsh-4.apk` 并由系统确认安装。以后使用「齿轮 → 检查应用更新」；仅在用户点选后检查固定 `https://zsh-web.uk/android/latest.json`，下载前再次确认。拒绝重定向；版本必须严格递增且归档包名、签名、长度和 SHA-256 匹配。系统可能要求为本应用允许安装，取消不影响现有版本。网页无原生安装接口。`ACTION_MY_PACKAGE_REPLACED` 刷新已有小组件。

在**保有原签名**的构建机上从仓库根运行（JDK 17、`JAVA_HOME`、`ANDROID_HOME`、SDK 35）。`legacyUpgrade` 仅供原调试证书已安装群体使用，release 本身不可调试。证书不要入库，换证书不能直接覆盖安装。

```sh
gradle -p android-widget --no-daemon -PlegacyUpgrade=true testDebugUnitTest testReleaseUnitTest assembleRelease
npm run build
npm run stage:android
node scripts/android-release.mjs
```

发布前比对线上最新清单。每次原生更新递增 `versionCode`，不得复用已发布的版本 URL。脚本验签并生成 `dist/android/`，单文件上限 25 MiB。`npm run deploy` 会校验已暂存的清单与包，网页构建不清理这个目录。在干净环境先恢复已核验的原始发布文件（含仍需保留的旧版本），不要重编同版本替换线上字节。正式发布后比对 HTTPS 下载文件摘要，清单应为 `no-store`，APK 为 `immutable`。

## 当前验证状态与限制

- **已验证**：
  - Worker `/api/widget/v1/summary` 鉴权、合并上游与 CFSM 节点、字段映射与安全不泄密（`scripts/widget.test.mjs`）；
  - Android Manifest、XML 资源引用完整性、`RemoteViews` 标签白名单及本地固定样例 `fixtures/sample-summary.json` 契约检查（`scripts/android-widget-check.test.mjs`）；
  - Android Gradle 构建与 Kotlin 单测：`gradle testDebugUnitTest assembleDebug` 编译通过并产出 `app-debug.apk`（`WidgetModelsAndFormatterTest` 4/4 通过）；
  - 全仓库 TypeScript `tsc --noEmit` 与现有测试套件。
- **未验证（受限于当前环境无物理设备且 BIOS/固件未开启硬件虚拟化 `VirtualizationFirmwareEnabled=False`，无法启动 Android 模拟器）**：
  - Android 真机或模拟器桌面添加小组件、缩放布局、至少 5 行节点滚动展示、定时唤醒与点击跳转 PWA 实测及截图。


## v12 in-app sign-in

| Service | Implemented | Device acceptance or current limitation |
| --- | --- | --- |
| Quota | In-app reader and native Bearer request using the existing quota default. | Verify access with the actual quota credential. |
| Probe | In-app navigation to the existing Passkey flow. Widget token stays separate. | Verify Passkey on the device and configured server. |
| Wallos | Original site and login form in WebView. API key is configured separately. | No native password saving or autofill for the original form. Verify login, cookies, and logout. |
| ORA | In-app navigation to ORA and the configured Access origin. | Verify identity-provider compatibility and WebSocket connection/reconnect. |
| Papers | Native Keystore-backed Basic credential settings and a scoped WebView challenge handler. | Verify login, session and opening/downloading a real PDF. |
| Research workspace | Native Keystore-backed Basic credential settings and a scoped WebView challenge handler on port 8443. | Verify login and session on the device. |

The APK preserves the package, signing certificate, existing preferences and WebView profile. Server expiry and revocation still apply. The two-phase credential instrumentation test must be run on a disposable device before and after a same-signature APK replacement; it does not log credential values. The Android test APK has been built, but the device test has not yet run.
