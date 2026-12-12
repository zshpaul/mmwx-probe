# MMWX Probe Android Home-Screen Widget

`android-widget/` 是独立隔离的 Android Kotlin 主屏列表型小组件工程，对应本仓库（`mmwx-probe` Cloudflare Worker + React PWA，含可选 `cfsm-agent` 节点）。

> 注：本仓库代码内不含 `cfmonitor` 标识符；前端页面与 Worker 对应的是 `mmwx-probe`（MiaoMiaoWuX / `ZSH` 探针）。本小组件为原生客户端提供与主站一致的节点实时状态概览。

## 为什么新增 `/api/widget/v1/summary`

核查 `worker/index.ts` 与现有接口后，不能直接从原生 Android 客户端请求 `/api/probe` 或 `/api/cfsm/nodes`：

1. **同源浏览器校验**：`/api/probe` 与 `/api/cfsm/nodes` 均通过 `fromOwnPage()` 强制要求 `Origin`、`Sec-Fetch-Site: same-origin` 或 `Referer` 匹配 Worker 自身域名，原生 HTTP 客户端请求会收到 `404`；伪造请求头绕开同源校验是不安全且不允许的。
2. **现有公开授权接口范围不同**：`/api/client-latency/v1/samples`、`/api/client-quota/v1/snapshot` 与 `/api/client-rate/v1/snapshot` 仅服务于本地代理测速组，不包含服务器节点列表。
3. **缺省聚合字段与载荷体积**：`/api/probe` 无顶层 `updated_at` / `updated_ms` 时间戳、无预聚合的节点 `latency_ms` / `loss_pct` / `mem_pct`，且包含大量延迟历史 `buckets`、`forward` 链与 `daily_traffic`，不适合小组件后台省电拉取。

因此新增只读轻量接口 `GET /api/widget/v1/summary`，使用独立 Worker Secret `WIDGET_TOKEN` 的 `Authorization: Bearer <token>` 鉴权，并合并上游 `/api/public/probe-servers` 与本地 D1 `CFSM_NODES`。

## 字段映射

| 小组件区域 | UI 展示 | 接口字段 (`GET /api/widget/v1/summary`) | 源探针口径 (`ProbeServer` / `CFSM`) |
| --- | --- | --- | --- |
| 顶部在线数 | `在线 5/6` | `summary.online_count` / `summary.total_count` | `online === true` 计数 / 总节点数 |
| 顶部下行速度 | `↓ 16.0 MB/s` | `summary.download_bps` | 在线节点有效 `download_speed` 合计（B/s） |
| 顶部上行速度 | `↑ 8.1 MB/s` | `summary.upload_bps` | 在线节点有效 `upload_speed` 合计（B/s） |
| 顶部更新时间 | `15:02` | `updated_ms` / `updated_at` | Worker 上次响应生成时刻（绝对本地时钟，避免静态相对时间过期失真） |
| 行状态点 | 绿点 / 红点 | `nodes[].online` | `server.online` |
| 行旗帜/图标 | `🇭🇰` 或 `🌐` | `nodes[].flag_emoji` / `country_code` | `region_country` → `region` → 名称前缀国旗解析 |
| 行名称 | `香港 · 01` | `nodes[].name` | `server.name`（已去除重复前缀国旗） |
| CPU 占用条 | 进度条 + `12%` | `nodes[].cpu_pct` | `server.cpu_pct`（钳位 `0..100`） |
| 内存占用条 | 进度条 + `24%` | `nodes[].mem_pct` | `mem_used / mem_total * 100` |
| 延迟 | `49` / `—` | `nodes[].latency_ms` | 在线时各有效测点（排除 100% 丢包）`current_ms` 均值 |
| 丢包率 | `0.8%` / `—` | `nodes[].loss_pct` | 在线时各有效测点 `loss_pct` 均值 |

## Worker 端配置

在 Cloudflare Worker Secrets 中设置独立只读密钥（不要复用 `PROBE_TOKEN`）：

```sh
wrangler secret put WIDGET_TOKEN
```

本地使用 `wrangler dev` 调试时，可在 `.dev.vars` 中设置 `WIDGET_TOKEN`（参考 `.dev.vars.example`）。

## 小组件行为与刷新限制

- **渲染实现**：`AppWidgetProvider` (`CfmonitorWidgetProvider`) + `RemoteViews` + `RemoteViewsService` (`ListView`)，支持桌面可滚动节点列表与横竖向缩放。
- **配置界面**：`WidgetConfigureActivity` 支持填写服务 Base URL（仅允许 `https://`，本地调试允许 `localhost`/`10.0.2.2`/`127.0.0.1`）、`WIDGET_TOKEN`、刷新周期（15 / 30 / 60 分钟）、测试连接及保存。
- **后台刷新频率**：受 Android `WorkManager` 系统约束，后台定时刷新最短周期为 **15 分钟**（无法实现也不承诺 2 秒后台轮询）；顶部时间显示上次获取数据的绝对时刻（`HH:mm`），避免 `RemoteViews` 静态显示“刚刚”失真，可随时点击小组件右上角刷新按钮触发 `OneTimeWorkRequest` 立即更新。
- **点击打开 PWA**：
  - 点击顶部栏或任意节点行均通过内部显式 `OpenPwaActivity` 打开 `${baseUrl}/`（PWA 首页），兼容 Android 14+ `FLAG_MUTABLE` 安全限制。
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

## 当前验证状态与限制

- **已验证**：
  - Worker `/api/widget/v1/summary` 鉴权、合并上游与 CFSM 节点、字段映射与安全不泄密（`scripts/widget.test.mjs`）；
  - Android Manifest、XML 资源引用完整性、`RemoteViews` 标签白名单及本地固定样例 `fixtures/sample-summary.json` 契约检查（`scripts/android-widget-check.test.mjs`）；
  - Android Gradle 构建与 Kotlin 单测：`gradle testDebugUnitTest assembleDebug` 编译通过并产出 `app-debug.apk`（`WidgetModelsAndFormatterTest` 3/3 通过）；
  - 全仓库 TypeScript `tsc --noEmit` 与现有测试套件。
- **未验证（受限于当前环境无物理设备且 BIOS/固件未开启硬件虚拟化 `VirtualizationFirmwareEnabled=False`，无法启动 Android 模拟器）**：
  - Android 真机或模拟器桌面添加小组件、缩放布局、至少 5 行节点滚动展示、定时唤醒与点击跳转 PWA 实测及截图。
