(function () {
  "use strict";

  const authPanel = document.getElementById("auth-panel");
  const authForm = document.getElementById("auth-form");
  const tokenInput = document.getElementById("token-input");
  const authError = document.getElementById("auth-error");
  const quotaList = document.getElementById("quota-list");
  const updatedAt = document.getElementById("updated-at");
  const sortBtn = document.getElementById("sort-btn");
  const orderPanel = document.getElementById("order-panel");
  const refreshBtn = document.getElementById("refresh-btn");
  const logoutBtn = document.getElementById("logout-btn");

  const embedded = location.origin === "https://appassets.androidplatform.net";
  const storageKey = "zsh.quota.validated-token";
  const orderStorageKey = "zsh.quota.account-order";

  const DUBIAS_MODELS = [
    ["gpt-6.2-sol", "Sol"],
    ["gpt-6.3-astra", "Astra"],
  ];
  const DUBIAS_ALLOWED_PREDICTIONS = {
    "gpt-6.2-sol": new Set(["gpt-6.2-sol", "gpt-6.3-astra"]),
    "gpt-6.3-astra": new Set(["gpt-6.3-astra"]),
  };
  const PLAN_BADGES = {
    plus: ["PLUS", "plan-plus"],
    team: ["TEAM", "plan-team"],
    prolite: ["PRO LITE", "plan-prolite"],
    pro: ["PRO", "plan-pro"],
  };

  let activeToken = "";
  let accountOrder = [];
  if (!embedded) {
    try { activeToken = localStorage.getItem(storageKey) || ""; } catch { /* Storage may be unavailable. */ }
    try {
      const savedOrder = JSON.parse(localStorage.getItem(orderStorageKey) || "[]");
      if (Array.isArray(savedOrder)) {
        accountOrder = savedOrder.filter((item) => typeof item === "string" && item.length > 0);
      }
    } catch { /* Ignore invalid saved order. */ }
  }
  let timerId = null;
  let lastPayload = null;
  let orderOpen = false;

  // 绝不从 URL 查询参数接收令牌；若 URL 中残留 token 参数立即清除。
  try {
    const cleanUrl = new URL(window.location.href);
    if (cleanUrl.searchParams.has("token")) {
      cleanUrl.searchParams.delete("token");
      window.history.replaceState(null, "", cleanUrl.pathname + cleanUrl.search + cleanUrl.hash);
    }
  } catch {
    // 忽略受限环境 URL 处理失败
  }

  function paceToneClass(pace) {
    if (pace == null || pace === 0) return "tone-neutral";
    if (pace > 0) return "tone-good";
    if (pace <= -25) return "tone-danger";
    if (pace <= -3) return "tone-warn";
    return "tone-caution";
  }

  function clearChildren(node) {
    while (node.firstChild) {
      node.removeChild(node.firstChild);
    }
  }

  function accountKey(account) {
    const id = typeof account?.id === "string" ? account.id.trim() : "";
    if (id) return id;
    const kind = String(account?.kind ?? "codex").trim();
    const label = String(account?.subtitle ?? account?.title ?? "").trim();
    return `${kind}:${label}`;
  }

  function sortAccounts(accounts) {
    const list = Array.isArray(accounts) ? accounts : [];
    if (!Array.isArray(accountOrder) || accountOrder.length === 0) {
      return list.slice();
    }
    const rank = new Map();
    accountOrder.forEach((key, idx) => {
      if (typeof key === "string" && key && !rank.has(key)) {
        rank.set(key, idx);
      }
    });
    const fallback = rank.size;
    return list
      .map((item, index) => ({ item, index, r: rank.has(accountKey(item)) ? rank.get(accountKey(item)) : fallback }))
      .sort((a, b) => (a.r - b.r) || (a.index - b.index))
      .map((entry) => entry.item);
  }

  function persistOrder(nextOrder) {
    accountOrder = Array.isArray(nextOrder)
      ? nextOrder.filter((item) => typeof item === "string" && item.length > 0)
      : [];
    if (embedded) {
      const endpoint = accountOrder.length === 0
        ? "/quota/order/reset"
        : `/quota/order/set?ids=${encodeURIComponent(JSON.stringify(accountOrder))}`;
      void fetch(endpoint, { method: "GET", cache: "no-store", credentials: "omit", redirect: "error" }).catch(() => {});
      return;
    }
    try {
      if (accountOrder.length === 0) {
        localStorage.removeItem(orderStorageKey);
      } else {
        localStorage.setItem(orderStorageKey, JSON.stringify(accountOrder));
      }
    } catch { /* Storage may be unavailable. */ }
  }

  function dubiasEntryOk(modelId, entry) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null;
    if (entry.error) return false;
    const pred = String(entry.prediction ?? "").trim().toLowerCase();
    const decision = String(entry.decision ?? "").trim().toLowerCase();
    if (pred && decision !== "not_model" && decision !== "unscorable" && decision !== "error") {
      const allowed = DUBIAS_ALLOWED_PREDICTIONS[modelId] || new Set([modelId]);
      return allowed.has(pred);
    }
    return Boolean(entry.ok);
  }

  function dubiasHasIssue(account) {
    const dubias = account?.dubias;
    if (!dubias || typeof dubias !== "object" || Array.isArray(dubias)) return false;
    const models = dubias.models;
    if (models && typeof models === "object" && !Array.isArray(models) && Object.keys(models).length > 0) {
      return Object.entries(models).some(([modelId, entry]) => dubiasEntryOk(modelId, entry) === false);
    }
    return Boolean(dubias.has_issue);
  }

  function formatDubiasModel(raw) {
    const text = String(raw ?? "").trim();
    if (!text) return "--";
    if (text.toLowerCase().startsWith("gpt-")) {
      const parts = text.split("-");
      const out = [parts.length > 1 ? `GPT-${parts[1]}` : "GPT"];
      for (let i = 2; i < parts.length; i++) {
        const part = parts[i];
        if (part.includes("/")) {
          out.push(
            part
              .split("/")
              .map((s) => (/\d/.test(s) ? s : s.charAt(0).toUpperCase() + s.slice(1)))
              .join("/"),
          );
        } else {
          out.push(part.charAt(0).toUpperCase() + part.slice(1));
        }
      }
      return out.join(" ");
    }
    return text;
  }

  function formatSyncTimestamp(iso) {
    if (!iso) return "";
    const time = Date.parse(iso);
    if (!Number.isFinite(time)) return "";
    const local = new Date(time).toLocaleString("zh-CN", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    });
    const sec = Math.max(0, Math.round((Date.now() - time) / 1000));
    let rel;
    if (sec < 60) {
      rel = "刚刚";
    } else if (sec < 3600) {
      rel = `${Math.floor(sec / 60)} 分钟前`;
    } else if (sec < 48 * 3600) {
      rel = `${Math.floor(sec / 3600)} 小时前`;
    } else {
      rel = `${Math.floor(sec / 86400)} 天前`;
    }
    return `${local}（${rel}）`;
  }

  function accountDisplayName(account) {
    const title = String(account.title ?? "").trim();
    const sub = String(account.subtitle ?? "").trim();
    return sub && sub !== title ? `${title} · ${sub}` : (title || sub || accountKey(account));
  }

  function renderOrderPanel() {
    if (!orderPanel) return;
    if (!orderOpen || !lastPayload) {
      orderPanel.hidden = true;
      if (sortBtn) sortBtn.className = "btn";
      return;
    }
    const ordered = sortAccounts(lastPayload.accounts);
    if (sortBtn) sortBtn.className = "btn btn-active";
    clearChildren(orderPanel);

    const header = document.createElement("div");
    header.className = "order-header";
    const heading = document.createElement("span");
    heading.textContent = "调整账号显示顺序（实时同步小组件）";
    const actions = document.createElement("div");
    actions.className = "order-actions";

    const resetBtn = document.createElement("button");
    resetBtn.type = "button";
    resetBtn.className = "btn btn-sm";
    resetBtn.textContent = "恢复默认";
    resetBtn.disabled = accountOrder.length === 0;
    resetBtn.addEventListener("click", function () {
      persistOrder([]);
      renderAccounts(lastPayload);
      renderOrderPanel();
    });

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "btn btn-sm";
    closeBtn.textContent = "完成";
    closeBtn.addEventListener("click", function () {
      orderOpen = false;
      renderOrderPanel();
    });

    actions.append(resetBtn, closeBtn);
    header.append(heading, actions);
    orderPanel.appendChild(header);

    ordered.forEach((account, idx) => {
      const row = document.createElement("div");
      row.className = "order-item";

      const label = document.createElement("span");
      label.className = "order-item-label";
      label.textContent = `${idx + 1}. ${accountDisplayName(account)}`;

      const upBtn = document.createElement("button");
      upBtn.type = "button";
      upBtn.className = "btn btn-sm";
      upBtn.textContent = "上移";
      upBtn.disabled = idx === 0;
      upBtn.addEventListener("click", function () {
        const keys = ordered.map(accountKey);
        [keys[idx - 1], keys[idx]] = [keys[idx], keys[idx - 1]];
        persistOrder(keys);
        renderAccounts(lastPayload);
        renderOrderPanel();
      });

      const downBtn = document.createElement("button");
      downBtn.type = "button";
      downBtn.className = "btn btn-sm";
      downBtn.textContent = "下移";
      downBtn.disabled = idx === ordered.length - 1;
      downBtn.addEventListener("click", function () {
        const keys = ordered.map(accountKey);
        [keys[idx + 1], keys[idx]] = [keys[idx], keys[idx + 1]];
        persistOrder(keys);
        renderAccounts(lastPayload);
        renderOrderPanel();
      });

      row.append(label, upBtn, downBtn);
      orderPanel.appendChild(row);
    });

    orderPanel.hidden = false;
  }

  function renderAccounts(payload) {
    clearChildren(quotaList);
    const accounts = sortAccounts(payload.accounts);
    if (sortBtn) sortBtn.disabled = accounts.length < 2;
    if (accounts.length === 0) {
      const empty = document.createElement("p");
      empty.textContent = "暂无额度账号";
      quotaList.appendChild(empty);
    }
    for (const account of accounts) {
      const card = document.createElement("article");
      const isStale = Boolean(account.stale);
      const hasDubiasIssue = dubiasHasIssue(account);
      const errorText = typeof account.error === "string" ? account.error.trim() : "";
      const hasErrorBadge = isStale || errorText.length > 0;
      const classes = ["card"];
      if (isStale) classes.push("card-stale");
      if (hasDubiasIssue) classes.push("card-issue");
      card.className = classes.join(" ");

      const top = document.createElement("div");
      top.className = "card-top";
      const titleGroup = document.createElement("div");
      titleGroup.className = "card-title-group";
      const title = document.createElement("span");
      title.className = "card-title";
      title.textContent = String(account.title ?? "");
      titleGroup.appendChild(title);

      const rawPlan = String(account.plan ?? "").trim().toLowerCase();
      if (rawPlan && rawPlan !== "subscription") {
        const badgeInfo = PLAN_BADGES[rawPlan] || [rawPlan.toUpperCase(), ""];
        const planEl = document.createElement("span");
        planEl.className = badgeInfo[1] ? `plan-badge ${badgeInfo[1]}` : "plan-badge";
        planEl.textContent = badgeInfo[0];
        titleGroup.appendChild(planEl);
      }

      if (hasErrorBadge) {
        const dot = document.createElement("span");
        dot.className = "error-dot";
        dot.title = errorText || "离线缓存";
        titleGroup.appendChild(dot);
      }

      const sub = document.createElement("span");
      sub.className = "card-sub";
      sub.textContent = String(account.subtitle ?? "");
      top.append(titleGroup, sub);
      card.appendChild(top);

      if (isStale) {
        const notice = document.createElement("div");
        notice.className = "card-notice";
        notice.textContent = "电脑离线 · 保留最后一次同步数据";
        card.appendChild(notice);
      } else if (errorText) {
        const errBox = document.createElement("div");
        errBox.className = "card-error";
        errBox.textContent = `异常：${errorText}`;
        card.appendChild(errBox);
      }

      const rows = [
        [account.kind === "flyapi" ? "1d" : "5h", account.remaining_5h, account.pace_5h, account.reset_5h_in, account.flyapi_daily],
        ["7d", account.remaining_7d, account.pace_7d, account.reset_7d_in, account.flyapi_weekly],
      ];

      for (const [label, value, pace, resetIn, amount] of rows) {
        if (value == null) continue;
        const pct = Math.max(0, Math.min(100, Number(value) || 0));
        const row = document.createElement("div");
        row.className = "metric-row";

        const keyEl = document.createElement("span");
        keyEl.className = "metric-key";
        keyEl.textContent = String(label);

        const barEl = document.createElement("div");
        barEl.className = "bar";
        const fillEl = document.createElement("div");
        fillEl.className = `fill ${paceToneClass(pace)}`;
        fillEl.style.width = `${pct}%`;
        barEl.appendChild(fillEl);

        const valEl = document.createElement("span");
        valEl.className = "metric-val";
        valEl.textContent = `${pct}%`;

        const rstEl = document.createElement("span");
        rstEl.className = "metric-rst";
        rstEl.textContent = String(amount || resetIn || "");

        row.append(keyEl, barEl, valEl, rstEl);
        card.appendChild(row);
      }

      const dubias = account.dubias;
      const modelsMap = dubias && typeof dubias === "object" && !Array.isArray(dubias) ? dubias.models : null;
      if (modelsMap && typeof modelsMap === "object" && !Array.isArray(modelsMap) && Object.keys(modelsMap).length > 0) {
        const box = document.createElement("div");
        box.className = "dubias-box";
        const checkedAt = String(dubias.checked_at ?? "").replace("T", " ").slice(0, 19);
        const tips = [checkedAt ? `Dubias 检测时间：${checkedAt}` : "Dubias 检测"];

        for (const [modelId, shortLabel] of DUBIAS_MODELS) {
          const entry = modelsMap[modelId];
          const dRow = document.createElement("div");
          dRow.className = "dubias-row";

          const lbl = document.createElement("span");
          lbl.className = "dubias-label";
          lbl.textContent = shortLabel;

          const dot = document.createElement("span");
          const predEl = document.createElement("span");
          predEl.className = "dubias-pred";
          const pctEl = document.createElement("span");
          pctEl.className = "dubias-pct";

          if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
            dot.className = "dubias-dot dubias-unknown";
            predEl.textContent = "待检测";
            pctEl.textContent = "--";
          } else {
            const ok = dubiasEntryOk(modelId, entry);
            dot.className = `dubias-dot ${ok === true ? "dubias-ok" : ok === false ? "dubias-fail" : "dubias-unknown"}`;
            let predName = entry.prediction_name || formatDubiasModel(entry.prediction);
            if (!predName || predName === "--") {
              predName = entry.error ? "检测失败" : "未知";
            }
            predEl.textContent = formatDubiasModel(predName);
            if (typeof entry.probability === "number" && Number.isFinite(entry.probability)) {
              pctEl.textContent = `${(entry.probability * 100).toFixed(2)}%`;
            } else if (entry.error) {
              pctEl.textContent = "失败";
            } else if (entry.rank) {
              pctEl.textContent = `#${entry.rank}`;
            } else {
              pctEl.textContent = "--";
            }
            const topList = Array.isArray(entry.top)
              ? entry.top.slice(0, 3).map((t) => {
                  const name = String(t?.display_name ?? t?.model ?? "");
                  return typeof t?.probability === "number" ? `${name} (${(t.probability * 100).toFixed(1)}%)` : name;
                }).join(", ")
              : "";
            const sampleInfo = `${entry.used_outputs ?? 0}/${entry.expected_outputs ?? 3}`;
            let line = `${shortLabel} (${modelId}): ${sampleInfo} · ${entry.decision ?? ""}`;
            if (topList) line += ` · ${topList}`;
            if (entry.error) line += ` · ${entry.error}`;
            tips.push(line);
          }

          dRow.append(lbl, dot, predEl, pctEl);
          box.appendChild(dRow);
        }

        box.title = tips.join("\n");
        card.appendChild(box);
      }

      const syncLabel = formatSyncTimestamp(account.synced_at);
      if (syncLabel) {
        const meta = document.createElement("div");
        meta.className = "card-meta";
        meta.textContent = `最后同步：${syncLabel}`;
        card.appendChild(meta);
      }

      quotaList.appendChild(card);
    }
  }

  function showAuth(message) {
    authPanel.hidden = false;
    quotaList.hidden = true;
    orderOpen = false;
    if (orderPanel) orderPanel.hidden = true;
    if (sortBtn) {
      sortBtn.disabled = true;
      sortBtn.className = "btn";
    }
    refreshBtn.disabled = true;
    logoutBtn.hidden = !activeToken;
    if (message) {
      authError.textContent = message;
      authError.hidden = false;
    } else {
      authError.hidden = true;
      authError.textContent = "";
    }
  }

  function clearToken() {
    activeToken = "";
    lastPayload = null;
    if (!embedded) { try { localStorage.removeItem(storageKey); } catch {} }
    clearChildren(quotaList);
    if (timerId !== null) {
      window.clearInterval(timerId);
      timerId = null;
    }
    updatedAt.textContent = "等待验证令牌";
    showAuth("");
  }

  async function loadQuota(force) {
    if (!activeToken && !embedded) {
      showAuth("");
      return;
    }
    const requestedToken = activeToken;
    try {
      const endpoint = force ? "/quota/quota-widget.json?refresh=1" : "/quota/quota-widget.json";
      const response = await fetch(endpoint, {
        method: "GET",
        cache: "no-store",
        credentials: "omit",
        redirect: "error",
        headers: embedded ? {} : {
          Authorization: `Bearer ${activeToken}`,
        },
      });
      if (requestedToken !== activeToken) return;
      if (response.status === 401 || response.status === 403) {
        if (embedded) {
          authPanel.hidden = true;
          clearChildren(quotaList);
          quotaList.hidden = true;
          if (orderPanel) orderPanel.hidden = true;
          if (sortBtn) sortBtn.disabled = true;
          const configure = document.createElement("a");
          configure.href = "/quota/configure";
          configure.textContent = "配置额度令牌";
          updatedAt.replaceChildren(configure);
        } else {
          clearToken();
          showAuth("令牌无效或已过期，请重新输入。");
        }
        return;
      }
      if (!response.ok) {
        updatedAt.textContent = `读取失败 (${response.status})`;
        return;
      }
      const data = await response.json();
      if (requestedToken !== activeToken) return;
      if (!embedded && Array.isArray(data.accounts)) {
        try { localStorage.setItem(storageKey, requestedToken); } catch { /* Keep this page usable. */ }
      }
      if (embedded && Array.isArray(data.account_order)) {
        accountOrder = data.account_order.filter((item) => typeof item === "string" && item.length > 0);
      }
      lastPayload = data;
      updatedAt.textContent = `更新于 ${String(data.updated_label ?? "--")}`;
      renderAccounts(data);
      renderOrderPanel();
      authPanel.hidden = true;
      authError.hidden = true;
      quotaList.hidden = false;
      refreshBtn.disabled = false;
      logoutBtn.hidden = embedded;
    } catch {
      updatedAt.textContent = "网络请求失败，稍后重试";
    }
  }

  authForm.addEventListener("submit", function (event) {
    event.preventDefault();
    const candidate = tokenInput.value.trim();
    if (!candidate) return;
    activeToken = candidate;
    tokenInput.value = "";
    if (timerId === null) {
      timerId = window.setInterval(function () {
        void loadQuota(false);
      }, 60000);
    }
    void loadQuota(false);
  });

  if (sortBtn) {
    sortBtn.addEventListener("click", function () {
      if (!lastPayload) return;
      orderOpen = !orderOpen;
      renderOrderPanel();
    });
  }

  refreshBtn.addEventListener("click", function () {
    void loadQuota(true);
  });

  logoutBtn.addEventListener("click", clearToken);

  if (embedded || activeToken) {
    authPanel.hidden = true;
    logoutBtn.hidden = embedded;
    timerId = window.setInterval(() => void loadQuota(false), 60000);
    void loadQuota(false);
  }
})();
