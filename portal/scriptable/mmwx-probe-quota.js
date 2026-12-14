const SERVICE = "quota";
const KEY = "mmwx.scriptable.quota.v1";
const TITLE = "额度";
const HOME = "https://zsh-web.uk/quota/";

async function render(widget, load, force) {
  const data = await load(`${HOME}quota-widget.json${force ? "?refresh=1" : ""}`);
  if (!Array.isArray(data.accounts)) throw Error("format");
  if (!data.accounts.length) {
    text(widget, "暂无额度数据", 11);
    return;
  }
  const accounts = data.accounts.slice(0, 6);
  const columns = config.widgetFamily === "small" ? 3 : 6;
  const size = config.widgetFamily === "small" ? 38 : 42;
  for (let i = 0; i < accounts.length; i += columns) {
    const row = widget.addStack();
    row.centerAlignContent();
    row.addSpacer();
    for (const [index, account] of accounts.slice(i, i + columns).entries()) {
      if (index) row.addSpacer(4);
      row.addImage(rings(account, percent(account.remaining_5h), percent(account.remaining_7d))).imageSize = new Size(size, size);
    }
    row.addSpacer();
  }
  const synced = accounts.map(a => a.synced_at).filter(v => typeof v === "string" && Number.isFinite(Date.parse(v))).sort().pop();
  const offline = accounts.some(a => a.stale === true);
  const status = synced ? new Date(synced).toLocaleTimeString([], {hour:"2-digit", minute:"2-digit"}) : data.updated_label;
  if (status || offline) text(widget, `${offline ? "离线缓存 " : "同步 "}${status || ""}`, 9);

}

function percent(value) {
  if (typeof value !== "number" && (typeof value !== "string" || !value.trim())) return null;
  const number = Number(value);
  return Number.isFinite(number) ? Math.round(Math.max(0, Math.min(100, number))) : null;
}

function label(value) {
  return value === null ? "—" : String(value);
}

function rings(account, inner, outer) {
  const drawing = new DrawContext();
  drawing.size = new Size(48, 48);
  drawing.opaque = false;
  drawing.respectScreenScale = true;
  drawing.setFillColor(new Color("11151b"));
  drawing.fillEllipse(new Rect(4, 4, 40, 40));
  ring(drawing, 20, outer, account.pace_7d, 3);
  ring(drawing, 15, inner, account.pace_5h, 2.5);
  drawing.setTextAlignedCenter();
  drawing.setTextColor(new Color("f1f3f5"));
  drawing.setFont(Font.boldSystemFont(7));
  const provider = ({ claude: "Claude", agy: "AGY", flyapi: "FlyAPI", codex: "Codex" })[account.kind] || "·";
  drawing.drawTextInRect(provider, new Rect(0, 16, 48, 9));
  drawing.setFont(Font.systemFont(6));
  drawing.drawTextInRect(`${label(inner)}/${label(outer)}`, new Rect(0, 25, 48, 9));
  if (account.error) {
    drawing.setFillColor(new Color("ff4500"));
    drawing.fillEllipse(new Rect(37, 5, 7, 7));
  }
  return drawing.getImage();
}

function ring(drawing, radius, value, pace, width) {
  drawing.setStrokeColor(new Color("252a33"));
  drawing.setLineWidth(width);
  drawing.strokeEllipse(new Rect(24 - radius, 24 - radius, radius * 2, radius * 2));
  if (value === null || value === 0) return;
  const segments = Math.ceil(value / 2);
  const points = Array.from({ length: segments + 1 }, (_, i) => {
    const angle = -Math.PI / 2 + 2 * Math.PI * value * i / (100 * segments);
    return new Point(24 + radius * Math.cos(angle), 24 + radius * Math.sin(angle));
  });
  const path = new Path();
  path.move(points[0]);
  for (const point of points.slice(1)) path.addLine(point);
  const weight = Math.max(0, Math.min(1, (-pace - 3) / 22));
  const mix = (from, to) => Math.round(from + (to - from) * weight).toString(16).padStart(2, "0");
  const color = pace > 0 ? "28e07b" : pace < 0 ? mix(245, 255) + mix(228, 99) + mix(0, 105) : "9aa1ad";
  drawing.setStrokeColor(new Color(color));
  drawing.addPath(path);
  drawing.strokePath();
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
  return {updated_label: "12:00", accounts: [{title: "Codex Demo", kind: "codex", remaining_5h: 72, remaining_7d: 48, pace_5h: 8}, {title: "FlyAPI Demo", kind: "flyapi", remaining_5h: null, remaining_7d: 92}]};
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
