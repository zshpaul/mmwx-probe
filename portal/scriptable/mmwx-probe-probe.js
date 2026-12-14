const SERVICE = "probe";
const KEY = "mmwx.scriptable.probe.v1";
const TITLE = "Probe 节点";
const HOME = "https://zsh-web.uk/probe/";

async function render(widget, load) {
  const data = await load(`${HOME}api/widget/v1/summary`);
  if (data.version !== 1 || !Array.isArray(data.nodes)) throw Error("format");
  if (!data.enabled || !data.nodes.length) {
    text(widget, data.enabled ? "暂无节点" : "Probe 小组件已停用", 12, "secondary");
    return;
  }
  if (!Number.isFinite(data.updated_ms) || Date.now() - data.updated_ms > 30 * 60_000) {
    text(widget, "数据已过期", 12, "warn");
    return;
  }
  const small = config.widgetFamily === "small";
  const header = widget.addStack();
  header.centerAlignContent();
  const summary = data.summary || {};
  const online = summary.online_count ?? data.nodes.filter(node => node.online).length;
  text(header, `在线 ${online}/${summary.total_count ?? data.nodes.length}`, small ? 11 : 13, "primary", true);
  if (!small) {
    header.addSpacer(8);
    text(header, `↓ ${units(summary.download_bps, 1024, true)}`, 11, "good");
    header.addSpacer(6);
    text(header, `↑ ${units(summary.upload_bps, 1024, true)}`, 11, "blue");
  }
  header.addSpacer();
  const date = new Date(data.updated_ms);
  text(header, [date.getHours(), date.getMinutes()].map(n => String(n).padStart(2, "0")).join(":"), 10, "muted");
  widget.addSpacer(5);
  const divider = widget.addStack();
  divider.size = new Size(0, 1);
  divider.backgroundColor = tone("divider");
  for (const node of data.nodes.slice(0, config.widgetFamily === "large" ? 9 : small ? 3 : 4)) {
    widget.addSpacer(4);
    const row = widget.addStack();
    row.centerAlignContent();
    const dot = row.addStack();
    dot.size = new Size(6, 6);
    dot.cornerRadius = 3;
    dot.backgroundColor = new Color(node.online ? "22c55e" : "ef4444");
    row.addSpacer(3);
    text(row, node.flag_emoji || "🌐", small ? 10 : 12, "primary");
    row.addSpacer(3);
    text(row, node.name || "节点", small ? 10 : 11.5, node.online ? "primary" : "muted");
    row.addSpacer();
    const traffic = row.addStack();
    traffic.layoutVertically();
    const width = small ? 30 : 82;
    traffic.size = new Size(width, 0);
    const used = node.traffic_used_bytes;
    const total = node.traffic_total_bytes;
    const base = node.traffic_unit_base === 1000 ? 1000 : 1024;
    const pct = Number.isFinite(node.traffic_pct) ? node.traffic_pct : total > 0 && Number.isFinite(used) ? 100 * used / total : 0;
    const bytes = used == null && total == null ? Number.isFinite(node.traffic_pct) ? `${Math.round(Math.min(100, Math.max(0, pct)))}%` : "—" : `${units(used, base)}/${total > 0 ? units(total, base) : "—"}`;
    text(traffic, bytes, small ? 8 : 10, node.online ? "secondary" : "muted").rightAlignText();
    traffic.addSpacer(2);
    const track = traffic.addStack();
    track.size = new Size(width, 4);
    track.cornerRadius = 2;
    track.backgroundColor = tone("divider");
    if (pct > 0) {
      const fill = track.addStack();
      fill.size = new Size(width * Math.min(100, pct) / 100, 4);
      fill.cornerRadius = 2;
      fill.backgroundColor = tone("purple");
    }
    const latency = node.latency_ms;
    const loss = node.loss_pct;
    metricCell(row, Number.isFinite(latency) ? String(Math.round(latency)) : "—", latency, 120, 200, node.online, small ? 20 : 32);
    metricCell(row, Number.isFinite(loss) ? `${Math.round(loss * 10) / 10}%` : "—", loss, 0.5, 3, node.online, small ? 25 : 34);
  }
}

function metricCell(row, label, value, good, warn, online, width) {
  const cell = row.addStack();
  cell.size = new Size(width, 0);
  cell.addSpacer();
  text(cell, label, width < 30 ? 9 : 11.5, !online || !Number.isFinite(value) ? "muted" : value <= good ? "good" : value <= warn ? "warn" : "bad");
}

function units(value, base, speed = false) {
  if (!Number.isFinite(value) || value < 0) return "—";
  const names = speed ? [" B/s", " KB/s", " MB/s", " GB/s", " TB/s"] : ["B", "K", "M", "G", "T", "P"];
  let i = 0;
  while (value >= base && i < names.length - 1) {
    value /= base;
    i++;
  }
  return (speed ? value.toFixed(i >= 2 ? 1 : 0) : i <= 1 || value >= 100 ? value.toFixed(0) : String(Math.round(value * 10) / 10)) + names[i];
}

const palette = {
  surface: ["ffffff", "0f172a"], primary: ["111827", "f8fafc"],
  secondary: ["4b5563", "cbd5e1"], muted: ["6b7280", "94a3b8"],
  divider: ["e5e7eb", "334155"], purple: ["7c3aed", "a78bfa"],
  good: ["16a34a", "34d399"], warn: ["d97706", "fbbf24"],
  bad: ["dc2626", "f87171"], blue: ["3b82f6", "60a5fa"],
};

function tone(name) {
  const [light, dark] = palette[name];
  return Color.dynamic(new Color(light), new Color(dark));
}

await main();
Script.complete();

async function main() {
  let key = Keychain.contains(KEY) ? Keychain.get(KEY) : "";
  let force = false;
  let demo = false;
  const checkKey = "mmwx.scriptable.redirect-check.v1";
  if (config.runsInApp && !config.runsInWidget) {
    const menu = new Alert();
    menu.title = TITLE;
    menu.addAction("演示与自检");
    if (key) menu.addAction("预览");
    menu.addAction(key ? "修改凭据" : "设置凭据");
    if (key) menu.addDestructiveAction("清除凭据");
    if (key && SERVICE === "quota") menu.addAction("立即刷新");
    menu.addCancelAction("取消");
    const choice = await menu.presentAlert();
    if (choice < 0) return;
    demo = choice === 0;
    if (demo || (!key && choice === 1) || (key && choice === 2)) {
      const passed = await checkRedirect();
      if (passed) Keychain.set(checkKey, "passed");
      else if (Keychain.contains(checkKey)) Keychain.remove(checkKey);
      if (!demo && !passed) {
        const warning = new Alert();
        warning.title = "HTTPS 跳转自检失败";
        warning.addAction("OK");
        await warning.presentAlert();
        return;
      }
    }
    if (key && choice === 3) {
      Keychain.remove(KEY);
      return;
    }
    if (!demo && (!key || choice === 2)) {
      const form = new Alert();
      form.title = `${TITLE}凭据`;
      form.addSecureTextField(SERVICE === "wallos" ? "Wallos API key" : "Bearer token", "");
      form.addAction("保存");
      form.addCancelAction("取消");
      if (await form.presentAlert() !== 0) return;
      const candidate = form.textFieldValue(0).trim();
      if (!/^[!-~]+$/.test(candidate)) {
        const warning = new Alert();
        warning.title = "请输入有效凭据";
        warning.addAction("确定");
        await warning.presentAlert();
        return;
      }
      Keychain.set(KEY, candidate);
      key = candidate;
    }
    force = choice === 4;
  }
  const widget = new ListWidget();
  widget.url = HOME;
  widget.refreshAfterDate = new Date(Date.now() + 15 * 60_000);
  const compact = config.widgetFamily === "small";
  if (SERVICE === "quota") {
    widget.setPadding(6, 4, 6, 4);
    widget.backgroundColor = new Color("000000", 0);
    widget.addSpacer();
  } else {
    widget.setPadding(10, compact ? 8 : 12, 10, compact ? 8 : 12);
    widget.backgroundColor = tone("surface");
  }
  if (SERVICE === "wallos") {
    text(widget, TITLE, 15, "primary", true);
    widget.addSpacer(4);
  }
  try {
    if (demo) {
      await render(widget, demoData, false);
      text(widget, Keychain.contains(checkKey) ? "模拟数据 / 自检通过" : "模拟数据 / 自检失败", 9, "fbbf24");
    } else if (key && Keychain.contains(checkKey)) {
      await render(widget, (url, fields) => json(url, key, fields), force);
    } else if (key) {
      text(widget, "请先在 App 运行演示与自检", 11, "fbbf24");
    }
    else text(widget, "请在 Scriptable 内运行脚本设置凭据", 11, "fbbf24");
  } catch (error) {
    text(widget, error.message === "auth" ? "凭据无效或已过期" : "读取失败，请稍后重试", 11, "fbbf24");
  }
  widget.addSpacer();
  if (config.runsInApp && !config.runsInWidget) await widget.presentMedium();
  else Script.setWidget(widget);
}

function demoData(url) {
  return {version: 1, enabled: true, updated_ms: Date.now(), nodes: [{name: "HK Demo", flag_emoji: "🇭🇰", online: true, traffic_pct: 43, latency_ms: 18, loss_pct: 0}]};
}

async function checkRedirect() {
  const request = new Request("https://zsh-web.uk/quota");
  request.timeoutInterval = 8;
  request.headers = { "Cache-Control": "no-store" };
  let intercepted = false;
  request.onRedirect = () => {
    intercepted = true;
    return null;
  };
  try {
    await request.loadString();
    return intercepted && request.response.statusCode === 301;
  } catch {
    return false;
  }
}

async function json(url, key, fields) {
  const request = new Request(url);
  request.timeoutInterval = 10;
  request.onRedirect = () => null;
  request.headers = { Accept: "application/json", "Cache-Control": "no-store" };
  if (fields !== undefined) {
    request.method = "POST";
    request.headers = { ...request.headers, "Content-Type": "application/x-www-form-urlencoded" };
    request.body = `api_key=${encodeURIComponent(key)}${fields}`;
  } else {
    request.headers = { ...request.headers, Authorization: `Bearer ${key}` };
  }
  const body = await request.loadString();
  const status = request.response.statusCode;
  if (status === 401 || status === 403) throw Error("auth");
  if (status !== 200) throw Error("response");
  return JSON.parse(body);
}

function text(parent, value, size, color = "secondary", bold = false) {
  const label = parent.addText(value);
  label.font = bold ? Font.boldSystemFont(size) : Font.systemFont(size);
  label.textColor = palette[color] ? tone(color) : new Color(color);
  label.lineLimit = 1;
  label.minimumScaleFactor = 0.75;
  return label;
}
