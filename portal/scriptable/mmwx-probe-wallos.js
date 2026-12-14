const SERVICE = "wallos";
const KEY = "mmwx.scriptable.wallos.v1";
const TITLE = "Wallos 近期续费";
const HOME = "https://wallos.zsh-web.uk/";

async function render(widget, load, force) {
  const [subscriptions, currencies] = await Promise.all([
    load(`${HOME}api/subscriptions/get_subscriptions.php`, "&state=0&sort=next_payment"),
    load(`${HOME}api/currencies/get_currencies.php`, ""),
  ]);
  for (const payload of [subscriptions, currencies]) {
    if (payload.success === false && payload.title === "Invalid API key") throw Error("auth");
    if (payload.success === false) throw Error("response");
  }
  if (subscriptions.success !== true || !Array.isArray(subscriptions.subscriptions) || !Array.isArray(currencies.currencies)) throw Error("format");
  const currencyById = new Map(currencies.currencies.map(currency => [String(currency.id), currency]));
  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  const upcoming = subscriptions.subscriptions.filter(item => {
    const date = item.next_payment;
    const canceled = item.cancellation_date || item.cancelation_date;
    return String(item.inactive) === "0" && validDate(date) && date >= today && (!validDate(canceled) || canceled > date);
  }).sort((a, b) => a.next_payment.localeCompare(b.next_payment));
  if (!upcoming.length) text(widget, "暂无近期续费", 11);
  const limit = config.widgetFamily === "large" ? 6 : 2;
  for (const item of upcoming.slice(0, limit)) {
    const currency = currencyById.get(String(item.currency_id));
    const row = widget.addStack();
    row.layoutVertically();
    row.setPadding(4, 0, 4, 0);
    text(row, String(item.name || "订阅"), 13, "primary");
    const details = row.addStack();
    text(details, item.next_payment, 12, "secondary");
    details.addSpacer();
    text(details, `${item.price ?? "?"} ${currency?.code || currency?.symbol || "?"}`, 12, "primary");
  }
}

function validDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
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
  return url.includes("get_currencies") ? {success: true, currencies: [{id: 1, code: "JPY"}, {id: 2, code: "USD"}]} : {success: true, subscriptions: [{name: "Demo Storage", next_payment: "2099-01-03", price: 1200, currency_id: 1, inactive: 0, auto_renew: 0}, {name: "Demo Hosting", next_payment: "2099-01-04", price: 8.5, currency_id: 2, inactive: 0}]};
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
