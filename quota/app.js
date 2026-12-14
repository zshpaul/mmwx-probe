(function () {
  "use strict";

  const authPanel = document.getElementById("auth-panel");
  const authForm = document.getElementById("auth-form");
  const tokenInput = document.getElementById("token-input");
  const authError = document.getElementById("auth-error");
  const quotaList = document.getElementById("quota-list");
  const updatedAt = document.getElementById("updated-at");
  const refreshBtn = document.getElementById("refresh-btn");
  const logoutBtn = document.getElementById("logout-btn");

  const embedded = location.origin === "https://appassets.androidplatform.net";
  const storageKey = "zsh.quota.validated-token";
  let activeToken = "";
  if (!embedded) {
    try { activeToken = localStorage.getItem(storageKey) || ""; } catch { /* Storage may be unavailable. */ }
  }
  let timerId = null;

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

  function renderAccounts(payload) {
    clearChildren(quotaList);
    const accounts = Array.isArray(payload.accounts) ? payload.accounts : [];
    if (accounts.length === 0) {
      const empty = document.createElement("p");
      empty.textContent = "暂无额度账号";
      quotaList.appendChild(empty);
    }
    for (const account of accounts) {
      const card = document.createElement("article");
      const isStale = Boolean(account.stale);
      card.className = isStale ? "card card-stale" : "card";

      const top = document.createElement("div");
      top.className = "card-top";
      const title = document.createElement("span");
      title.className = "card-title";
      title.textContent = String(account.title ?? "");
      const sub = document.createElement("span");
      sub.className = "card-sub";
      sub.textContent = String(account.subtitle ?? "");
      top.append(title, sub);
      card.appendChild(top);

      if (isStale) {
        const notice = document.createElement("div");
        notice.className = "card-notice";
        notice.textContent = "电脑离线 · 保留最后一次同步数据";
        card.appendChild(notice);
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
      updatedAt.textContent = `更新于 ${String(data.updated_label ?? "--")}`;
      renderAccounts(data);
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
