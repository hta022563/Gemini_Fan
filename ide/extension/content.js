(() => {
  if (window.__GEMINI_ANTIGRAVITY_ULTIMATE_LOADED__) return;
  window.__GEMINI_ANTIGRAVITY_ULTIMATE_LOADED__ = true;

  const CONTENT_VERSION = "4.9.4";
  console.log(`[Gemini Antigravity Ultimate] Content script v${CONTENT_VERSION} đã kích hoạt.`);

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  const LARGE_PROMPT_LIMIT = 12_000;
  const FIRST_RESPONSE_TIMEOUT_MS = 90_000;
  const STALL_WATCHDOG_MS = 240_000; // 240 giây không sinh chữ (Auto hay tự chuyển sang model Thinking)
  const GENERATION_TIMEOUT_MS = 15 * 60_000;
  const STABLE_TICKS_REQUIRED = 5; // 5 × 350ms = ~1.75 giây ổn định liên tục (nhanh gần gấp đôi)
  const MAX_AUTO_CONTINUATIONS = 2;

  const WEB_ERROR_PATTERNS = [
    /something went wrong/i,
    /đã xảy ra lỗi/i,
    /rate limit|too many requests|quota/i,
    /network error|lỗi mạng|connection lost|mất kết nối/i,
    /sign in|đăng nhập lại|session expired|phiên đã hết hạn/i,
    /unable to process|không thể xử lý yêu cầu/i
  ];

  // -------------------------------------------------------------------------
  // Bộ cấu hình DOM Selectors dự phòng nhiều lớp (cập nhật nóng từ Local IDE)
  // -------------------------------------------------------------------------

  const DEFAULT_SELECTORS = {
    inputBox: [
      'rich-textarea [contenteditable="true"]',
      '.ql-editor[contenteditable="true"]',
      'div[role="textbox"][contenteditable="true"]',
      'textarea[aria-label*="prompt" i]'
    ],
    fileInput: ['input[type="file"]', 'uploader input[type="file"]'],
    sendButton: [
      "button.send-button",
      'button[data-test-id="send-button"]',
      'button[aria-label*="Send" i]',
      'button[aria-label*="Gửi" i]',
      ".send-button-container button",
      'button:has(mat-icon[fonticon="send"])',
      'button:has(mat-icon[data-mat-icon-name="send"])'
    ],
    stopButton: [
      'button[aria-label*="Stop" i]',
      'button[aria-label*="Dừng" i]',
      "button.stop-button",
      ".stop-icon",
      'button:has(mat-icon[fonticon="stop"])',
      'mat-icon[fonticon="stop"]'
    ],
    responseNodes: [
      "model-response",
      "message-content.model-response-text",
      ".response-container-content message-content",
      "message-content"
    ],
    thoughtsNodes: [
      "model-thoughts",
      ".thoughts-container",
      '[data-test-id="thoughts"]',
      ".thinking-container",
      "thought-process",
      ".model-thoughts"
    ],
    stripDecorations: [
      ".cdk-visually-hidden",
      ".sr-only",
      ".code-block-decoration",
      ".code-block-header",
      ".response-footer",
      ".response-container-footer",
      ".feedback-buttons",
      ".copy-button",
      "button",
      "mat-icon",
      "tts-control"
    ],
    errorToasts: [
      ".mat-mdc-snack-bar-container",
      '[role="alert"]',
      ".error-banner",
      ".snack-bar-container",
      "simple-snack-bar"
    ],
    sidebarToggle: [
      'button[data-test-id="side-nav-menu-button"]',
      'button[aria-label*="Main menu" i]',
      'button[aria-label*="Menu chính" i]',
      'button[aria-label*="Expand menu" i]',
      'button[aria-label*="Mở rộng" i]'
    ],
    chatListContainer: [
      "conversations-list",
      '[data-test-id="all-conversations"]',
      'nav[aria-label*="Recent" i]',
      ".conversations-container"
    ],
    chatItems: [
      'a[data-test-id="conversation"]',
      'div[data-test-id="conversation"]',
      'conversations-list a[href*="/app/"]',
      "conversations-list .conversation",
      ".conversations-container a"
    ],
    chatTitle: [".conversation-title", ".gds-label-l", 'span[dir="auto"]', "span"],
    newChatButton: [
      'button[data-test-id="new-chat-button"]',
      'a[data-test-id="new-chat-button"]',
      'button[aria-label*="New chat" i]',
      'button[aria-label*="Cuộc trò chuyện mới" i]',
      'a[aria-label*="New chat" i]',
      'a[href="/app"]'
    ],
    modelSwitcherButton: [
      '[data-test-id="bard-mode-menu-button"]',
      "bard-mode-switcher button",
      "button.input-area-switch",
      ".input-area-switch button",
      "button.logo-pill-btn",
      'button[aria-haspopup="menu"][aria-label*="Gemini" i]',
      'button[aria-haspopup="menu"][aria-label*="model" i]',
      'button[aria-haspopup="listbox"]'
    ],
    modelOptions: [
      '.cdk-overlay-container [data-test-id^="bard-mode-option"]',
      '.cdk-overlay-container [data-test-id*="bard-mode-option"]',
      ".cdk-overlay-container button.bard-mode-list-button",
      '.cdk-overlay-container [role="menuitemradio"]',
      '.cdk-overlay-container [role="menuitem"]',
      '.cdk-overlay-container [role="option"]',
      ".cdk-overlay-container button.mat-mdc-menu-item",
      ".cdk-overlay-container .mat-mdc-list-item",
      ".cdk-overlay-pane button.mat-mdc-menu-item",
      ".cdk-overlay-pane [role='menuitem']",
      ".cdk-overlay-pane [role='option']"
    ]
  };

  let SELECTORS = cloneSelectors(DEFAULT_SELECTORS);
  let customOverrides = {};
  let isBusy = false;
  let busySince = 0;
  let activeTurnSeq = 0;
  let abortRequested = false;

  // Giữ Web Lock + Port KeepAlive chống Chrome MV3 cho Service Worker ngủ giữa chừng khi đang sinh mã
  let lockReleaseFn = null;
  let keepAlivePort = null;
  let keepAliveTimer = null;

  function openKeepAlivePort() {
    if (keepAlivePort) return;
    try {
      keepAlivePort = chrome.runtime.connect({ name: "antigravity-keepalive" });
      keepAlivePort.onDisconnect.addListener(() => {
        keepAlivePort = null;
        if (isBusy) setTimeout(openKeepAlivePort, 800);
      });
    } catch {
      keepAlivePort = null;
    }
    if (!keepAliveTimer) {
      keepAliveTimer = setInterval(() => {
        if (!isBusy) {
          closeKeepAlivePort();
          return;
        }
        try {
          if (!keepAlivePort) openKeepAlivePort();
          keepAlivePort?.postMessage({ type: "PING", ts: Date.now() });
        } catch {
          keepAlivePort = null;
        }
      }, 15_000);
    }
  }

  function closeKeepAlivePort() {
    if (keepAliveTimer) {
      clearInterval(keepAliveTimer);
      keepAliveTimer = null;
    }
    if (keepAlivePort) {
      try {
        keepAlivePort.disconnect();
      } catch {
        // Bỏ qua.
      }
      keepAlivePort = null;
    }
  }

  const tabLockName = `gemini_ide_active_lock_${Math.random().toString(36).slice(2, 10)}_${Date.now()}`;

  function acquireActiveWebLock() {
    openKeepAlivePort();
    if (lockReleaseFn || !navigator?.locks?.request) return;
    navigator.locks
      .request(tabLockName, { mode: "exclusive" }, () => {
        return new Promise((resolve) => {
          lockReleaseFn = resolve;
        });
      })
      .catch(() => {});
  }

  function releaseActiveWebLock() {
    closeKeepAlivePort();
    if (lockReleaseFn) {
      const release = lockReleaseFn;
      lockReleaseFn = null;
      release();
    }
  }

  function cloneSelectors(obj) {
    const out = {};
    for (const [key, list] of Object.entries(obj)) {
      out[key] = Array.isArray(list) ? [...list] : [];
    }
    return out;
  }

  function applySelectorOverrides(overrides) {
    customOverrides = overrides && typeof overrides === "object" ? overrides : {};
    const merged = cloneSelectors(DEFAULT_SELECTORS);
    for (const [key, val] of Object.entries(customOverrides)) {
      if (!(key in merged)) continue;
      if (Array.isArray(val)) {
        const clean = val.map((s) => String(s || "").trim()).filter(Boolean);
        if (clean.length > 0) merged[key] = clean;
      } else if (typeof val === "string" && val.trim()) {
        merged[key] = val
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean);
      }
    }
    SELECTORS = merged;
  }

  async function loadStoredSelectors() {
    try {
      const stored = await chrome.storage.local.get("customSelectors");
      if (stored?.customSelectors) applySelectorOverrides(stored.customSelectors);
    } catch {
      // Bỏ qua.
    }
  }

  function isVisible(node) {
    if (!node) return false;
    const style = window.getComputedStyle(node);
    if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
      return false;
    }
    const rect = node.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function queryFirst(list, root = document, { requireVisible = false } = {}) {
    for (const sel of list || []) {
      try {
        const nodes = root.querySelectorAll(sel);
        for (const node of nodes) {
          if (!requireVisible || isVisible(node)) return node;
        }
      } catch {
        // Bỏ qua selector sai cú pháp.
      }
    }
    return null;
  }

  function queryAllCombined(list, root = document) {
    let best = [];
    for (const sel of list || []) {
      try {
        const nodes = [...root.querySelectorAll(sel)];
        if (nodes.length > best.length) best = nodes;
      } catch {
        // Bỏ qua.
      }
    }
    return best;
  }

  const CRITICAL_RUNTIME_TYPES = new Set(["GEMINI_RESPONSE", "WEB_ERROR", "CHAT_SELECTED", "MODEL_SELECTED"]);

  function sendRuntime(payload, attempt = 0) {
    try {
      const ret = chrome.runtime.sendMessage(payload);
      if (ret && typeof ret.catch === "function") {
        ret.catch((err) => {
          if (CRITICAL_RUNTIME_TYPES.has(payload?.type) && attempt < 3) {
            const backoff = attempt === 0 ? 500 : attempt === 1 ? 1500 : 3000;
            setTimeout(() => sendRuntime(payload, attempt + 1), backoff);
          } else {
            console.warn("[Gemini Antigravity] Lỗi sendMessage:", err);
          }
        });
      }
    } catch (err) {
      if (CRITICAL_RUNTIME_TYPES.has(payload?.type) && attempt < 3) {
        const backoff = attempt === 0 ? 500 : attempt === 1 ? 1500 : 3000;
        setTimeout(() => sendRuntime(payload, attempt + 1), backoff);
      } else {
        console.warn("[Gemini Antigravity] Lỗi sendMessage:", err);
      }
    }
  }

  function emitBridgeLog(level, message) {
    const text = `[content v${CONTENT_VERSION}] ${message}`;
    if (level === "error" || level === "warn") console.warn(text);
    else console.log(text);
    sendRuntime({ type: "BRIDGE_LOG", level, message: text });
  }

  function requestMainWorldFill(text) {
    return new Promise((resolve) => {
      let settled = false;
      const done = (val) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(val);
      };
      const timer = setTimeout(() => {
        done({ ok: false, method: "main-timeout", error: "Timeout 10s chờ MAIN world fill." });
      }, 10_000);
      try {
        chrome.runtime.sendMessage(
          {
            type: "MAIN_WORLD_FILL_PROMPT",
            text,
            inputSelectors: SELECTORS.inputBox,
            stopSelectors: SELECTORS.stopButton
          },
          (res) => {
            if (chrome.runtime.lastError) {
              done({ ok: false, method: "main-msg-err", error: chrome.runtime.lastError.message });
              return;
            }
            done(res || { ok: false, method: "main-empty", error: "Không nhận được phản hồi từ background." });
          }
        );
      } catch (err) {
        done({ ok: false, method: "main-send-err", error: err?.message || String(err) });
      }
    });
  }

  // -------------------------------------------------------------------------
  // Quét & Chọn Top 10 Chat gần nhất + Chat mới
  // -------------------------------------------------------------------------

  function extractChatTitle(node) {
    const titleEl = queryFirst(SELECTORS.chatTitle, node);
    const raw = (titleEl?.innerText || node.innerText || node.textContent || "").trim();
    return raw.split(/\r?\n/)[0].trim() || "Cuộc trò chuyện";
  }

  function extractChatId(node, idx) {
    const href = node.getAttribute("href") || node.querySelector("a")?.getAttribute("href") || "";
    const m = href.match(/\/app\/([^/?#]+)/);
    if (m) return m[1];
    return String(node.getAttribute("data-conversation-id") || `chat-${idx}`).slice(0, 64);
  }

  function isChatActive(node, href) {
    if (node.getAttribute("aria-current") === "page" || node.getAttribute("aria-selected") === "true") {
      return true;
    }
    const cls = String(node.className || "").toLowerCase();
    if (cls.includes("selected") || cls.includes("active")) return true;
    if (href) {
      try {
        const url = new URL(href, window.location.origin);
        if (url.pathname === window.location.pathname && url.pathname !== "/app") return true;
      } catch {
        // Bỏ qua.
      }
    }
    return false;
  }

  const wakeTickListeners = new Set();

  function waitForDomCondition(checkFn, timeoutMs = 2000) {
    const immediate = checkFn();
    if (immediate) return Promise.resolve(immediate);

    return new Promise((resolve) => {
      let done = false;
      const deadline = Date.now() + timeoutMs;

      const finish = (val) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        clearInterval(poll);
        wakeTickListeners.delete(onTick);
        try {
          observer.disconnect();
        } catch {
          // Bỏ qua.
        }
        resolve(val);
      };

      const check = () => {
        const res = checkFn();
        if (res) {
          finish(res);
          return;
        }
        if (Date.now() >= deadline) {
          finish(null);
        }
      };

      const onTick = () => check();
      wakeTickListeners.add(onTick);

      const observer = new MutationObserver(check);
      try {
        observer.observe(document.body || document.documentElement, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ["class", "style", "aria-expanded", "aria-hidden"]
        });
      } catch {
        // Bỏ qua.
      }
      const poll = setInterval(check, 220);
      const timer = setTimeout(() => finish(checkFn() || null), timeoutMs);
    });
  }

  async function ensureSidebarItems() {
    let items = queryAllCombined(SELECTORS.chatItems).filter((n) => document.hidden || isVisible(n));
    if (items.length > 0) return items;

    const toggle = queryFirst(SELECTORS.sidebarToggle, document, { requireVisible: !document.hidden });
    if (toggle) {
      clickElementReliably(toggle);
      const found = await waitForDomCondition(() => {
        const next = queryAllCombined(SELECTORS.chatItems).filter((n) => document.hidden || isVisible(n));
        return next.length > 0 ? next : null;
      }, 1800);
      if (found) return found;
    }
    return queryAllCombined(SELECTORS.chatItems);
  }

  async function scanTopChats() {
    const items = await ensureSidebarItems();
    const chats = [];
    const seen = new Set();
    const isOnNewChatPage = /^\/app\/?$/.test(window.location.pathname || "");

    for (let i = 0; i < items.length && chats.length < 10; i++) {
      const node = items[i];
      const href = node.getAttribute("href") || node.querySelector("a")?.getAttribute("href") || "";
      const title = extractChatTitle(node);
      const id = extractChatId(node, i);
      const key = `${id}::${title}`;
      if (seen.has(key)) continue;
      seen.add(key);

      chats.push({
        index: chats.length,
        id,
        title,
        href,
        active: isOnNewChatPage ? false : isChatActive(node, href)
      });
    }

    const active = isOnNewChatPage ? null : chats.find((c) => c.active) || null;
    sendRuntime({
      type: "CHATS_LIST",
      chats,
      activeChatId: isOnNewChatPage ? "new-chat" : active?.id || null,
      activeTitle: isOnNewChatPage ? "Cuộc trò chuyện mới" : active?.title || ""
    });
    return chats;
  }

  async function selectChat(target) {
    const items = await ensureSidebarItems();
    if (items.length === 0) {
      sendRuntime({ type: "CHAT_SELECTED", ok: false, error: "Không thấy danh sách chat." });
      return;
    }

    let matched = null;
    let title = "";
    let id = "";
    for (let i = 0; i < items.length && i < 20; i++) {
      const node = items[i];
      const href = node.getAttribute("href") || node.querySelector("a")?.getAttribute("href") || "";
      const nid = extractChatId(node, i);
      const ntitle = extractChatTitle(node);
      if (
        (target.href && href && href === target.href) ||
        (target.chatId && nid === target.chatId) ||
        (target.title && ntitle === target.title)
      ) {
        matched = node;
        title = ntitle;
        id = nid;
        break;
      }
    }
    if (!matched && typeof target.index === "number" && items[target.index]) {
      matched = items[target.index];
      title = extractChatTitle(matched);
      id = extractChatId(matched, target.index);
    }
    if (!matched) {
      sendRuntime({ type: "CHAT_SELECTED", ok: false, error: "Không tìm thấy đoạn chat tương ứng." });
      return;
    }

    matched.scrollIntoView({ behavior: "smooth", block: "center" });
    await sleep(160);
    const clickTarget = matched.matches("a, button")
      ? matched
      : matched.querySelector("a, button") || matched;
    clickTarget.click();
    await sleep(600);

    sendRuntime({ type: "CHAT_SELECTED", ok: true, chatId: id, title, isNew: false });
    await scanTopChats();
  }

  async function triggerNewChat() {
    let btn =
      queryFirst(SELECTORS.newChatButton, document, { requireVisible: !document.hidden }) ||
      queryFirst(SELECTORS.newChatButton, document, { requireVisible: false });
    if (!btn) {
      await ensureSidebarItems();
      btn =
        queryFirst(SELECTORS.newChatButton, document, { requireVisible: !document.hidden }) ||
        queryFirst(SELECTORS.newChatButton, document, { requireVisible: false });
    }
    if (!btn) {
      sendRuntime({ type: "CHAT_SELECTED", ok: false, error: "Không tìm thấy nút New Chat." });
      return;
    }
    clickElementReliably(btn);
    await waitForDomCondition(() => (/^\/app\/?$/.test(window.location.pathname || "") ? true : null), 1200);
    await sleep(300);
    sendRuntime({
      type: "CHAT_SELECTED",
      ok: true,
      chatId: "new-chat",
      title: "Cuộc trò chuyện mới",
      isNew: true
    });
    await scanTopChats();
  }

  // -------------------------------------------------------------------------
  // Quét & Đổi Model trên Gemini Web
  // -------------------------------------------------------------------------

  function extractReadableParts(el) {
    const clone = el.cloneNode(true);
    clone.querySelectorAll("mat-icon, svg, .cdk-visually-hidden, .sr-only").forEach((n) => n.remove());
    const parts = [];
    const walker = document.createTreeWalker(clone, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const t = String(node.nodeValue || "").replace(/\s+/g, " ").trim();
      if (t) parts.push(t);
    }
    return parts;
  }

  function isUploadOrUnrelatedMenuItem(text) {
    return /\b(upload\s*files?|add\s*from\s*drive|import\s*code|google\s*drive|photos|camera|record|microphone|tải\s*tệp|thêm\s*từ\s*drive|nhập\s*mã|máy\s*ảnh|thư\s*viện\s*ảnh)\b/i.test(
      String(text || "")
    );
  }

  function isLikelyModelNodeList(nodes) {
    if (!nodes || nodes.length === 0) return false;
    let modelHints = 0;
    for (const el of nodes) {
      const testId = String(el.getAttribute?.("data-test-id") || "").toLowerCase();
      if (testId.includes("bard-mode-option")) return true;
      const txt = extractReadableParts(el).join(" ");
      if (
        /\b(auto|hydrogen|neon|carbon|helium|flash|pro|ultra|thinking\s*level|everyday\s*help|deeper\s*analysis|code\s*&\s*complex|mức\s*suy\s*luận|suy\s*luận)\b/i.test(
          txt
        )
      ) {
        modelHints++;
      }
    }
    return modelHints >= 1;
  }

  function findModelSwitcherButton() {
    const candidates = [];
    const seen = new Set();
    for (const sel of SELECTORS.modelSwitcherButton) {
      let nodes = [];
      try {
        nodes = [...document.querySelectorAll(sel)];
      } catch {
        continue;
      }
      for (const n of nodes) {
        if (seen.has(n)) continue;
        seen.add(n);
        const aria = String(n.getAttribute?.("aria-label") || "");
        // Loại bỏ nút + / Upload / Attach / Menu chính
        if (/\b(upload|attach|add\s*file|drive|plus|tools?|main\s*menu|tải\s*tệp|đính\s*kèm|công\s*cụ|menu\s*chính)\b/i.test(aria)) {
          continue;
        }
        candidates.push(n);
      }
    }
    if (candidates.length === 0) {
      // Fallback: quét nút hiển thị tên model trực tiếp (VD: "Neon High", "4 Hydrogen", "4 Carbon")
      for (const n of document.querySelectorAll("button")) {
        const aria = String(n.getAttribute?.("aria-label") || "");
        if (/\b(upload|attach|add\s*file|drive|plus|tools?|main\s*menu|tải\s*tệp|đính\s*kèm|công\s*cụ|menu\s*chính)\b/i.test(aria)) {
          continue;
        }
        const txt = extractReadableParts(n).join(" ").trim();
        if (!txt || txt.length > 36) continue;
        if (/\b(hydrogen|neon|carbon|helium)\b/i.test(txt)) {
          candidates.push(n);
        }
      }
    }
    if (candidates.length === 0) return null;
    const score = (n) => {
      let s = 0;
      if (document.hidden || isVisible(n)) s += 5;
      const tid = String(n.getAttribute?.("data-test-id") || "").toLowerCase();
      if (tid.includes("bard-mode")) s += 30;
      if (n.closest?.("bard-mode-switcher")) s += 25;
      const txt = extractReadableParts(n).join(" ");
      if (/\b(auto|hydrogen|neon|carbon|helium|flash|pro|ultra|low|medium|high|extra\s*high|gemini)\b/i.test(txt)) {
        s += 20;
      }
      return s;
    };
    candidates.sort((a, b) => score(b) - score(a));
    return candidates[0];
  }

  function getCurrentModelName() {
    const btn = findModelSwitcherButton();
    if (!btn) return "";
    const parts = extractReadableParts(btn);
    if (parts.length > 0) return parts.join(" ");
    const clone = btn.cloneNode(true);
    clone.querySelectorAll("mat-icon, svg, .cdk-visually-hidden, .sr-only").forEach((n) => n.remove());
    return (clone.innerText || clone.textContent || "").replace(/\s+/g, " ").trim();
  }

  function syncCurrentModel() {
    const currentModel = getCurrentModelName();
    if (currentModel) {
      sendRuntime({ type: "CURRENT_MODEL", currentModel });
    }
    return currentModel;
  }

  function closeOverlayMenu(btn) {
    const backdrop = document.querySelector(".cdk-overlay-backdrop");
    if (backdrop) {
      backdrop.click();
      return;
    }
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, bubbles: true })
    );
    if (btn && document.querySelector('.cdk-overlay-container .cdk-overlay-pane, [role="menu"], [role="listbox"]')) {
      btn.click();
    }
  }

  function detectOptionLocked(node, fullText) {
    const cls = String(node.className || "").toLowerCase();
    const isDisabledAttr =
      node.disabled === true ||
      node.getAttribute("aria-disabled") === "true" ||
      node.hasAttribute("disabled") ||
      cls.includes("disabled") ||
      cls.includes("locked") ||
      cls.includes("unavailable");

    const hasLockIcon = Boolean(
      node.querySelector(
        'mat-icon[fonticon="lock"], mat-icon[fonticon="lock_outline"], mat-icon[data-mat-icon-name="lock"], mat-icon[data-mat-icon-name="lock_outline"], mat-icon[fonticon="workspace_premium"], [aria-label*="lock" i]'
      )
    );

    const style = window.getComputedStyle ? window.getComputedStyle(node) : null;
    const isPointerBlocked = style && style.pointerEvents === "none";

    const lower = String(fullText || "").toLowerCase();
    const hasUpgradeHint =
      /\b(upgrade|locked|unavailable|limit reached|out of uses)\b/i.test(lower) ||
      /(nâng cấp|đã khóa|hết lượt|không khả dụng)/i.test(lower);

    const locked = Boolean(isDisabledAttr || hasLockIcon || isPointerBlocked || hasUpgradeHint);
    let lockReason = "";
    if (locked) {
      if (hasUpgradeHint) lockReason = "Cần nâng cấp hoặc đã hết lượt trên Gemini Web";
      else if (hasLockIcon) lockReason = "Model đang bị khóa trên tài khoản Gemini Web";
      else lockReason = "Model đang bị vô hiệu hóa trên Gemini Web";
    }
    return { locked, lockReason };
  }

  function detectThinkingLevelFromLabel(label) {
    const raw = String(label || "");
    if (/\b(?:extra[\s-]*high|xhigh)\b/i.test(raw)) return "Extra High";
    const m = raw.match(/\b(low|medium|high|off|minimal|max)\b/i);
    return m ? m[1][0].toUpperCase() + m[1].slice(1).toLowerCase() : "";
  }

  function resolveTimeoutsForModel(label = getCurrentModelName()) {
    const raw = String(label || "").trim();
    const lower = raw.toLowerCase();
    const thinkingLevel = detectThinkingLevelFromLabel(raw);

    let modelTier = "standard";
    let firstResponseMs = FIRST_RESPONSE_TIMEOUT_MS; // 90s (Hydrogen / Auto / Everyday help)
    let stallWatchdogMs = STALL_WATCHDOG_MS;         // 150s
    let generationTimeoutMs = GENERATION_TIMEOUT_MS; // 15m

    if (/\b(carbon|code\s*&\s*complex|pro|ultra|deep\s*think)\b/i.test(lower)) {
      modelTier = "carbon";
      firstResponseMs = 180_000;
      stallWatchdogMs = 300_000;
      generationTimeoutMs = 30 * 60_000;
    } else if (/\b(neon|deeper\s*analysis|helium|thinking)\b/i.test(lower)) {
      modelTier = "neon";
      firstResponseMs = 150_000;
      stallWatchdogMs = 240_000;
      generationTimeoutMs = 25 * 60_000;
    }

    if (thinkingLevel === "Extra High" || thinkingLevel === "Max") {
      firstResponseMs += 90_000;
      stallWatchdogMs += 150_000;
      generationTimeoutMs += 10 * 60_000;
    } else if (thinkingLevel === "High") {
      firstResponseMs += 60_000;
      stallWatchdogMs += 90_000;
      generationTimeoutMs += 5 * 60_000;
    }

    return {
      label: raw || "Gemini",
      modelTier,
      thinkingLevel,
      firstResponseMs,
      stallWatchdogMs,
      generationTimeoutMs
    };
  }

  function parseModelNode(node, idx) {
    const parts = extractReadableParts(node);
    const name = parts[0] || `Model ${idx + 1}`;
    const description = parts.slice(1).join(" · ");
    const fullText = parts.join(" ");
    const testId = node.getAttribute("data-test-id") || "";
    const selected =
      node.getAttribute("aria-checked") === "true" ||
      node.getAttribute("aria-selected") === "true" ||
      node.getAttribute("aria-current") === "true" ||
      String(node.className || "").toLowerCase().includes("selected") ||
      String(node.className || "").toLowerCase().includes("active") ||
      Boolean(
        node.querySelector(
          'mat-icon[fonticon="check"], mat-icon[data-mat-icon-name="check"], mat-icon[fonticon="check_circle"], .selected-icon'
        )
      );
    const { locked, lockReason } = detectOptionLocked(node, fullText);
    const isThinkingTrigger = /thinking\s*level|mức\s*suy\s*luận/i.test(fullText);
    return { index: idx, name, description, testId, selected, locked, lockReason, isThinkingTrigger };
  }

  function queryDeepAll(root, selector) {
    const results = [];
    const visit = (node) => {
      if (!node || !node.querySelectorAll) return;
      try {
        results.push(...node.querySelectorAll(selector));
      } catch {
        // Bỏ qua.
      }
      try {
        for (const el of node.querySelectorAll("*")) {
          if (el.shadowRoot) visit(el.shadowRoot);
        }
      } catch {
        // Bỏ qua.
      }
    };
    visit(root);
    return results;
  }

  function collectOverlayModelNodes(preExistingPanes = new Set(), triggerBtn = null) {
    // Giữ lại CẢ mục bị khóa/disabled để báo trạng thái locked về IDE, nhưng loại menu Upload/Drive!
    const matched = queryAllCombined(SELECTORS.modelOptions).filter((n) => {
      if (triggerBtn && (n === triggerBtn || n.contains(triggerBtn))) return false;
      const parts = extractReadableParts(n);
      const txt = parts.join(" ").trim();
      if (!txt || isUploadOrUnrelatedMenuItem(txt)) return false;
      return document.hidden || isVisible(n);
    });
    if (matched.length > 0 && isLikelyModelNodeList(matched)) return matched;

    // Fallback thông minh: quét toàn bộ nút/mục trong overlay/menu vừa mở (kể cả Shadow DOM và mục bị khóa)
    const panes = [
      ...document.querySelectorAll(
        '.cdk-overlay-container .cdk-overlay-pane, .mat-mdc-menu-panel, [role="menu"], [role="listbox"], mat-bottom-sheet-container, bard-mode-switcher-menu, .bard-mode-list-container'
      )
    ];
    const candidatePanes = panes.filter((p) => !preExistingPanes.has(p));
    const searchPanes = candidatePanes.length > 0 ? candidatePanes : panes.slice(-2);

    const out = [];
    const seenText = new Set();
    for (const pane of searchPanes) {
      if (!document.hidden && !isVisible(pane)) continue;
      const paneItems = [];
      const items = queryDeepAll(
        pane,
        'button, [role="menuitem"], [role="menuitemradio"], [role="option"], mat-list-item, .mat-mdc-list-item, [tabindex="0"]'
      );
      for (const el of items) {
        if (triggerBtn && (el === triggerBtn || el.contains(triggerBtn))) continue;
        if (!document.hidden && !isVisible(el)) continue;
        const parts = extractReadableParts(el);
        const txt = parts.join(" ").trim();
        if (!txt || txt.length > 180 || isUploadOrUnrelatedMenuItem(txt)) continue;
        if (seenText.has(txt)) continue;
        seenText.add(txt);
        paneItems.push(el);
      }
      if (paneItems.length > 0 && isLikelyModelNodeList(paneItems)) {
        out.push(...paneItems);
      }
    }
    return out;
  }

  function clickElementReliably(el) {
    try {
      el.focus?.();
      el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true }));
      el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
      el.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, cancelable: true }));
      el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true }));
    } catch {
      // Fallback sang click() chuẩn.
    }
    el.click();
  }

  async function openModelOverlay() {
    const btn = findModelSwitcherButton();
    if (!btn) return { btn: null, options: [] };

    let options = collectOverlayModelNodes(new Set(), btn);
    if (options.length > 0 && isLikelyModelNodeList(options)) {
      return { btn, options };
    }

    // Nếu đang có menu khác mở sẵn (VD: Upload files / Add from Drive) thì đóng trước khi bấm nút Model
    if (document.querySelector('.cdk-overlay-container .cdk-overlay-pane, [role="menu"], [role="listbox"]')) {
      closeOverlayMenu(null);
      await sleep(120);
    }

    const preExistingPanes = new Set(
      document.querySelectorAll(
        '.cdk-overlay-container .cdk-overlay-pane, .mat-mdc-menu-panel, [role="menu"], [role="listbox"], mat-bottom-sheet-container, bard-mode-switcher-menu, .bard-mode-list-container'
      )
    );

    clickElementReliably(btn);
    const found = await waitForDomCondition(() => {
      const next = collectOverlayModelNodes(preExistingPanes, btn);
      return next.length > 0 ? next : null;
    }, 2400);
    options = found || [];
    return { btn, options };
  }

  async function scanModels() {
    const currentModel = getCurrentModelName();
    const currentThinking = detectThinkingLevelFromLabel(currentModel);
    const { btn, options } = await openModelOverlay();
    if (!btn) {
      sendRuntime({
        type: "MODELS_LIST",
        currentModel,
        models: [],
        scanned: false,
        thinkingLevel: { available: false, current: currentThinking, locked: false },
        error: "Không tìm thấy nút chọn Model trên Gemini Web."
      });
      return;
    }
    if (options.length === 0) {
      const btnText = extractReadableParts(btn).join(" ").trim();
      const btnTid = btn.getAttribute?.("data-test-id") || "";
      emitBridgeLog("warn", `SCAN_MODELS không thấy mục model sau khi bấm nút "${btnText}" (testId="${btnTid}").`);
      closeOverlayMenu(btn);
      sendRuntime({
        type: "MODELS_LIST",
        currentModel,
        models: [],
        scanned: false,
        thinkingLevel: { available: Boolean(currentThinking), current: currentThinking, locked: false },
        error: `Chưa mở được menu model (nút "${btnText || currentModel || "Gemini"}"). Hãy thử mở tab Gemini Web rồi bấm ↻.`
      });
      return;
    }
    const parsedAll = options.map((n, i) => parseModelNode(n, i));
    const thinkingNode = parsedAll.find((m) => m.isThinkingTrigger) || null;
    const models = parsedAll
      .filter((m) => !m.isThinkingTrigger)
      .map((m, idx) => ({
        index: idx,
        domIndex: m.index,
        name: m.name,
        description: m.description,
        testId: m.testId,
        selected: m.selected,
        locked: m.locked,
        lockReason: m.lockReason
      }));

    closeOverlayMenu(btn);
    const active = models.find((m) => m.selected);
    emitBridgeLog("success", `SCAN_MODELS: tìm thấy ${models.length} model (current="${currentModel || active?.name || ""}", thinking=${Boolean(thinkingNode)}).`);
    sendRuntime({
      type: "MODELS_LIST",
      currentModel: currentModel || active?.description || active?.name || models[0]?.name || "",
      models,
      scanned: true,
      thinkingLevel: {
        available: Boolean(thinkingNode),
        current: currentThinking,
        locked: Boolean(thinkingNode?.locked)
      }
    });
  }

  function modelOptionMatchesTarget(m, target) {
    if (target.testId && m.testId && m.testId === target.testId) return true;
    const hay = `${m.name} ${m.description}`.toLowerCase();
    const candidates = [
      target.modelName,
      target.subtitle,
      ...(Array.isArray(target.aliases) ? target.aliases : [])
    ]
      .map((s) => String(s || "").trim().toLowerCase())
      .filter(Boolean);
    for (const c of candidates) {
      if (m.name.toLowerCase() === c || m.description.toLowerCase() === c || hay.includes(c)) {
        return true;
      }
    }
    return false;
  }

  async function selectModel(target) {
    const { btn, options } = await openModelOverlay();
    if (!btn || options.length === 0) {
      sendRuntime({ type: "MODEL_SELECTED", ok: false, error: "Không mở được menu Model trên Gemini Web." });
      return;
    }
    let picked = null;
    let meta = null;
    for (let i = 0; i < options.length; i++) {
      const m = parseModelNode(options[i], i);
      if (m.isThinkingTrigger) continue;
      if (modelOptionMatchesTarget(m, target)) {
        picked = options[i];
        meta = m;
        break;
      }
    }
    if (!picked && typeof target.index === "number") {
      const nonThinking = options
        .map((node, i) => ({ node, meta: parseModelNode(node, i) }))
        .filter((x) => !x.meta.isThinkingTrigger);
      if (nonThinking[target.index]) {
        picked = nonThinking[target.index].node;
        meta = nonThinking[target.index].meta;
      }
    }
    if (!picked || !meta) {
      closeOverlayMenu(btn);
      sendRuntime({
        type: "MODEL_SELECTED",
        ok: false,
        locked: true,
        error: `Model "${target.modelName || target.subtitle || target.testId}" không khả dụng trên tài khoản Gemini Web hiện tại.`
      });
      scanModels().catch(() => {});
      return;
    }
    if (meta.locked) {
      closeOverlayMenu(btn);
      sendRuntime({
        type: "MODEL_SELECTED",
        ok: false,
        locked: true,
        error: `Model "${meta.name}" đang bị khóa (${meta.lockReason || "không khả dụng"}).`
      });
      scanModels().catch(() => {});
      return;
    }

    clickElementReliably(picked);
    await sleep(450);
    const updatedLabel = getCurrentModelName() || meta.description || meta.name;
    sendRuntime({
      type: "MODEL_SELECTED",
      ok: true,
      modelName: meta.name,
      currentModel: updatedLabel,
      thinkingLevel: detectThinkingLevelFromLabel(updatedLabel)
    });
    scanModels().catch(() => {});
  }

  async function selectThinkingLevel(levelName) {
    const wanted = String(levelName || "").trim().toLowerCase();
    if (!wanted) return;
    const { btn, options } = await openModelOverlay();
    if (!btn || options.length === 0) {
      sendRuntime({ type: "MODEL_SELECTED", ok: false, error: "Không mở được menu Thinking level." });
      return;
    }
    const triggerIdx = options.findIndex((n, i) => parseModelNode(n, i).isThinkingTrigger);
    if (triggerIdx < 0) {
      closeOverlayMenu(btn);
      sendRuntime({ type: "MODEL_SELECTED", ok: false, error: "Model hiện tại không hỗ trợ Thinking level." });
      return;
    }
    const triggerEl = options[triggerIdx];
    const triggerMeta = parseModelNode(triggerEl, triggerIdx);
    if (triggerMeta.locked) {
      closeOverlayMenu(btn);
      sendRuntime({ type: "MODEL_SELECTED", ok: false, error: "Thinking level đang bị khóa với model hiện tại." });
      return;
    }

    const existingPanes = new Set(document.querySelectorAll(".cdk-overlay-container .cdk-overlay-pane"));
    triggerEl.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
    clickElementReliably(triggerEl);

    const subOptions = await waitForDomCondition(() => {
      const allPanes = [...document.querySelectorAll(".cdk-overlay-container .cdk-overlay-pane, [role='menu']")];
      const newPanes = allPanes.filter((p) => !existingPanes.has(p));
      const items = [];
      for (const pane of newPanes) {
        for (const el of queryDeepAll(pane, 'button, [role="menuitem"], [role="menuitemradio"], [role="option"]')) {
          const txt = extractReadableParts(el).join(" ").trim();
          if (txt) items.push({ el, txt });
        }
      }
      return items.length > 0 ? items : null;
    }, 1800);

    if (!subOptions) {
      closeOverlayMenu(btn);
      sendRuntime({ type: "MODEL_SELECTED", ok: false, error: "Không mở được menu con Thinking level." });
      return;
    }

    const exactMatch = subOptions.find((x) => x.txt.toLowerCase() === wanted);
    const match =
      exactMatch ||
      subOptions.find((x) => {
        const lower = x.txt.toLowerCase();
        if (wanted === "high" && /\bextra[\s-]*high\b/i.test(lower)) return false;
        return lower.includes(wanted);
      });
    if (!match) {
      closeOverlayMenu(btn);
      sendRuntime({ type: "MODEL_SELECTED", ok: false, error: `Không thấy mức Thinking "${levelName}".` });
      return;
    }
    clickElementReliably(match.el);
    await sleep(400);
    const updatedLabel = getCurrentModelName();
    sendRuntime({
      type: "MODEL_SELECTED",
      ok: true,
      modelName: updatedLabel,
      currentModel: updatedLabel,
      thinkingLevel: detectThinkingLevelFromLabel(updatedLabel) || levelName
    });
  }

  // -------------------------------------------------------------------------
  // Bơm Prompt Thông minh & Upload File/Ảnh Đính kèm (>12.000 ký tự / PNG)
  // -------------------------------------------------------------------------

  function dataUrlToFile(dataUrl, filename = "snapshot.png") {
    const parts = String(dataUrl || "").split(",");
    if (parts.length < 2) return null;
    const mimeMatch = parts[0].match(/:(.*?);/);
    const mime = mimeMatch ? mimeMatch[1] : "image/png";
    const binary = atob(parts[1]);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return new File([bytes], filename, { type: mime });
  }

  async function attachFilesToComposer(inputBox, files) {
    if (!files || files.length === 0) return false;
    const dt = new DataTransfer();
    for (const f of files) {
      if (f) dt.items.add(f);
    }
    if (dt.files.length === 0) return false;

    try {
      inputBox.focus();
      inputBox.dispatchEvent(
        new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: dt })
      );
      await sleep(550);
    } catch {
      // Thử phương án input[type="file"]
    }

    const fileInput = queryFirst(SELECTORS.fileInput, document);
    if (fileInput) {
      try {
        const dt2 = new DataTransfer();
        for (const f of files) {
          if (f) dt2.items.add(f);
        }
        fileInput.files = dt2.files;
        fileInput.dispatchEvent(new Event("change", { bubbles: true }));
        await sleep(550);
      } catch {
        // Bỏ qua.
      }
    }
    return true;
  }

  function readEditorText(inputBox) {
    if (!inputBox) return "";
    if (inputBox.tagName === "TEXTAREA" || inputBox.tagName === "INPUT") {
      return String(inputBox.value || "").replace(/\r\n?/g, "\n");
    }
    return String(inputBox.innerText || inputBox.textContent || "")
      .replace(/\u200B/g, "")
      .replace(/\r\n?/g, "\n");
  }

  function isEditorTextComplete(inputBox, expectedText) {
    const expected = String(expectedText ?? "").replace(/\r\n?/g, "\n").trim();
    if (!expected) return true;
    const actual = readEditorText(inputBox).trim();
    if (!actual) return false;

    const compactExpected = expected.replace(/\s+/g, "");
    const compactActual = actual.replace(/\s+/g, "");
    if (!compactExpected) return true;
    if (compactActual.length < Math.floor(compactExpected.length * 0.92)) return false;

    const head = compactExpected.slice(0, Math.min(24, compactExpected.length));
    const tail = compactExpected.slice(-Math.min(24, compactExpected.length));
    return compactActual.includes(head) && compactActual.includes(tail);
  }

  function placeCaretInEditor(inputBox) {
    inputBox.focus();
    const selection = window.getSelection();
    if (!selection) return;
    const range = document.createRange();
    const p = inputBox.querySelector("p");
    if (p) {
      range.setStart(p, 0);
      range.collapse(true);
    } else {
      range.selectNodeContents(inputBox);
      range.collapse(true);
    }
    selection.removeAllRanges();
    selection.addRange(range);
  }

  function clearContentEditable(inputBox) {
    inputBox.focus();
    if (readEditorText(inputBox).trim().length === 0) {
      placeCaretInEditor(inputBox);
      return;
    }
    try {
      const selection = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(inputBox);
      selection.removeAllRanges();
      selection.addRange(range);
      document.execCommand("delete", false);
    } catch {
      // Bỏ qua.
    }
    if (readEditorText(inputBox).trim().length > 0) {
      inputBox.innerHTML = "";
      inputBox.dispatchEvent(new Event("input", { bubbles: true }));
    }
    placeCaretInEditor(inputBox);
  }

  async function tryPastePlainText(inputBox, normalized, prevCount) {
    try {
      clearContentEditable(inputBox);
      await sleep(50);
      const dt = new DataTransfer();
      dt.setData("text/plain", normalized);
      const pasteEvent = new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        clipboardData: dt
      });
      inputBox.dispatchEvent(pasteEvent);
      await sleep(220);

      if (isGenerating() || getResponseNodes().length > prevCount) {
        return { ok: false, prematurelySubmitted: true, method: "paste" };
      }
      const complete = isEditorTextComplete(inputBox, normalized);
      return {
        ok: complete,
        prematurelySubmitted: false,
        method: "paste",
        trustedSync: complete,
        actualLen: readEditorText(inputBox).trim().length
      };
    } catch (err) {
      return {
        ok: false,
        prematurelySubmitted: false,
        method: "paste",
        actualLen: 0,
        error: err?.message || String(err)
      };
    }
  }

  async function tryInsertLineByLine(inputBox, normalized, prevCount, breakMode = "paragraph") {
    clearContentEditable(inputBox);
    await sleep(50);
    const lines = normalized.split("\n");
    let sawTextInEditor = false;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (line.length > 0) {
        document.execCommand("insertText", false, line);
      }
      if (readEditorText(inputBox).trim().length > 0) {
        sawTextInEditor = true;
      }
      if (i < lines.length - 1) {
        if (breakMode === "lineBreak") {
          document.execCommand("insertLineBreak", false);
        } else {
          const okPara = document.execCommand("insertParagraph", false);
          if (!okPara) document.execCommand("insertLineBreak", false);
        }
      }

      if (i === 0 || (i + 1) % 20 === 0) {
        await sleep(15);
        if (
          isGenerating() ||
          getResponseNodes().length > prevCount ||
          (sawTextInEditor && readEditorText(inputBox).trim().length === 0)
        ) {
          return { ok: false, prematurelySubmitted: true, method: `line-${breakMode}` };
        }
      }
    }

    await sleep(180);
    if (isGenerating() || getResponseNodes().length > prevCount) {
      return { ok: false, prematurelySubmitted: true, method: `line-${breakMode}` };
    }
    const complete = isEditorTextComplete(inputBox, normalized);
    return {
      ok: complete,
      prematurelySubmitted: false,
      method: `line-${breakMode}`,
      trustedSync: complete,
      actualLen: readEditorText(inputBox).trim().length
    };
  }

  async function fillInputTextSafe(inputBox, text, { prevCount = getResponseNodes().length } = {}) {
    const normalized = String(text ?? "").replace(/\r\n?/g, "\n");
    const expectedLen = normalized.trim().length;
    inputBox.focus();

    if (inputBox.tagName === "TEXTAREA" || inputBox.tagName === "INPUT") {
      const nativeSetter = Object.getOwnPropertyDescriptor(
        window.HTMLTextAreaElement.prototype,
        "value"
      )?.set;
      if (nativeSetter && inputBox.tagName === "TEXTAREA") {
        nativeSetter.call(inputBox, normalized);
      } else {
        inputBox.value = normalized;
      }
      inputBox.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
      inputBox.dispatchEvent(new Event("change", { bubbles: true }));
      await sleep(300);
      return {
        ok: isEditorTextComplete(inputBox, normalized),
        prematurelySubmitted: false,
        method: "textarea",
        trustedSync: true
      };
    }

    const attempts = [];

    // 1. Ưu tiên điền trong MAIN world (API Quill trực tiếp hoặc ClipboardEvent text/plain không qua biên Isolated World)
    const mainRes = await requestMainWorldFill(normalized);
    if (mainRes.detail) attempts.push(mainRes.detail);
    else attempts.push(`${mainRes.method || "main"}:${mainRes.actualLen ?? 0}/${expectedLen}${mainRes.error ? `(${mainRes.error})` : ""}`);

    if (mainRes.prematurelySubmitted || isGenerating() || getResponseNodes().length > prevCount) {
      emitBridgeLog("warn", `Phát hiện tự gửi sớm ở ${mainRes.method || "main-world"} (${attempts.join(", ")})`);
      return { ok: false, prematurelySubmitted: true, method: mainRes.method || "main-world", detail: attempts.join(", ") };
    }
    if (mainRes.ok) {
      await sleep(60);
      if (isEditorTextComplete(inputBox, normalized)) {
        emitBridgeLog(
          "success",
          `Đã nhập đủ prompt bằng ${mainRes.method} (len=${mainRes.actualLen}/${expectedLen}, quill=${Boolean(mainRes.quillFound)}, pastePrevented=${Boolean(mainRes.pastePrevented)})`
        );
        return { ...mainRes, trustedSync: true };
      }
      attempts.push(`main-verify-mismatch:${readEditorText(inputBox).trim().length}/${expectedLen}`);
    }

    // 2. Nếu executeScript MAIN world lỗi/không khả dụng, thử ClipboardEvent("paste") ở Isolated World
    if (mainRes.error) {
      const pasteRes = await tryPastePlainText(inputBox, normalized, prevCount);
      attempts.push(`${pasteRes.method}:${pasteRes.actualLen ?? 0}/${expectedLen}`);
      if (pasteRes.prematurelySubmitted || pasteRes.ok) {
        emitBridgeLog(
          pasteRes.ok ? "success" : "warn",
          `Nhập prompt bằng ${pasteRes.method} (ok=${pasteRes.ok}, len=${pasteRes.actualLen}/${expectedLen})`
        );
        return pasteRes;
      }
    }

    // 3. Dự phòng an toàn: chèn từng dòng bằng insertLineBreak (<br>) — KHÔNG dùng insertParagraph vì dễ kích hoạt phím Enter gửi sớm trên Gemini Web!
    const lbRes = await tryInsertLineByLine(inputBox, normalized, prevCount, "lineBreak");
    attempts.push(`${lbRes.method}:${lbRes.actualLen ?? 0}/${expectedLen}`);
    if (lbRes.prematurelySubmitted || lbRes.ok) {
      emitBridgeLog(
        lbRes.ok ? "success" : "warn",
        `Nhập prompt bằng ${lbRes.method} (ok=${lbRes.ok}, len=${lbRes.actualLen}/${expectedLen})`
      );
      return lbRes;
    }

    // Không ghi raw innerHTML nữa để tránh lệch Delta Quill (nguyên nhân gửi mỗi dòng 1).
    clearContentEditable(inputBox);
    const diag = `${attempts.join(" | ")} | quill=${Boolean(mainRes.quillFound)} | el=${inputBox.tagName}.${String(inputBox.className || "").trim().slice(0, 40)}`;
    emitBridgeLog("error", `Chặn gửi prompt do không điền đủ nội dung: ${diag}`);
    return {
      ok: false,
      prematurelySubmitted: false,
      method: "none",
      trustedSync: false,
      detail: diag
    };
  }

  function findEnabledSendButton() {
    let fallbackHidden = null;
    for (const sel of SELECTORS.sendButton) {
      try {
        const btns = [...document.querySelectorAll(sel)];
        for (const b of btns) {
          if (b.disabled || b.getAttribute("aria-disabled") === "true") continue;
          if (isVisible(b)) return b;
          const style = window.getComputedStyle(b);
          if (!fallbackHidden && style.display !== "none" && style.visibility !== "hidden") {
            fallbackHidden = b;
          }
        }
      } catch {
        // Bỏ qua selector không hỗ trợ.
      }
    }
    return fallbackHidden;
  }

  function pressEnter(inputBox) {
    for (const type of ["keydown", "keypress", "keyup"]) {
      inputBox.dispatchEvent(
        new KeyboardEvent(type, {
          key: "Enter",
          code: "Enter",
          keyCode: 13,
          which: 13,
          bubbles: true,
          cancelable: true
        })
      );
    }
  }

  // -------------------------------------------------------------------------
  // Trích xuất Code Bảo toàn 100% Thụt lề (pre > code textContent) + Watchdog
  // -------------------------------------------------------------------------

  function isGenerating() {
    return Boolean(queryFirst(SELECTORS.stopButton, document, { requireVisible: true }));
  }

  function getResponseNodes() {
    return queryAllCombined(SELECTORS.responseNodes);
  }

  let lastQuotaBannerWarnAt = 0;
  function detectQuotaLimitBanner() {
    const candidates = document.querySelectorAll(
      '[class*="limit"], [class*="quota"], [class*="upsell"], [class*="banner"], .input-area-container, form'
    );
    for (const el of candidates) {
      if (!isVisible(el)) continue;
      const txt = String(el.innerText || "").trim();
      if (txt.length > 0 && txt.length < 220 && /limit\s+reached|resets?\s+\d{1,2}:\d{2}|đã\s+đạt\s+giới\s+hạn/i.test(txt)) {
        return txt.replace(/\s+/g, " ").slice(0, 140);
      }
    }
    return null;
  }

  function detectWebErrorToast() {
    const toastNodes = queryAllCombined(SELECTORS.errorToasts).filter(isVisible);
    for (const node of toastNodes) {
      const txt = (node.innerText || node.textContent || "").trim();
      if (!txt) continue;
      if (WEB_ERROR_PATTERNS.some((re) => re.test(txt))) {
        return txt.slice(0, 260);
      }
    }
    return null;
  }

  function serializeReadableDomText(root) {
    if (!root) return "";
    const BLOCK_TAGS = new Set(["P", "H1", "H2", "H3", "H4", "H5", "H6", "BLOCKQUOTE", "TR", "HR"]);
    const LINE_TAGS = new Set(["DIV", "SECTION", "ARTICLE", "HEADER", "FOOTER", "UL", "OL", "TABLE"]);
    let out = "";

    const walk = (node) => {
      if (!node) return;
      if (node.nodeType === 3) {
        out += node.nodeValue || "";
        return;
      }
      if (node.nodeType !== 1) return;
      const tag = String(node.tagName || "").toUpperCase();
      if (tag === "BR") {
        out += "\n";
        return;
      }
      if (tag === "LI") {
        if (out && !out.endsWith("\n")) out += "\n";
        out += "- ";
        for (const ch of node.childNodes) walk(ch);
        if (!out.endsWith("\n")) out += "\n";
        return;
      }
      const isBlock = BLOCK_TAGS.has(tag);
      const isLine = LINE_TAGS.has(tag);
      if (isBlock && out && !out.endsWith("\n\n")) {
        out += out.endsWith("\n") ? "\n" : "\n\n";
      } else if (isLine && out && !out.endsWith("\n")) {
        out += "\n";
      }
      for (const ch of node.childNodes) walk(ch);
      if (isBlock && out && !out.endsWith("\n\n")) {
        out += out.endsWith("\n") ? "\n" : "\n\n";
      } else if (isLine && out && !out.endsWith("\n")) {
        out += "\n";
      }
    };

    walk(root);
    return out.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  }

  function extractThoughtsText() {
    const nodes = getResponseNodes();
    if (nodes.length === 0) return "";
    const latest = nodes[nodes.length - 1];
    const parts = [];
    const seen = new Set();

    for (const sel of SELECTORS.thoughtsNodes) {
      let found = [];
      try {
        found = [...latest.querySelectorAll(sel)];
      } catch {
        continue;
      }
      for (const node of found) {
        if (seen.has(node)) continue;
        // Bỏ qua node con nằm lồng bên trong một thought node đã lấy rồi
        let nested = false;
        for (const prev of seen) {
          if (prev.contains(node)) {
            nested = true;
            break;
          }
        }
        if (nested) continue;
        seen.add(node);

        const clone = node.cloneNode(true);
        for (const stripSel of [
          "button",
          "mat-icon",
          "svg",
          ".cdk-visually-hidden",
          ".sr-only",
          ".thoughts-header",
          ".thoughts-header-button"
        ]) {
          try {
            clone.querySelectorAll(stripSel).forEach((el) => el.remove());
          } catch {
            // Bỏ qua.
          }
        }
        const rawText = serializeReadableDomText(clone) || String(clone.innerText || clone.textContent || "");
        const cleaned = rawText
          .replace(/\r\n?/g, "\n")
          .replace(
            /^(?:Show thinking|Hide thinking|Thinking\.{0,3}|Thoughts?|Hiện quá trình suy nghĩ|Ẩn quá trình suy nghĩ|Đang suy nghĩ\.{0,3})\s*\n?/i,
            ""
          )
          .replace(/\n{3,}/g, "\n\n")
          .trim();
        if (cleaned) parts.push(cleaned);
      }
    }
    return parts.join("\n\n").trim();
  }

  /**
   * Trích xuất câu trả lời sạch:
   * - Xóa triệt để khối model-thoughts và nút Copy/header trang trí.
   * - Tái tạo mọi khối <pre><code> bằng textContent nguyên bản để giữ 100% thụt lề!
   */
  function extractCleanResponseText() {
    const nodes = getResponseNodes();
    if (nodes.length === 0) return "";
    const clone = nodes[nodes.length - 1].cloneNode(true);

    for (const sel of SELECTORS.thoughtsNodes) {
      try {
        clone.querySelectorAll(sel).forEach((n) => n.remove());
      } catch {
        // Bỏ qua.
      }
    }
    for (const sel of SELECTORS.stripDecorations) {
      try {
        clone.querySelectorAll(sel).forEach((n) => n.remove());
      } catch {
        // Bỏ qua.
      }
    }

    // Thay thế từng khối <pre> bằng khối code fence giữ nguyên 100% khoảng trắng/thụt dòng từ textContent
    const codePlaceholders = [];
    clone.querySelectorAll("pre").forEach((preEl) => {
      const codeEl = preEl.querySelector("code") || preEl;
      const rawCode = String(codeEl.textContent || "").replace(/\r\n?/g, "\n").replace(/\n$/, "");
      const langClass = String(codeEl.className || "");
      const langMatch = langClass.match(/language-([a-z0-9_-]+)/i);
      const lang = langMatch ? langMatch[1] : rawCode.trimStart().startsWith("<") ? "xml" : "";
      const token = `\u0000ANTIGRAVITY_PRE_${codePlaceholders.length}\u0000`;
      codePlaceholders.push(`\n\`\`\`${lang}\n${rawCode}\n\`\`\`\n`);
      const span = document.createElement("span");
      span.textContent = token;
      preEl.replaceWith(span);
    });

    let assembled = serializeReadableDomText(clone) || (clone.innerText || clone.textContent || "").trim();
    for (let i = 0; i < codePlaceholders.length; i++) {
      assembled = assembled.replace(`\u0000ANTIGRAVITY_PRE_${i}\u0000`, codePlaceholders[i]);
    }
    return assembled
      .replace(/^(?:Gemini said|Gemini đã nói)\s*\n?\s*/i, "")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  function hasUnclosedXmlToolTag(text) {
    // 1. Bỏ toàn bộ inline backtick (`<write_file>`, `<replace_in_file>`) trong văn xuôi để KHÔNG bao giờ báo nhầm!
    const stripped = String(text || "")
      .replace(/`[^`\n]+`/g, "")
      .replace(/<(?:write_file|replace_in_file|run_command|update_artifact)\b[^>]*\/\s*>/gi, "");

    const pairedTags = ["write_file", "replace_in_file", "run_command", "update_artifact"];
    for (const tag of pairedTags) {
      // Chỉ đếm thẻ mở thực sự đứng đầu dòng (bên trong khối XML công cụ), bỏ qua thẻ tự đóng và nhắc tên trong văn bản
      const opens = (stripped.match(new RegExp(`^\\s*<${tag}(?:\\s+[^>]*)?>`, "gim")) || []).length;
      const closes = (stripped.match(new RegExp(`</${tag}>`, "gi")) || []).length;
      if (opens > closes) return true;
    }
    return false;
  }

  function stitchContinuation(baseText, nextChunk) {
    let next = String(nextChunk || "").trim();
    next = next.replace(/^```(?:xml)?\s*\r?\n/i, "");
    return next ? `${baseText}\n${next}` : baseText;
  }

  function getLatestRawResponseLength() {
    const nodes = getResponseNodes();
    if (nodes.length === 0) return 0;
    return (nodes[nodes.length - 1].textContent || "").length;
  }

  async function dispatchSingleTurnAndWait(textToFill, filesToAttach, requestId) {
    const inputBox =
      queryFirst(SELECTORS.inputBox, document, { requireVisible: true }) ||
      queryFirst(SELECTORS.inputBox, document, { requireVisible: false });

    if (!inputBox) {
      return {
        ok: false,
        webError: true,
        text: "Không tìm thấy ô nhập liệu trên Gemini Web (kiểm tra DOM Selectors)."
      };
    }

    // Đảm bảo lượt trước trên Gemini Web đã thật sự kết thúc trước khi điền prompt mới (tránh báo nhầm tự gửi sớm)
    const settleDeadline = Date.now() + 3000;
    while (!abortRequested && isGenerating() && Date.now() < settleDeadline) {
      await sleep(120);
    }

    const quotaMsg = detectQuotaLimitBanner();
    if (quotaMsg && Date.now() - lastQuotaBannerWarnAt > 120_000) {
      lastQuotaBannerWarnAt = Date.now();
      emitBridgeLog("warn", `Tài khoản Gemini Web đang báo giới hạn lượt: "${quotaMsg}" (Gemini có thể tự hạ về model nhẹ hơn).`);
    }

    const prevCount = getResponseNodes().length;
    const prevLastText = extractCleanResponseText();

    if (filesToAttach && filesToAttach.length > 0) {
      await attachFilesToComposer(inputBox, filesToAttach);
    }
    const fillResult = await fillInputTextSafe(inputBox, textToFill, { prevCount });
    if (fillResult.prematurelySubmitted) {
      return {
        ok: false,
        webError: true,
        text: "Gemini Web đã tự gửi sớm khi đang nhập prompt nhiều dòng (đã dừng để tránh gửi thiếu nội dung)."
      };
    }
    if (!fillResult.ok) {
      return {
        ok: false,
        webError: true,
        text: `Không thể nhập đầy đủ prompt vào ô nhập liệu Gemini Web (${fillResult.detail || "thiếu nội dung"}). Đã chặn gửi để tránh cắt cụt.`
      };
    }

    // Chờ nút Gửi bật (tối đa 6s nếu vừa đính kèm context.txt/ảnh, hoặc 2.8s cho text thuần — xong ngay ở 80ms đầu nếu đã sẵn sàng)
    const hasFiles = Boolean(filesToAttach && filesToAttach.length > 0);
    const maxSendWaitTicks = hasFiles ? 75 : 35;
    let sendBtn = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      for (let i = 0; i < maxSendWaitTicks; i++) {
        sendBtn = findEnabledSendButton();
        if (sendBtn) break;
        if (i === 5 || i === 15) {
          inputBox.dispatchEvent(new Event("input", { bubbles: true }));
        }
        await sleep(80);
      }

      if (sendBtn) {
        clickElementReliably(sendBtn);
      } else if (fillResult.trustedSync) {
        inputBox.focus();
        pressEnter(inputBox);
      } else {
        return {
          ok: false,
          webError: true,
          retryable: true,
          text: "Nút Gửi trên Gemini Web chưa bật sau khi điền prompt. Hãy reload extension và tải lại tab Gemini."
        };
      }

      await sleep(260);
      const remainingText = readEditorText(inputBox).trim();
      emitBridgeLog(
        "info",
        `Lần gửi #${attempt + 1}: method=${fillResult.method}, sendBtn=${Boolean(sendBtn)}, remainingLen=${remainingText.length}, generating=${isGenerating()}`
      );
      if (
        remainingText.length === 0 ||
        isGenerating() ||
        getResponseNodes().length > prevCount
      ) {
        break;
      }
      // Dự phòng nếu click lần 1 chưa ăn (tab nền hoặc đang hoàn tất upload context.txt): đợi thêm rồi bấm lại nút Gửi + Enter
      await sleep(hasFiles ? 900 : 350);
      const retryBtn = findEnabledSendButton();
      if (retryBtn) clickElementReliably(retryBtn);
      else {
        inputBox.focus();
        pressEnter(inputBox);
      }
      await sleep(300);
    }

    const timeouts = resolveTimeoutsForModel(getCurrentModelName());
    const firstSec = Math.round(timeouts.firstResponseMs / 1000);
    const stallSec = Math.round(timeouts.stallWatchdogMs / 1000);
    const maxMin = Math.round(timeouts.generationTimeoutMs / 60_000);
    emitBridgeLog(
      "info",
      `Timeout động cho "${timeouts.label}" (${timeouts.modelTier}${timeouts.thinkingLevel ? ` · ${timeouts.thinkingLevel}` : ""}): first=${firstSec}s, stall=${stallSec}s, max=${maxMin}m`
    );

    sendRuntime({ type: "GEMINI_STATUS", status: "generating", requestId });

    const waitStart = Date.now();
    let startedResponding = false;
    while (!abortRequested && Date.now() - waitStart < timeouts.firstResponseMs) {
      const toastErr = detectWebErrorToast();
      if (toastErr) {
        return { ok: false, webError: true, text: `Gemini Web báo lỗi: ${toastErr}` };
      }

      const curCount = getResponseNodes().length;
      const curText = extractCleanResponseText();
      if (
        curCount > prevCount ||
        isGenerating() ||
        (curText.length > 0 && curText !== prevLastText)
      ) {
        startedResponding = true;
        break;
      }
      await sleep(120);
    }

    if (abortRequested) return { ok: false, aborted: true, text: "" };
    if (!startedResponding) {
      const stillInInput = (inputBox.innerText || inputBox.value || "").trim().length > 0;
      const diag = stillInInput
        ? "Ô nhập liệu trên Gemini Web vẫn còn chữ (nút Gửi chưa kích hoạt được — hãy bấm vào tab Gemini Web kiểm tra hoặc cập nhật DOM Selectors)."
        : `Đã gửi prompt nhưng Gemini Web (${timeouts.label}) không phản hồi sau ${firstSec} giây (rate-limit, CAPTCHA, chưa đăng nhập hoặc selector model-response thay đổi).`;
      return {
        ok: false,
        webError: true,
        retryable: !stillInInput,
        text: diag
      };
    }

    const deadline = Date.now() + timeouts.generationTimeoutMs;
    let lastText = "";
    let lastThoughts = "";
    let thoughtsStartedAt = 0;
    let thoughtsEndedAt = 0;
    let lastRawLen = getLatestRawResponseLength();
    let lastProgressAt = Date.now();
    let stableTicks = 0;
    let lastStream = "";
    let lastThoughtsStream = "";
    let lastStreamAt = 0;
    let lastAliveBeatAt = Date.now();
    let sawGenerating = false;

    const isThinkingSpinnerActive = () => {
      const nodes = getResponseNodes();
      const latest = nodes.length ? nodes[nodes.length - 1] : null;
      if (!latest) return false;
      const els = latest.querySelectorAll(
        'mat-progress-spinner, [aria-busy="true"], .thinking-indicator, bard-avatar[is-loading="true"]'
      );
      for (const el of els) {
        if (isVisible(el)) return true;
      }
      return false;
    };

    while (!abortRequested && Date.now() < deadline) {
      await sleep(200);
      if (abortRequested) break;

      const toastErr = detectWebErrorToast();
      if (toastErr) {
        return { ok: false, webError: true, retryable: false, text: `Gemini Web gặp sự cố: ${toastErr}` };
      }

      const cur = extractCleanResponseText();
      const curThoughts = extractThoughtsText();
      const rawLen = getLatestRawResponseLength();
      const generating = isGenerating();
      if (generating) sawGenerating = true;
      // Chỉ coi spinner là đang nghĩ khi chưa có nội dung trả lời thực sự (dòng ngắn 1 dòng có thể là tiêu đề đang suy luận của Neon/Thinking)
      const looksLikeShortThinkingHeader = cur.length < 140 && !cur.includes("\n");
      const spinnerActive = (cur.length === 0 || looksLikeShortThinkingHeader) && isThinkingSpinnerActive();
      const now = Date.now();

      if (curThoughts && !thoughtsStartedAt) thoughtsStartedAt = now;
      if (cur && thoughtsStartedAt && !thoughtsEndedAt) thoughtsEndedAt = now;

      // Gửi nhịp tim nhẹ mỗi 15 giây khi đang sinh mã để Server Watchdog & SW luôn biết tab còn sống
      if ((generating || spinnerActive) && now - lastAliveBeatAt >= 15_000) {
        lastAliveBeatAt = now;
        sendRuntime({ type: "GEMINI_STATUS", status: "generating", requestId });
      }

      // Khi model Thinking đang suy luận thầm (chưa in chữ đầu tiên), cho thêm 50% thời gian trước khi báo stall
      const effectiveStallMs =
        cur.length === 0 && (generating || spinnerActive)
          ? Math.round(timeouts.stallWatchdogMs * 1.5)
          : timeouts.stallWatchdogMs;

      if (cur !== lastText || curThoughts !== lastThoughts || rawLen !== lastRawLen) {
        lastProgressAt = now;
        lastRawLen = rawLen;
      } else if ((generating || spinnerActive) && now - lastProgressAt >= effectiveStallMs) {
        // Nếu Gemini ĐÃ sinh ra nội dung hoàn chỉnh (cur.length >= 20) mà nút Stop bị kẹt DOM -> trả về kết quả thay vì vứt bỏ!
        if (cur.length >= 20 && cur !== prevLastText) {
          emitBridgeLog("warn", `Nút Stop có vẻ kẹt DOM sau khi đã có ${cur.length} ký tự — tự chốt và trả kết quả.`);
          break;
        }
        return {
          ok: false,
          webError: true,
          retryable: true,
          text: `Watchdog: Gemini Web (${timeouts.label}) đứng yên quá ${Math.round(effectiveStallMs / 1000)} giây không sinh thêm chữ.`
        };
      }

      // Dự phòng nút Stop bị kẹt DOM: chỉ chốt sớm khi đã có câu trả lời dài rõ ràng (>= 160 ký tự, không còn spinner) và đứng yên > 150s
      if (
        generating &&
        !spinnerActive &&
        cur.length >= 160 &&
        cur !== prevLastText &&
        cur === lastText &&
        now - lastProgressAt >= 150_000
      ) {
        emitBridgeLog("info", `Phản hồi (${cur.length} ký tự) đã ổn định 150s — tự hoàn tất lượt.`);
        break;
      }

      const thoughtChanged = Boolean(curThoughts && curThoughts !== lastThoughtsStream);
      const textChanged = Boolean(cur && cur !== lastStream);
      if ((textChanged || thoughtChanged) && now - lastStreamAt >= 120) {
        lastStream = cur;
        lastThoughtsStream = curThoughts;
        lastStreamAt = now;
        const thoughtDurationMs = thoughtsStartedAt ? (thoughtsEndedAt || now) - thoughtsStartedAt : 0;
        sendRuntime({
          type: "GEMINI_STREAM",
          text: cur,
          thoughts: curThoughts,
          thoughtDurationMs,
          requestId
        });
      }

      // Chốt siêu nhanh: nếu nút Stop đã từng xuất hiện rồi biến mất -> chỉ cần 2 tick (~400ms) ổn định là chốt ngay!
      const requiredStable = sawGenerating ? 2 : STABLE_TICKS_REQUIRED;
      if (!generating && !spinnerActive && cur.length > 0 && cur === lastText && curThoughts === lastThoughts) {
        stableTicks++;
        if (stableTicks >= requiredStable) break;
      } else {
        stableTicks = 0;
        lastText = cur;
        lastThoughts = curThoughts;
      }
    }

    if (abortRequested) return { ok: false, aborted: true, text: "" };
    const finalText = extractCleanResponseText() || lastText;
    const finalThoughts = extractThoughtsText() || lastThoughts;
    const finalThoughtDurationMs = thoughtsStartedAt
      ? (thoughtsEndedAt || Date.now()) - thoughtsStartedAt
      : 0;
    return {
      ok: Boolean(finalText),
      text: finalText || "[LỖI] Không đọc được nội dung phản hồi từ Gemini Web.",
      thoughts: finalThoughts,
      thoughtDurationMs: finalThoughtDurationMs
    };
  }

  async function sendPromptWithWatchdog(promptText, images, forceFileUpload, requestId) {
    abortRequested = false;
    acquireActiveWebLock();
    syncCurrentModel();

    try {
      const files = [];
      for (let i = 0; i < (images || []).length; i++) {
        const img = images[i];
        const f = dataUrlToFile(img.dataUrl || img, img.name || `snapshot-${i + 1}.png`);
        if (f) files.push(f);
      }

      let textToFill = String(promptText ?? "");
      if (forceFileUpload || textToFill.length > LARGE_PROMPT_LIMIT) {
        files.push(new File([textToFill], "context.txt", { type: "text/plain" }));
        textToFill =
          "Hãy đọc kỹ toàn bộ ngữ cảnh và yêu cầu trong tệp đính kèm context.txt" +
          (images?.length ? " cùng ảnh chụp đính kèm" : "") +
          ", sau đó thực hiện đúng yêu cầu và xuất các thẻ XML công cụ tương ứng.";
      }

      const first = await dispatchSingleTurnAndWait(textToFill, files, requestId);
      if (first.aborted) {
        sendRuntime({ type: "GEMINI_STATUS", status: "idle", requestId });
        return;
      }
      if (first.webError) {
        sendRuntime({ type: "GEMINI_STATUS", status: "idle", requestId });
        sendRuntime({ type: "WEB_ERROR", requestId, message: first.text, retryable: Boolean(first.retryable) });
        return;
      }
      if (!first.ok) {
        sendRuntime({ type: "GEMINI_STATUS", status: "idle", requestId });
        sendRuntime({ type: "GEMINI_RESPONSE", requestId, text: first.text });
        return;
      }

      let combined = first.text;
      let combinedThoughts = first.thoughts || "";
      let totalThoughtMs = Number(first.thoughtDurationMs || 0);
      let cont = 0;
      while (!abortRequested && hasUnclosedXmlToolTag(combined) && cont < MAX_AUTO_CONTINUATIONS) {
        cont++;
        sendRuntime({
          type: "GEMINI_STATUS",
          status: "generating",
          detail: `Phát hiện XML bị ngắt — tự động xin viết tiếp lần ${cont}...`,
          requestId
        });
        await sleep(1000);
        const next = await dispatchSingleTurnAndWait(
          "Tiếp tục viết nốt từ dòng bị ngắt, không lặp lại phần trên",
          [],
          requestId
        );
        if (next.aborted) return;
        if (next.webError) {
          sendRuntime({ type: "WEB_ERROR", requestId, message: next.text, retryable: Boolean(next.retryable) });
          return;
        }
        if (!next.ok) break;
        const prevLen = combined.length;
        combined = stitchContinuation(combined, next.text);
        if (next.thoughts) {
          combinedThoughts = combinedThoughts
            ? `${combinedThoughts}\n\n---\n${next.thoughts}`
            : next.thoughts;
          totalThoughtMs += Number(next.thoughtDurationMs || 0);
        }
        // Nếu phản hồi viết tiếp không đóng được thẻ XML nào (chỉ là văn xuôi) -> dừng ngay tránh lặp!
        if (combined.length <= prevLen + 5 || !/<\/(?:write_file|replace_in_file|run_command|update_artifact)>|```/i.test(next.text)) {
          break;
        }
      }

      sendRuntime({ type: "GEMINI_STATUS", status: "idle", requestId });
      if (!abortRequested) {
        sendRuntime({
          type: "GEMINI_RESPONSE",
          requestId,
          text: combined,
          thoughts: combinedThoughts,
          thoughtDurationMs: totalThoughtMs
        });
      }
    } finally {
      releaseActiveWebLock();
    }
  }

  function abortGeneration() {
    abortRequested = true;
    activeTurnSeq += 1;
    isBusy = false;
    busySince = 0;
    const stopBtn = queryFirst(SELECTORS.stopButton, document, { requireVisible: true });
    if (stopBtn) stopBtn.click();
    releaseActiveWebLock();
    sendRuntime({ type: "GEMINI_STATUS", status: "idle" });
  }

  chrome.runtime.onMessage.addListener((msg) => {
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "KEEP_AWAKE_PING") {
      if (isBusy) sendRuntime({ type: "GEMINI_STATUS", status: "generating" });
      return;
    }
    if (msg.type === "WAKE_TICK") {
      for (const fn of [...wakeTickListeners]) {
        try {
          fn();
        } catch {
          // Bỏ qua.
        }
      }
      return;
    }

    if (msg.type === "APPLY_SELECTORS") {
      applySelectorOverrides(msg.selectors);
      return;
    }
    if (msg.type === "GET_SELECTORS") {
      sendRuntime({
        type: "SELECTORS_DATA",
        selectors: SELECTORS,
        overrides: customOverrides,
        defaults: DEFAULT_SELECTORS
      });
      return;
    }
    if (msg.type === "ABORT_GENERATION") {
      abortGeneration();
      return;
    }
    if (msg.type === "SCAN_CHATS") {
      scanTopChats().catch((e) =>
        sendRuntime({ type: "BRIDGE_ERROR", context: "SCAN_CHATS", message: e?.message || String(e) })
      );
      return;
    }
    if (msg.type === "SELECT_CHAT") {
      selectChat(msg).catch((e) =>
        sendRuntime({ type: "CHAT_SELECTED", ok: false, error: e?.message || String(e) })
      );
      return;
    }
    if (msg.type === "NEW_CHAT") {
      triggerNewChat().catch((e) =>
        sendRuntime({ type: "CHAT_SELECTED", ok: false, error: e?.message || String(e) })
      );
      return;
    }
    if (msg.type === "GET_CURRENT_MODEL") {
      syncCurrentModel();
      return;
    }
    if (msg.type === "SCAN_MODELS") {
      scanModels().catch((e) =>
        sendRuntime({ type: "BRIDGE_ERROR", context: "SCAN_MODELS", message: e?.message || String(e) })
      );
      return;
    }
    if (msg.type === "SELECT_MODEL") {
      selectModel(msg).catch((e) =>
        sendRuntime({ type: "MODEL_SELECTED", ok: false, error: e?.message || String(e) })
      );
      return;
    }
    if (msg.type === "SELECT_THINKING_LEVEL") {
      selectThinkingLevel(msg.level).catch((e) =>
        sendRuntime({ type: "MODEL_SELECTED", ok: false, error: e?.message || String(e) })
      );
      return;
    }
    if (msg.type === "SYNC_INITIAL_STATE") {
      emitBridgeLog("info", "Đã đồng bộ trạng thái ban đầu trên tab Gemini Web.");
      sendRuntime({
        type: "SELECTORS_DATA",
        selectors: SELECTORS,
        overrides: customOverrides,
        defaults: DEFAULT_SELECTORS
      });
      scanTopChats()
        .catch(() => {})
        .finally(() => {
          syncCurrentModel();
        });
      return;
    }
    if (msg.type === "SEND_PROMPT") {
      const startTurn = async () => {
        // Nếu lượt cũ vẫn đang kẹt cờ isBusy -> tự hủy gọn lượt cũ rồi chạy lượt mới ngay, KHÔNG bao giờ báo lỗi "đang bận"!
        if (isBusy) {
          emitBridgeLog("warn", "Phát hiện lượt cũ còn kẹt cờ bận — tự hủy lượt cũ để chạy prompt mới ngay.");
          abortGeneration();
          await sleep(250);
        }
        const mySeq = ++activeTurnSeq;
        abortRequested = false;
        isBusy = true;
        busySince = Date.now();
        try {
          await sendPromptWithWatchdog(
            msg.prompt,
            msg.images || [],
            Boolean(msg.forceFileUpload),
            msg.requestId || null
          );
        } catch (err) {
          if (mySeq !== activeTurnSeq) return;
          sendRuntime({
            type: "WEB_ERROR",
            requestId: msg.requestId || null,
            message: err?.message || String(err)
          });
        } finally {
          if (mySeq === activeTurnSeq) {
            isBusy = false;
            busySince = 0;
          }
        }
      };
      startTurn();
    }
  });

  loadStoredSelectors();
})();
