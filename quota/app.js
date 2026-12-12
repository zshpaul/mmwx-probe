(function () {
  "use strict";

  const SESSION_KEY = "zsh_quota_bearer_v1";
  const authPanel = document.getElementById("auth-panel");
  const authForm = document.getElementById("auth-form");
  const tokenInput = document.getElementById("token-input");
  const rememberBox = document.getElementById("session-remember");
  const authError = document.getElementById("auth-error");
  const quotaList = document.getElementById("quota-list");
  const updatedAt = document.getElementById("updated-at");
  const refreshBtn = document.getElementById("refresh-btn");
  const logoutBtn = document.getElementById("logout-btn");

  let activeToken = "";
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

  function renderAccounts(payload) {
    clearChildren(quotaList);
    const accounts = Array.isArray(payload.accounts) ? payload.accounts : [];
    for (const account of accounts) {
      const card = document.createElement("article");
      card.className = "card";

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
    try {
      window.sessionStorage.removeItem(SESSION_KEY);
    } catch {
      // ignore storage failure
    }
    if (timerId !== null) {
      window.clearInterval(timerId);
      timerId = null;
    }
    updatedAt.textContent = "等待验证令牌";
    showAuth("");
  }

  async function loadQuota(force) {
    if (!activeToken) {
      showAuth("");
      return;
    }
    try {
      const endpoint = force ? "/quota/quota-widget.json?refresh=1" : "/quota/quota-widget.json";
      const response = await fetch(endpoint, {
        method: "GET",
        cache: "no-store",
        credentials: "omit",
        headers: {
          Authorization: `Bearer ${activeToken}`,
        },
      });
      if (response.status === 401) {
        clearToken();
        showAuth("令牌无效或已过期，请重新输入。");
        return;
      }
      if (!response.ok) {
        updatedAt.textContent = `读取失败 (${response.status})`;
        return;
      }
      const data = await response.json();
      updatedAt.textContent = `更新于 ${String(data.updated_label ?? "--")}`;
      renderAccounts(data);
      authPanel.hidden = true;
      authError.hidden = true;
      quotaList.hidden = false;
      refreshBtn.disabled = false;
      logoutBtn.hidden = false;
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
    try {
      if (rememberBox.checked) {
        window.sessionStorage.setItem(SESSION_KEY, candidate);
      } else {
        window.sessionStorage.removeItem(SESSION_KEY);
      }
    } catch {
      // ignore sessionStorage error
    }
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

  try {
    const saved = window.sessionStorage.getItem(SESSION_KEY);
    if (saved) {
      activeToken = saved;
      timerId = window.setInterval(function () {
        void loadQuota(false);
      }, 60000);
      void loadQuota(false);
    }
  } catch {
    // ignore storage failure
  }
})();
