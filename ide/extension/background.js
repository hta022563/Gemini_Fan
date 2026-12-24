const WS_URL = "ws://localhost:3456";
const GEMINI_URL_PATTERN = "https://gemini.google.com/*";
const RECONNECT_DELAY_MS = 3000;
const HEARTBEAT_INTERVAL_MS = 20000;
const KEEPALIVE_ALARM_NAME = "antigravity_sw_keepalive";

let ws = null;
let heartbeatTimer = null;
let reconnectTimer = null;
let primaryTabId = null;
const roleTabMap = {
  coder: null,
  tester: null,
  fixer: null,
  perf: null
};
const childTabMap = new Map(); // workerId -> tabId (các khung chat con song song)

async function executeMainWorldFill(tabId, text, inputSelectors = [], stopSelectors = []) {
  const results = await chrome.scripting.executeScript({
    target: { tabId },
    world: "MAIN",
    args: [String(text ?? ""), Array.isArray(inputSelectors) ? inputSelectors : [], Array.isArray(stopSelectors) ? stopSelectors : []],
    func: async (rawText, inputSels, stopSels) => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const normalized = String(rawText ?? "").replace(/\r\n?/g, "\n");
      const expected = normalized.trim();
      const expectedLen = expected.length;

      const defaultInputs = [
        'rich-textarea [contenteditable="true"]',
        '.ql-editor[contenteditable="true"]',
        'div[role="textbox"][contenteditable="true"]',
        'textarea[aria-label*="prompt" i]'
      ];
      const defaultStops = [
        'button[aria-label*="Stop" i]',
        'button[aria-label*="Dừng" i]',
        "button.stop-button"
      ];

      const isVisible = (node) => {
        if (!node) return false;
        const style = window.getComputedStyle(node);
        if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") return false;
        const rect = node.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      };

      const findFirst = (sels, requireVisible = false) => {
        for (const sel of sels) {
          try {
            const nodes = document.querySelectorAll(sel);
            for (const n of nodes) {
              if (!requireVisible || isVisible(n)) return n;
            }
          } catch {}
        }
        return null;
      };

      const inputBox =
        findFirst(inputSels.length ? inputSels : defaultInputs, true) ||
        findFirst(inputSels.length ? inputSels : defaultInputs, false);
      if (!inputBox) {
        return { ok: false, method: "main-none", error: "Không tìm thấy ô nhập liệu trong MAIN world." };
      }

      const readText = (el) => {
        if (el.tagName === "TEXTAREA" || el.tagName === "INPUT") {
          return String(el.value || "").replace(/\r\n?/g, "\n");
        }
        return String(el.innerText || el.textContent || "")
          .replace(/\u200B/g, "")
          .replace(/\r\n?/g, "\n");
      };

      const isComplete = (actualRaw) => {
        if (!expected) return true;
        const actual = String(actualRaw || "").trim();
        if (!actual) return false;
        const compactExp = expected.replace(/\s+/g, "");
        const compactAct = actual.replace(/\s+/g, "");
        if (!compactExp) return true;
        if (compactAct.length < Math.floor(compactExp.length * 0.92)) return false;
        const head = compactExp.slice(0, Math.min(24, compactExp.length));
        const tail = compactExp.slice(-Math.min(24, compactExp.length));
        return compactAct.includes(head) && compactAct.includes(tail);
      };

      const isGenerating = () => Boolean(findFirst(stopSels.length ? stopSels : defaultStops, true));

      const placeCaret = (el) => {
        el.focus();
        const sel = window.getSelection();
        if (!sel) return;
        const range = document.createRange();
        const p = el.querySelector("p");
        if (p) {
          range.setStart(p, 0);
          range.collapse(true);
        } else {
          range.selectNodeContents(el);
          range.collapse(true);
        }
        sel.removeAllRanges();
        sel.addRange(range);
      };

      const findQuill = (el) => {
        const candidates = [
          el,
          el.parentElement,
          el.closest?.(".ql-container"),
          el.closest?.("rich-textarea")
        ].filter(Boolean);
        for (const node of candidates) {
          if (node.__quill && typeof node.__quill.setText === "function") return node.__quill;
        }
        if (window.Quill && typeof window.Quill.find === "function") {
          for (const node of candidates) {
            try {
              const q = window.Quill.find(node);
              if (q && typeof q.setText === "function") return q;
            } catch {}
          }
        }
        return null;
      };

      const clearEditor = (el, quill) => {
        if (quill) {
          try {
            quill.setText("", "user");
            return;
          } catch {}
        }
        el.focus();
        if (readText(el).trim().length === 0) {
          placeCaret(el);
          return;
        }
        try {
          const sel = window.getSelection();
          const range = document.createRange();
          range.selectNodeContents(el);
          sel.removeAllRanges();
          sel.addRange(range);
          document.execCommand("delete", false);
        } catch {}
        placeCaret(el);
      };

      if (inputBox.tagName === "TEXTAREA" || inputBox.tagName === "INPUT") {
        const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")?.set;
        if (setter && inputBox.tagName === "TEXTAREA") setter.call(inputBox, normalized);
        else inputBox.value = normalized;
        inputBox.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
        inputBox.dispatchEvent(new Event("change", { bubbles: true }));
        await sleep(150);
        const actual = readText(inputBox);
        return {
          ok: isComplete(actual),
          method: "main-textarea",
          trustedSync: true,
          actualLen: actual.trim().length,
          expectedLen
        };
      }

      const quill = findQuill(inputBox);
      const quillFound = Boolean(quill);
      const wasGeneratingBefore = isGenerating();
      const diagnostics = [];

      const waitUntilComplete = async (maxWaitMs = 450) => {
        const deadline = Date.now() + maxWaitMs;
        while (Date.now() < deadline) {
          const domText = readText(inputBox);
          const qText = quill && typeof quill.getText === "function" ? quill.getText() : "";
          if (isComplete(domText) && (!qText || isComplete(qText))) {
            return { ok: true, domText, qText };
          }
          if (!wasGeneratingBefore && isGenerating()) {
            return { ok: false, prematurelySubmitted: true, domText, qText };
          }
          await sleep(40);
        }
        const domText = readText(inputBox);
        const qText = quill && typeof quill.getText === "function" ? quill.getText() : "";
        return { ok: isComplete(domText) && (!qText || isComplete(qText)), domText, qText };
      };

      // 1. Ưu tiên gọi trực tiếp API Quill trong MAIN world (nếu Gemini expose __quill / Quill.find)
      if (quill) {
        try {
          quill.focus?.();
          quill.setText(normalized, "user");
          if (typeof quill.setSelection === "function") {
            quill.setSelection(normalized.length, 0, "silent");
          }
          inputBox.dispatchEvent(new Event("input", { bubbles: true }));
          const check = await waitUntilComplete(360);
          diagnostics.push(`main-quill:${check.domText.trim().length}/${expectedLen}(q:${check.qText.trim().length})`);
          if (check.ok) {
            return {
              ok: true,
              method: "main-quill",
              trustedSync: true,
              quillFound: true,
              actualLen: check.domText.trim().length,
              expectedLen,
              detail: diagnostics.join(", ")
            };
          }
        } catch (err) {
          diagnostics.push(`main-quill-err:${err?.message || err}`);
        }
      }

      // 2. Dán text/plain trực tiếp trong MAIN world (chờ thông minh 40ms/nhịp tối đa 480ms để kịp xử lý prompt dài)
      let pastePrevented = false;
      try {
        clearEditor(inputBox, quill);
        await sleep(40);
        placeCaret(inputBox);
        const dt = new DataTransfer();
        dt.setData("text/plain", normalized);
        const ev = new ClipboardEvent("paste", {
          bubbles: true,
          cancelable: true,
          clipboardData: dt
        });
        inputBox.dispatchEvent(ev);
        pastePrevented = Boolean(ev.defaultPrevented);
        const check = await waitUntilComplete(480);

        if (check.prematurelySubmitted) {
          return {
            ok: false,
            prematurelySubmitted: true,
            method: "main-paste",
            quillFound,
            pastePrevented,
            expectedLen,
            detail: diagnostics.join(", ")
          };
        }
        diagnostics.push(`main-paste:${check.domText.trim().length}/${expectedLen}(prev=${pastePrevented})`);
        if (check.ok) {
          return {
            ok: true,
            method: "main-paste",
            trustedSync: true,
            quillFound,
            pastePrevented,
            actualLen: check.domText.trim().length,
            expectedLen,
            detail: diagnostics.join(", ")
          };
        }
        if (check.domText.trim().length > 0) {
          clearEditor(inputBox, quill);
        }
      } catch (err) {
        diagnostics.push(`main-paste-err:${err?.message || err}`);
      }

      return {
        ok: false,
        prematurelySubmitted: false,
        method: "main-failed",
        quillFound,
        pastePrevented,
        actualLen: readText(inputBox).trim().length,
        expectedLen,
        tagName: inputBox.tagName,
        className: String(inputBox.className || "").slice(0, 80),
        detail: diagnostics.join(", ")
      };
    }
  });
  return results?.[0]?.result || { ok: false, method: "main-empty", error: "executeScript không trả về kết quả." };
}

function sendToServer(payload) {
  if (!ws || ws.readyState !== WebSocket.OPEN) return false;
  try {
    ws.send(JSON.stringify(payload));
    return true;
  } catch (err) {
    console.warn("[Antigravity Bridge] Lỗi gửi WebSocket:", err);
    return false;
  }
}

function isGeminiUrl(url) {
  const u = String(url || "").toLowerCase();
  return u.startsWith("https://gemini.google.com/") || u.startsWith("https://business.gemini.google/");
}

async function queryAllGeminiTabs() {
  try {
    const all = await chrome.tabs.query({});
    return (all || []).filter((t) => isGeminiUrl(t.url) || isGeminiUrl(t.pendingUrl));
  } catch {
    return (await chrome.tabs.query({ url: GEMINI_URL_PATTERN })) || [];
  }
}

async function listGeminiTabs() {
  const tabs = await queryAllGeminiTabs();
  return tabs.map((t) => ({
    id: t.id,
    title: t.title || "Gemini",
    url: t.url || t.pendingUrl || "",
    active: Boolean(t.active)
  }));
}

async function resolveTargetTab(role = null) {
  const tabs = await queryAllGeminiTabs();
  if (!tabs || tabs.length === 0) {
    primaryTabId = null;
    return null;
  }

  if (role && roleTabMap[role]) {
    const roleTab = tabs.find((t) => t.id === roleTabMap[role]);
    if (roleTab) return roleTab;
    roleTabMap[role] = null;
  }

  if (primaryTabId !== null) {
    const pinned = tabs.find((t) => t.id === primaryTabId);
    if (pinned) return pinned;
  }

  const activeTab = tabs.find((t) => t.active);
  if (activeTab) {
    primaryTabId = activeTab.id;
    return activeTab;
  }

  primaryTabId = tabs[0].id;
  return tabs[0];
}

async function wakeGeminiTabs() {
  const tabs = await chrome.tabs.query({ url: GEMINI_URL_PATTERN });
  for (const tab of tabs) {
    try {
      await chrome.tabs.sendMessage(tab.id, { type: "KEEP_AWAKE_PING", ts: Date.now() });
    } catch {
      // Tab chưa sẵn sàng.
    }
  }
}

function pulseWakeTicks(tabId, count = 12, intervalMs = 250) {
  let sent = 0;
  const timer = setInterval(() => {
    sent++;
    chrome.tabs.sendMessage(tabId, { type: "WAKE_TICK", ts: Date.now() }).catch(() => {});
    if (sent >= count) clearInterval(timer);
  }, intervalMs);
}

async function waitForTabComplete(tabId, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const t = await chrome.tabs.get(tabId);
      if (t?.status === "complete") return true;
    } catch {
      return false;
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  return false;
}

async function ensureContentScriptReady(tabId) {
  try {
    await chrome.tabs.sendMessage(tabId, { type: "KEEP_AWAKE_PING", ts: Date.now() });
    return true;
  } catch {
    try {
      await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
      await new Promise((r) => setTimeout(r, 400));
      return true;
    } catch {
      return false;
    }
  }
}

async function spawnChildTab(workerId, { reuse = true } = {}) {
  const id = String(workerId || `w_${Date.now()}`);
  // Ưu tiên tái sử dụng tab riêng của workerId, hoặc lấy ngay 1 tab trống từ pool mở sẵn (pool_1..pool_5)
  if (reuse && !childTabMap.has(id)) {
    for (const [k, tid] of childTabMap.entries()) {
      if (k.startsWith("pool_")) {
        childTabMap.delete(k);
        childTabMap.set(id, tid);
        break;
      }
    }
  }
  if (reuse && childTabMap.has(id)) {
    const existingTabId = childTabMap.get(id);
    try {
      const tab = await chrome.tabs.get(existingTabId);
      if (tab && tab.url?.startsWith("https://gemini.google.com/")) {
        await ensureContentScriptReady(existingTabId);
        try {
          await chrome.tabs.sendMessage(existingTabId, { type: "NEW_CHAT" });
          await new Promise((r) => setTimeout(r, 280));
        } catch {
          // Bỏ qua nếu đã ở /app.
        }
        sendToServer({ type: "CHILD_TAB_READY", workerId: id, tabId: existingTabId, ok: true, reused: true });
        return existingTabId;
      }
    } catch {
      childTabMap.delete(id);
    }
  }

  try {
    const tab = await chrome.tabs.create({ url: "https://gemini.google.com/app", active: false });
    if (!tab?.id) {
      sendToServer({ type: "CHILD_TAB_READY", workerId: id, ok: false, error: "Không tạo được tab Gemini con." });
      return null;
    }
    await waitForTabComplete(tab.id, 15000);
    await new Promise((r) => setTimeout(r, 450));
    await ensureContentScriptReady(tab.id);
    childTabMap.set(id, tab.id);
    await emitTabsSnapshot();
    sendToServer({ type: "CHILD_TAB_READY", workerId: id, tabId: tab.id, ok: true, reused: false });
    return tab.id;
  } catch (err) {
    sendToServer({
      type: "CHILD_TAB_READY",
      workerId: id,
      ok: false,
      error: `Lỗi mở tab Gemini con: ${err?.message || err}`
    });
    return null;
  }
}

async function closeChildTab(workerId = null, tabId = null) {
  let targetTabId = tabId ? Number(tabId) : null;
  if (!targetTabId && workerId && childTabMap.has(workerId)) {
    targetTabId = childTabMap.get(workerId);
  }
  if (workerId) childTabMap.delete(workerId);
  if (targetTabId) {
    for (const [k, v] of childTabMap.entries()) {
      if (v === targetTabId) childTabMap.delete(k);
    }
    try {
      await chrome.tabs.remove(targetTabId);
    } catch {
      // Tab đã đóng.
    }
  }
  await emitTabsSnapshot();
}

const PASSIVE_SCAN_TYPES = new Set([
  "SCAN_CHATS",
  "SCAN_MODELS",
  "GET_CURRENT_MODEL",
  "GET_ACTIVE_MODEL",
  "GET_SELECTORS",
  "SYNC_INITIAL_STATE"
]);

async function dispatchToGeminiTab(message, { role = null, tabId = null, workerId = null, wakeTicks = false } = {}) {
  let tab = null;
  const directTabId = tabId ? Number(tabId) : workerId && childTabMap.has(workerId) ? childTabMap.get(workerId) : null;
  if (directTabId) {
    try {
      tab = await chrome.tabs.get(directTabId);
    } catch {
      tab = null;
    }
  }
  if (!tab) {
    tab = await resolveTargetTab(role);
  }
  if (!tab && PASSIVE_SCAN_TYPES.has(message.type)) {
    return false;
  }
  if (!tab && message.type === "SEND_PROMPT") {
    try {
      const created = await chrome.tabs.create({ url: "https://gemini.google.com/app", active: false });
      if (created?.id) {
        await waitForTabComplete(created.id, 15000);
        await new Promise((r) => setTimeout(r, 800));
        await ensureContentScriptReady(created.id);
        primaryTabId = created.id;
        tab = created;
        await emitTabsSnapshot();
      }
    } catch {
      tab = null;
    }
  }
  if (!tab) {
    const errMsg = "Không tìm thấy tab https://gemini.google.com/ nào đang mở trên Chrome.";
    sendToServer({ type: "BRIDGE_ERROR", context: message.type, message: errMsg });
    if (message.type === "SEND_PROMPT") {
      sendToServer({
        type: "GEMINI_RESPONSE",
        requestId: message.requestId || null,
        text: `[LỖI] ${errMsg} Hãy mở Gemini Web và đăng nhập.`
      });
    }
    return false;
  }

  try {
    await chrome.tabs.sendMessage(tab.id, message);
    if (wakeTicks) pulseWakeTicks(tab.id);
    return true;
  } catch {
    try {
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: ["content.js"]
      });
      await new Promise((resolve) => setTimeout(resolve, 260));
      await chrome.tabs.sendMessage(tab.id, message);
      if (wakeTicks) pulseWakeTicks(tab.id);
      return true;
    } catch (err) {
      const errMsg = `Không thể điều khiển tab Gemini Web (#${tab.id}): ${err?.message || err}`;
      sendToServer({ type: "BRIDGE_ERROR", context: message.type, message: errMsg });
      if (message.type === "SEND_PROMPT") {
        sendToServer({
          type: "GEMINI_RESPONSE",
          requestId: message.requestId || null,
          text: `[LỖI] ${errMsg}`
        });
      }
      return false;
    }
  }
}

async function broadcastSelectorsToAllTabs(selectors) {
  const tabs = await chrome.tabs.query({ url: GEMINI_URL_PATTERN });
  for (const tab of tabs) {
    try {
      await chrome.tabs.sendMessage(tab.id, { type: "APPLY_SELECTORS", selectors });
    } catch {
      // Bỏ qua.
    }
  }
}

async function emitTabsSnapshot() {
  const tabs = await listGeminiTabs();
  sendToServer({
    type: "GEMINI_TABS",
    tabs,
    primaryTabId,
    roleTabMap: { ...roleTabMap }
  });
}

async function handleServerCommand(data) {
  if (!data || typeof data !== "object") return;

  switch (data.type) {
    case "PONG":
      return;

    case "LIST_GEMINI_TABS":
      await emitTabsSnapshot();
      return;

    case "PIN_TAB": {
      const tabId = data.tabId ? Number(data.tabId) : null;
      const role = data.role || "primary";
      if (role === "primary") primaryTabId = tabId;
      else if (role in roleTabMap) roleTabMap[role] = tabId;
      await emitTabsSnapshot();
      return;
    }

    case "PREWARM_CHILD_TABS": {
      const count = Math.min(5, Math.max(1, Number(data.count) || 3));
      const slotIds = Array.from({ length: count }, (_, i) => `pool_${i + 1}`);
      await Promise.all(slotIds.map((wid) => spawnChildTab(wid, { reuse: true })));
      sendToServer({
        type: "BRIDGE_LOG",
        level: "success",
        message: `⚡ Đã mở sẵn ${count} tab Sub-Agent chạy ngầm trên Gemini Web.`
      });
      return;
    }

    case "SPAWN_CHILD_TAB":
      await spawnChildTab(data.workerId, { reuse: data.reuse !== false });
      return;

    case "CLOSE_CHILD_TAB":
      await closeChildTab(data.workerId || null, data.tabId || null);
      return;

    case "CLOSE_ALL_CHILD_TABS": {
      const ids = [...childTabMap.values()];
      childTabMap.clear();
      for (const tid of ids) {
        try {
          await chrome.tabs.remove(tid);
        } catch {
          // Bỏ qua.
        }
      }
      await emitTabsSnapshot();
      return;
    }

    case "SEND_PROMPT":
    case "prompt":
      await dispatchToGeminiTab(
        {
          type: "SEND_PROMPT",
          prompt: data.prompt,
          requestId: data.requestId || null,
          images: Array.isArray(data.images) ? data.images : [],
          forceFileUpload: Boolean(data.forceFileUpload)
        },
        {
          role: data.role || null,
          tabId: data.tabId || null,
          workerId: data.workerId || null,
          wakeTicks: Boolean(data.tabId || data.workerId)
        }
      );
      return;

    case "ABORT_GENERATION": {
      const tabs = await chrome.tabs.query({ url: GEMINI_URL_PATTERN });
      for (const tab of tabs) {
        try {
          await chrome.tabs.sendMessage(tab.id, { type: "ABORT_GENERATION" });
        } catch {
          // Bỏ qua.
        }
      }
      return;
    }

    case "SCAN_CHATS":
      await dispatchToGeminiTab({ type: "SCAN_CHATS" }, { role: data.role || null, wakeTicks: true });
      return;

    case "SELECT_CHAT":
      await dispatchToGeminiTab(
        {
          type: "SELECT_CHAT",
          chatId: data.chatId || data.id || null,
          index: typeof data.index === "number" ? data.index : null,
          title: data.title || "",
          href: data.href || ""
        },
        { role: data.role || null, wakeTicks: true }
      );
      return;

    case "NEW_CHAT":
      await dispatchToGeminiTab({ type: "NEW_CHAT" }, { role: data.role || null, wakeTicks: true });
      return;

    case "GET_CURRENT_MODEL":
      await dispatchToGeminiTab({ type: "GET_CURRENT_MODEL" }, { role: data.role || null, wakeTicks: true });
      return;

    case "SCAN_MODELS":
      await dispatchToGeminiTab({ type: "SCAN_MODELS" }, { role: data.role || null, wakeTicks: true });
      return;

    case "SELECT_MODEL":
      await dispatchToGeminiTab(
        {
          type: "SELECT_MODEL",
          modelName: data.modelName || data.name || "",
          subtitle: data.subtitle || "",
          aliases: Array.isArray(data.aliases) ? data.aliases : [],
          index: typeof data.index === "number" ? data.index : null,
          testId: data.testId || ""
        },
        { role: data.role || null, wakeTicks: true }
      );
      return;

    case "SELECT_THINKING_LEVEL":
      await dispatchToGeminiTab(
        {
          type: "SELECT_THINKING_LEVEL",
          level: data.level || ""
        },
        { role: data.role || null, wakeTicks: true }
      );
      return;

    case "UPDATE_SELECTORS": {
      const overrides = data.selectors && typeof data.selectors === "object" ? data.selectors : {};
      await chrome.storage.local.set({ customSelectors: overrides });
      await broadcastSelectorsToAllTabs(overrides);
      sendToServer({ type: "SELECTORS_SAVED", ok: true, selectors: overrides });
      return;
    }

    case "GET_SELECTORS": {
      const sent = await dispatchToGeminiTab({ type: "GET_SELECTORS" });
      if (!sent) {
        const stored = await chrome.storage.local.get("customSelectors");
        sendToServer({
          type: "SELECTORS_DATA",
          overrides: stored.customSelectors || {},
          selectors: stored.customSelectors || {},
          defaults: null
        });
      }
      return;
    }

    default:
      return;
  }
}

function scheduleReconnect() {
  clearTimeout(reconnectTimer);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connectWebSocket();
  }, RECONNECT_DELAY_MS);
}

function ensureKeepAliveAlarm() {
  try {
    chrome.alarms.create(KEEPALIVE_ALARM_NAME, { periodInMinutes: 0.35 });
  } catch {
    // Bỏ qua nếu môi trường không hỗ trợ alarm dưới 1 phút.
    try {
      chrome.alarms.create(KEEPALIVE_ALARM_NAME, { periodInMinutes: 1 });
    } catch {
      // Bỏ qua.
    }
  }
}

function connectWebSocket() {
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
    return;
  }

  try {
    ws = new WebSocket(WS_URL);
  } catch {
    scheduleReconnect();
    return;
  }

  ws.onopen = async () => {
    console.log("[Antigravity Bridge] Đã kết nối Local Core Server:", WS_URL);
    clearTimeout(reconnectTimer);
    clearInterval(heartbeatTimer);

    sendToServer({ type: "EXTENSION_HELLO", version: "4.9.4", ts: Date.now() });

    heartbeatTimer = setInterval(() => {
      sendToServer({ type: "PING", ts: Date.now() });
      wakeGeminiTabs().catch(() => {});
    }, HEARTBEAT_INTERVAL_MS);

    ensureKeepAliveAlarm();
    await emitTabsSnapshot();
    const tab = await resolveTargetTab();
    if (tab) {
      await dispatchToGeminiTab({ type: "SYNC_INITIAL_STATE" }, { wakeTicks: true });
    }
  };

  ws.onmessage = (event) => {
    let payload;
    try {
      payload = JSON.parse(event.data);
    } catch {
      return;
    }
    handleServerCommand(payload).catch((err) => {
      sendToServer({ type: "BRIDGE_ERROR", message: err?.message || String(err) });
    });
  };

  ws.onclose = () => {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
    ws = null;
    scheduleReconnect();
  };

  ws.onerror = () => {
    try {
      ws?.close();
    } catch {
      // onclose sẽ xử lý.
    }
  };
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm?.name !== KEEPALIVE_ALARM_NAME) return;
  if (!ws || ws.readyState !== WebSocket.OPEN) {
    connectWebSocket();
  } else {
    sendToServer({ type: "PING", ts: Date.now(), source: "alarm" });
  }
  wakeGeminiTabs().catch(() => {});
});

chrome.runtime.onConnect.addListener((port) => {
  if (port?.name !== "antigravity-keepalive") return;
  port.onMessage.addListener(() => {
    if (!ws || ws.readyState !== WebSocket.OPEN) connectWebSocket();
  });
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg !== "object") return;
  if (sender?.tab?.id && sender.tab.url?.startsWith("https://gemini.google.com/")) {
    if (primaryTabId === null) primaryTabId = sender.tab.id;
  }

  if (msg.type === "MAIN_WORLD_FILL_PROMPT") {
    const tabId = sender?.tab?.id;
    if (!tabId) {
      sendResponse({ ok: false, method: "main-no-tab", error: "Thiếu tabId." });
      return false;
    }
    executeMainWorldFill(tabId, msg.text, msg.inputSelectors, msg.stopSelectors)
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, method: "main-exception", error: err?.message || String(err) }));
    return true;
  }

  const forwarded = new Set([
    "GEMINI_STATUS",
    "GEMINI_STREAM",
    "GEMINI_RESPONSE",
    "WEB_ERROR",
    "CHATS_LIST",
    "CHAT_SELECTED",
    "MODELS_LIST",
    "MODEL_SELECTED",
    "CURRENT_MODEL",
    "SELECTORS_DATA",
    "BRIDGE_ERROR",
    "BRIDGE_LOG"
  ]);

  if (forwarded.has(msg.type)) {
    sendToServer({ ...msg, tabId: sender?.tab?.id || null });
  }
});

chrome.runtime.onStartup.addListener(() => {
  ensureKeepAliveAlarm();
  connectWebSocket();
});
chrome.runtime.onInstalled.addListener(() => {
  ensureKeepAliveAlarm();
  connectWebSocket();
});
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status === "complete" && tab?.url?.startsWith("https://gemini.google.com/")) {
    if (primaryTabId === null) primaryTabId = tabId;
    if (!ws || ws.readyState !== WebSocket.OPEN) connectWebSocket();
    else emitTabsSnapshot().catch(() => {});
  }
});
chrome.tabs.onRemoved.addListener((tabId) => {
  if (primaryTabId === tabId) primaryTabId = null;
  for (const key of Object.keys(roleTabMap)) {
    if (roleTabMap[key] === tabId) roleTabMap[key] = null;
  }
  for (const [wId, tId] of childTabMap.entries()) {
    if (tId === tabId) childTabMap.delete(wId);
  }
  if (ws && ws.readyState === WebSocket.OPEN) emitTabsSnapshot().catch(() => {});
});

ensureKeepAliveAlarm();
connectWebSocket();
