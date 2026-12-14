# 本机 AGY 额度定时同步说明（Windows）

本方案通过轻量 PowerShell 脚本定时调用本机 `agy.exe --print-timeout 15s --output-format json -p "/usage"`，仅提取**脱敏摘要**（`source_id`、`source_label`、`Gemini Models` 的 `5h` / `weekly` 剩余百分比及 UTC 重置时间）并上报到 `https://zsh-web.uk/quota/agy`。

- **绝不上传明文凭据**：脚本不会读取或发送邮箱、Token、Cookie 或原始提示文本，Worker 侧也会拒绝含敏感字段的请求。
- **复用现有鉴权**：默认复用 `/quota/` 与 Android 组件相同的 `Bearer` 额度令牌（由 Worker 向 `MMWX_ORIGIN` 验证；若部署时配置了可选 `QUOTA_TOKEN` secret 则优先使用该 secret）。
- **电脑离线容错**：超过 15 分钟未同步时，网页端与 `/quota/quota-widget.json` 仍保留最后一次同步的数值，并标注“最后同步时间”和“电脑离线 · 保留最后一次同步数据”。

## 1. D1 迁移

部署新版 Worker 前，先对 `CLIENT_LATENCY_DB` 应用新增迁移：

```powershell
npx wrangler d1 migrations apply mmwx-probe-client-telemetry --remote
```

## 2. 本机配置文件（勿提交到 Git）

在本机运行目录 `%LOCALAPPDATA%\mmwx-agy-sync\.env.agy-sync`（默认路径 `C:\Users\<用户名>\AppData\Local\mmwx-agy-sync\.env.agy-sync`）填入你的额度 Bearer 令牌：

```dotenv
AGY_SYNC_URL=https://zsh-web.uk/quota/agy
AGY_QUOTA_TOKEN=替换为你的额度Bearer令牌
AGY_SOURCE_ID=local-agy
AGY_SOURCE_LABEL=local/agy
```

## 3. 脱敏试跑与手动验证

在真正上传前，可先在本地检查提取出的脱敏 JSON：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$env:LOCALAPPDATA\mmwx-agy-sync\sync-agy-quota.ps1" -DryRun
```

填入 `AGY_QUOTA_TOKEN` 后，执行一次正式上传并立即验证：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$env:LOCALAPPDATA\mmwx-agy-sync\sync-agy-quota.ps1"
```

## 4. Windows 静默定时任务（每 10 分钟，无黑框）

计划任务 `MMWX-AGY-QuotaSync` 通过 `wscript.exe` 调用 `sync-agy-quota-silent.vbs`，隐藏启动 PowerShell，避免每 10 分钟弹出控制台窗口：

```powershell
$syncDir = Join-Path $env:LOCALAPPDATA "mmwx-agy-sync"
$action = New-ScheduledTaskAction -Execute "wscript.exe" -Argument "`"$(Join-Path $syncDir 'sync-agy-quota-silent.vbs')`""
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(10) -RepetitionInterval (New-TimeSpan -Minutes 10)
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Minutes 2) -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName "MMWX-AGY-QuotaSync" -Action $action -Trigger $trigger -Settings $settings -Description "Silently sync sanitized local AGY quota summary to zsh-web.uk every 10 minutes" -Force
```

填入 Token 后，可立即触发一次任务验证：

```powershell
Start-ScheduledTask -TaskName "MMWX-AGY-QuotaSync"
```
