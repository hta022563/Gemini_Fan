(() => {
  "use strict";

  const SLASH_WORKFLOWS = [
    { cmd: "/pipeline", desc: "Chạy trọn chuỗi 4 Sub-Agent: Coder → Tester → Bug-Fixer → Perf" },
    { cmd: "/plan", desc: "Lập implementation_plan.md & task.md để duyệt trước khi code" },
    { cmd: "/test", desc: "Gọi Tester Sub-Agent chạy Live Preview, đo FPS & audit lỗi" },
    { cmd: "/fix", desc: "Gọi Bug-Fixer Sub-Agent xử lý các lỗi trong bug_report.md" },
    { cmd: "/perf", desc: "Gọi Performance Sub-Agent phân tích FPS, bộ nhớ & xuất perf_report.md" },
    { cmd: "/audit", desc: "Kiểm định toàn bộ JSON, đường dẫn tài nguyên & ảnh PNG Alpha" },
    { cmd: "/compact", desc: "Nén ngữ cảnh hiện tại và chuyển sang đoạn chat mới gọn nhẹ" },
    { cmd: "/handoff", desc: "Chuyển tiếp trí nhớ dự án sang chat mới ngay lập tức" },
    { cmd: "/learn", desc: "Dạy Agent ghi nhớ 1 quy tắc hoặc bài học mới cho dự án này" },
    { cmd: "/train", desc: "Quét nhanh dự án để tự học stack, quy ước code & lệnh kiểm chứng" },
    { cmd: "/parallel", desc: "Mở 2-5 Sub-Agent chạy song song trên Gemini Web (VD: /parallel Việc 1 | Việc 2 | Việc 3)" },
    { cmd: "/prewarm", desc: "Mở sẵn 2-5 tab Sub-Agent chạy ngầm trên Gemini Web để chia việc tức thì (VD: /prewarm 3)" },
    { cmd: "/goal", desc: "Tự chạy nhiều vòng tới đích: lập kế hoạch → code → tự kiểm chứng → tự sửa sạch lỗi" }
  ];

  const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg"]);
  const AUDIO_EXTS = new Set([".mp3", ".wav", ".ogg"]);

  const LANG_MAP = {
    ".js": { label: "JavaScript", hljs: "javascript" },
    ".mjs": { label: "JavaScript (ESM)", hljs: "javascript" },
    ".cjs": { label: "JavaScript", hljs: "javascript" },
    ".ts": { label: "TypeScript", hljs: "typescript" },
    ".tsx": { label: "TypeScript JSX", hljs: "typescript" },
    ".jsx": { label: "React JSX", hljs: "javascript" },
    ".json": { label: "JSON", hljs: "json" },
    ".html": { label: "HTML", hljs: "xml" },
    ".htm": { label: "HTML", hljs: "xml" },
    ".xml": { label: "XML", hljs: "xml" },
    ".css": { label: "CSS", hljs: "css" },
    ".md": { label: "Markdown", hljs: "markdown" },
    ".py": { label: "Python", hljs: "python" },
    ".sh": { label: "Shell", hljs: "bash" },
    ".ps1": { label: "PowerShell", hljs: "powershell" },
    ".yml": { label: "YAML", hljs: "yaml" },
    ".yaml": { label: "YAML", hljs: "yaml" },
    ".sql": { label: "SQL", hljs: "sql" }
  };

  const state = {
    ws: null,
    wsConnected: false,
    extensionConnected: false,
    workspace: "",
    workspaceName: "workspace",
    tree: [],
    flatFiles: [],
    flatFolders: [],
    expandedDirs: new Set(),

    openTabs: [], // [{ path, content, savedContent, syntax }]
    activeTabPath: null,
    activeCenterView: "code", // code | diff | artifacts | sprite | preview

    pendingDiffs: new Map(),
    diffHistory: new Map(),
    activeDiffId: null,
    pendingCommands: new Map(),

    artifacts: [],
    activeArtifactFile: null,

    checkpoints: [],
    rules: "",
    memory: {},
    repoMap: "",
    bgProcesses: [],

    chats: [],
    activeChatId: null,
    activeChatTitle: "",
    sessions: [],
    activeSessionId: null,
    currentModel: "",
    models: [],
    modelsScanned: false,
    modelsLoading: false,
    modelsError: "",
    thinkingLevel: { available: false, current: "", locked: false },
    geminiTabs: [],
    primaryTabId: null,
    roleTabMap: { coder: null, tester: null, fixer: null, perf: null },
    selectorDefaults: {},
    selectorOverrides: {},

    agent: {
      state: "idle",
      mode: "direct",
      activeStage: "idle",
      currentFocus: "",
      liveSteps: [],
      step: 0,
      maxSteps: 15,
      fixCycles: 0,
      maxFixCycles: 3,
      turnCount: 0,
      handoffThreshold: 20,
      paceDelayMinMs: 2500,
      paceDelayMaxMs: 3500,
      busy: false,
      paused: false,
      pauseReason: "",
      permissionMode: "review",
      autopilot: false,
      includeRulesNext: true,
      subAgentRouting: { mode: "same_chat", chatIds: { coder: "", tester: "", fixer: "", perf: "" } }
    },

    pinnedFiles: [],
    pastedImages: [], // [{ name, dataUrl }]
    droppedContexts: [], // [{ name, kind, summary }]

    // Tool cards & streaming DOM map
    toolCards: new Map(),
    streamBubbleEl: null,
    thinkingBubbleEl: null,
    liveThoughtExpanded: null, // null = tự mở khi đang nghĩ, tự gập khi bắt đầu trả lời
    runStartedAt: null,
    lastRunDurationMs: null,
    elapsedTimerId: null,
    stickToBottom: true,
    promptQueue: [],
    pendingSteerItem: null,
    promptHistory: [],
    promptHistoryIdx: -1,
    queueDispatchTimer: null,

    // Search & Terminal history
    searchRegex: false,
    termHistory: [],
    termHistoryIdx: -1,
    problems: new Map(), // key -> { severity, file, line, message }

    // Sprite inspector state
    spriteAsset: null,
    spriteImageObj: null,

    // Preview telemetry
    telemetry: {
      fps: 0,
      avgFrameMs: 0,
      errors: [],
      failedResources: [],
      canvases: []
    },
    activeInspection: null,

    // Autocomplete & Command Palette
    acItems: [],
    acIndex: 0,
    acTrigger: null, // "/" | "@"
    cmdItems: [],
    cmdIndex: 0,
    progressExpanded: true
  };

  const $ = (id) => document.getElementById(id);

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function extOf(relPath) {
    const idx = String(relPath || "").lastIndexOf(".");
    return idx >= 0 ? relPath.slice(idx).toLowerCase() : "";
  }

  function formatTime(ts) {
    const d = new Date(ts || Date.now());
    return d.toLocaleTimeString("vi-VN", { hour12: false });
  }

  function formatBytes(bytes) {
    if (!Number.isFinite(bytes)) return "";
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  function refreshIcons() {
    if (window.lucide && typeof window.lucide.createIcons === "function") {
      window.lucide.createIcons();
    }
  }

  function showToast(message, type = "info", duration = 3200) {
    const box = $("toastContainer");
    if (!box) return;
    const el = document.createElement("div");
    el.className = `ag-toast ${type}`;
    el.textContent = message;
    box.appendChild(el);
    setTimeout(() => {
      el.style.opacity = "0";
      el.style.transition = "opacity 0.2s";
      setTimeout(() => el.remove(), 220);
    }, duration);
  }

  function sendWs(payload) {
    if (!state.ws || state.ws.readyState !== WebSocket.OPEN) {
      showToast("Chưa kết nối tới Local Server WebSocket.", "error");
      return false;
    }
    state.ws.send(JSON.stringify(payload));
    return true;
  }

  async function apiJson(url, options = {}) {
    const res = await fetch(url, {
      headers: { "Content-Type": "application/json", ...(options.headers || {}) },
      ...options
    });
    const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
    if (!res.ok || data.ok === false) {
      throw new Error(data.error || `Yêu cầu thất bại (${res.status})`);
    }
    return data;
  }

  // =========================================================================
  // POPOVERS & OVERLAYS MANAGEMENT
  // =========================================================================

  function closeAllPopovers() {
    $("workspacePopover")?.classList.add("hidden");
    $("chatPopover")?.classList.add("hidden");
    $("modePopover")?.classList.add("hidden");
    $("modelPopover")?.classList.add("hidden");
    $("permPopover")?.classList.add("hidden");
  }

  function togglePopover(id) {
    const el = $(id);
    if (!el) return;
    const wasHidden = el.classList.contains("hidden");
    closeAllPopovers();
    if (wasHidden) el.classList.remove("hidden");
  }

  document.addEventListener("click", (e) => {
    if (!e.target.closest(".ag-popover-anchor")) closeAllPopovers();
    if (!e.target.closest(".ag-composer-zone")) hideAutocomplete();
  });

  // =========================================================================
  // LAYOUT TOGGLES & RESIZABLE PANES
  // =========================================================================

  function toggleLeftSidebar(force) {
    const el = $("leftSidebar");
    const btn = $("btnToggleLeft");
    const collapsed = force !== undefined ? !force : !el.classList.contains("collapsed");
    el.classList.toggle("collapsed", collapsed);
    $("resizerLeft").classList.toggle("hidden", collapsed);
    btn.classList.toggle("active", !collapsed);
  }

  function toggleBottomDrawer(force) {
    const el = $("bottomDrawer");
    const btn = $("btnToggleBottom");
    const collapsed = force !== undefined ? !force : !el.classList.contains("collapsed");
    el.classList.toggle("collapsed", collapsed);
    $("resizerBottom").classList.toggle("hidden", collapsed);
    btn.classList.toggle("active", !collapsed);
  }

  function toggleRightSidebar(force) {
    const el = $("rightSidebar");
    const btn = $("btnToggleRight");
    const collapsed = force !== undefined ? !force : !el.classList.contains("collapsed");
    el.classList.toggle("collapsed", collapsed);
    $("resizerRight").classList.toggle("hidden", collapsed);
    btn.classList.toggle("active", !collapsed);
  }

  function switchLeftRail(panel) {
    toggleLeftSidebar(true);
    document.querySelectorAll(".ag-rail-btn[data-rail]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.rail === panel);
    });
    const map = {
      explorer: "panelExplorer",
      search: "panelSearch",
      checkpoints: "panelCheckpoints",
      knowledge: "panelKnowledge"
    };
    Object.values(map).forEach((id) => $(id)?.classList.remove("active"));
    $(map[panel])?.classList.add("active");
    if (panel === "search") {
      setTimeout(() => $("globalSearchInput")?.focus(), 40);
    }
  }

  function switchBottomTab(tab) {
    toggleBottomDrawer(true);
    document.querySelectorAll(".ag-bottom-tab[data-bottom]").forEach((b) => {
      b.classList.toggle("active", b.dataset.bottom === tab);
    });
    const map = {
      terminal: "bottomTerminalPane",
      problems: "bottomProblemsPane",
      bridge: "bottomBridgePane",
      bg: "bottomBgPane"
    };
    Object.values(map).forEach((id) => $(id)?.classList.remove("active"));
    $(map[tab])?.classList.add("active");
    if (tab === "terminal") {
      setTimeout(() => $("terminalCmdInput")?.focus(), 40);
    }
  }

  function switchCenterView(view) {
    state.activeCenterView = view;
    document.querySelectorAll(".ag-view-tab[data-view]").forEach((b) => {
      b.classList.toggle("active", b.dataset.view === view);
    });
    const map = {
      code: "viewCode",
      diff: "viewDiff",
      artifacts: "viewArtifacts",
      sprite: "viewSprite",
      preview: "viewPreview"
    };
    Object.values(map).forEach((id) => $(id)?.classList.remove("active"));
    $(map[view])?.classList.add("active");
    if (view === "preview" && $("previewFrame").src === "about:blank") {
      reloadPreview();
    }
  }

  function setupResizers() {
    const bindV = (resizerId, targetId, isRight) => {
      const resizer = $(resizerId);
      const target = $(targetId);
      if (!resizer || !target) return;
      resizer.addEventListener("mousedown", (e) => {
        e.preventDefault();
        const startX = e.clientX;
        const startW = target.getBoundingClientRect().width;
        resizer.classList.add("dragging");
        document.body.style.cursor = "col-resize";
        const onMove = (ev) => {
          const dx = ev.clientX - startX;
          const next = isRight ? startW - dx : startW + dx;
          const clamped = Math.max(isRight ? 320 : 180, Math.min(isRight ? 680 : 460, next));
          target.style.width = `${clamped}px`;
        };
        const onUp = () => {
          resizer.classList.remove("dragging");
          document.body.style.cursor = "";
          window.removeEventListener("mousemove", onMove);
          window.removeEventListener("mouseup", onUp);
        };
        window.addEventListener("mousemove", onMove);
        window.addEventListener("mouseup", onUp);
      });
    };

    bindV("resizerLeft", "leftSidebar", false);
    bindV("resizerRight", "rightSidebar", true);

    const resizerB = $("resizerBottom");
    const drawer = $("bottomDrawer");
    if (resizerB && drawer) {
      resizerB.addEventListener("mousedown", (e) => {
        e.preventDefault();
        const startY = e.clientY;
        const startH = drawer.getBoundingClientRect().height;
        resizerB.classList.add("dragging");
        document.body.style.cursor = "row-resize";
        const onMove = (ev) => {
          const dy = startY - ev.clientY;
          const clamped = Math.max(110, Math.min(window.innerHeight * 0.55, startH + dy));
          drawer.style.height = `${clamped}px`;
        };
        const onUp = () => {
          resizerB.classList.remove("dragging");
          document.body.style.cursor = "";
          window.removeEventListener("mousemove", onMove);
          window.removeEventListener("mouseup", onUp);
        };
        window.addEventListener("mousemove", onMove);
        window.addEventListener("mouseup", onUp);
      });
    }
  }

  // =========================================================================
  // FILE TREE & WORKSPACE
  // =========================================================================

  function flattenTree(nodes, acc = []) {
    for (const n of nodes || []) {
      if (n.type === "dir") flattenTree(n.children || [], acc);
      else if (n.type === "file") acc.push(n.path);
    }
    return acc;
  }

  function flattenFolders(nodes, acc = []) {
    for (const n of nodes || []) {
      if (n.type === "dir") {
        acc.push(n.path);
        flattenFolders(n.children || [], acc);
      }
    }
    return acc;
  }

  function fileIconMeta(relPath) {
    const ext = extOf(relPath);
    if (IMAGE_EXTS.has(ext)) return { icon: "image", color: "text-slate-400" };
    if (AUDIO_EXTS.has(ext)) return { icon: "music", color: "text-slate-400" };
    if (ext === ".js" || ext === ".mjs" || ext === ".cjs") return { icon: "file-code", color: "text-slate-400" };
    if (ext === ".ts" || ext === ".tsx") return { icon: "file-code", color: "text-slate-400" };
    if (ext === ".html" || ext === ".htm") return { icon: "globe", color: "text-slate-400" };
    if (ext === ".css") return { icon: "palette", color: "text-slate-400" };
    if (ext === ".json") return { icon: "braces", color: "text-slate-400" };
    if (ext === ".md") return { icon: "file-text", color: "text-slate-400" };
    return { icon: "file", color: "text-slate-400" };
  }

  function updateWorkspaceUi() {
    $("workspaceNameLabel").textContent = state.workspaceName || "workspace";
    $("workspaceCurrentPath").textContent = state.workspace || "";
    $("workspaceCurrentPath").title = state.workspace || "";
    $("workspacePathInput").value = state.workspace || "";
    $("sbWorkspace").textContent = state.workspaceName || "workspace";
  }

  function renderTreeFileBadge(filename) {
    const base = String(filename || "").toLowerCase();
    if (base === "dockerfile" || base.startsWith("dockerfile.")) {
      return `<span class="ag-ext-badge" style="color:#38bdf8;">DK</span>`;
    }
    if (base === ".gitignore" || base === ".gitattributes" || base === ".gitmodules") {
      return `<span class="ag-ext-badge" style="color:#f97316;">GIT</span>`;
    }
    if (base === ".env" || base.startsWith(".env.")) {
      return `<span class="ag-ext-badge" style="color:#facc15;">ENV</span>`;
    }
    if (base === "package.json" || base === "package-lock.json") {
      return `<span class="ag-ext-badge" style="color:#ef4444;">NPM</span>`;
    }
    const ext = (base.includes(".") ? base.split(".").pop() : "") || "";
    const map = {
      js: { txt: "JS", color: "#facc15" },
      mjs: { txt: "JS", color: "#facc15" },
      cjs: { txt: "JS", color: "#facc15" },
      jsx: { txt: "JX", color: "#38bdf8" },
      ts: { txt: "TS", color: "#3b82f6" },
      tsx: { txt: "TX", color: "#38bdf8" },
      html: { txt: "</>", color: "#fb923c" },
      htm: { txt: "</>", color: "#fb923c" },
      css: { txt: "{ }", color: "#38bdf8" },
      scss: { txt: "{ }", color: "#f472b6" },
      less: { txt: "{ }", color: "#60a5fa" },
      json: { txt: "{ }", color: "#eab308" },
      jsonc: { txt: "{ }", color: "#eab308" },
      md: { txt: "M↓", color: "#38bdf8" },
      mdx: { txt: "M↓", color: "#38bdf8" },
      py: { txt: "PY", color: "#4ade80" },
      cs: { txt: "C#", color: "#a855f7" },
      cpp: { txt: "C+", color: "#60a5fa" },
      cc: { txt: "C+", color: "#60a5fa" },
      c: { txt: "C", color: "#60a5fa" },
      h: { txt: "H", color: "#c084fc" },
      hpp: { txt: "H+", color: "#c084fc" },
      java: { txt: "JV", color: "#fb923c" },
      kt: { txt: "KT", color: "#a855f7" },
      go: { txt: "GO", color: "#22d3ee" },
      rs: { txt: "RS", color: "#fb923c" },
      php: { txt: "PHP", color: "#818cf8" },
      rb: { txt: "RB", color: "#f43f5e" },
      vue: { txt: "VU", color: "#34d399" },
      svelte: { txt: "SV", color: "#fb923c" },
      dart: { txt: "DT", color: "#38bdf8" },
      swift: { txt: "SW", color: "#fb923c" },
      sql: { txt: "SQL", color: "#f59e0b" },
      yaml: { txt: "YML", color: "#f472b6" },
      yml: { txt: "YML", color: "#f472b6" },
      toml: { txt: "TML", color: "#94a3b8" },
      xml: { txt: "XML", color: "#fb923c" },
      ini: { txt: "INI", color: "#94a3b8" },
      cfg: { txt: "CFG", color: "#94a3b8" },
      ps1: { txt: ">_", color: "#60a5fa" },
      bat: { txt: ">_", color: "#4ade80" },
      cmd: { txt: ">_", color: "#4ade80" },
      sh: { txt: "$_", color: "#4ade80" },
      txt: { txt: "TXT", color: "#94a3b8" },
      log: { txt: "LOG", color: "#94a3b8" },
      lock: { txt: "LCK", color: "#64748b" },
      pdf: { txt: "PDF", color: "#ef4444" },
      zip: { txt: "ZIP", color: "#f59e0b" },
      svg: { txt: "◇", color: "#f59e0b" },
      png: { txt: "IMG", color: "#c084fc" },
      jpg: { txt: "IMG", color: "#c084fc" },
      jpeg: { txt: "IMG", color: "#c084fc" },
      webp: { txt: "IMG", color: "#c084fc" },
      gif: { txt: "GIF", color: "#c084fc" },
      ico: { txt: "ICO", color: "#c084fc" },
      mp3: { txt: "AUD", color: "#f472b6" },
      wav: { txt: "AUD", color: "#f472b6" },
      ogg: { txt: "AUD", color: "#f472b6" },
      mp4: { txt: "VID", color: "#fb7185" },
      webm: { txt: "VID", color: "#fb7185" },
      woff2: { txt: "FNT", color: "#94a3b8" },
      ttf: { txt: "FNT", color: "#94a3b8" }
    };
    const badge = map[ext];
    if (badge) {
      return `<span class="ag-ext-badge" style="color:${badge.color};">${badge.txt}</span>`;
    }
    const meta = fileIconMeta(filename);
    return `<i data-lucide="${meta.icon}" class="w-3.5 h-3.5 ${meta.color} shrink-0"></i>`;
  }

  function folderDotColor(name) {
    const low = String(name || "").toLowerCase();
    if (low === "server" || low === "backend" || low === "api") return "#fb923c";
    if (low === "core" || low === "src" || low === "lib" || low === "scripts") return "#38bdf8";
    if (low === "public" || low === "ui" || low === "assets" || low === "styles" || low === "components") return "#a78bfa";
    if (low === "node_modules" || low === "venv" || low === "venv2" || low === "packages") return "#4ade80";
    if (low === "extension" || low === "tests" || low === "test" || low === "docs") return "#2dd4bf";
    if (low === "dist" || low === "build" || low === "out") return "#f59e0b";
    return "";
  }

  function renderFileTree() {
    const container = $("fileTree");
    const rootTitle = $("explorerRootTitle");
    if (rootTitle) rootTitle.textContent = (state.workspaceName || "EXPLORER").toUpperCase();
    const filter = ($("fileFilterInput")?.value || "").trim().toLowerCase();
    container.innerHTML = "";

    const renderGuides = (depth) => {
      if (depth <= 0) return "";
      let html = "";
      for (let i = 0; i < depth; i++) {
        html += `<span class="ag-tree-guide" style="left:${13 + i * 14}px;"></span>`;
      }
      return html;
    };

    const renderNodes = (nodes, depth) => {
      for (const node of nodes || []) {
        if (node.type === "dir") {
          const children = node.children || [];
          const hasMatchingDescendant =
            !filter ||
            node.name.toLowerCase().includes(filter) ||
            flattenTree(children).some((p) => p.toLowerCase().includes(filter));
          if (!hasMatchingDescendant) continue;

          const isOpen = filter ? true : state.expandedDirs.has(node.path);
          const dotColor = folderDotColor(node.name);
          const isHiddenDir = node.name.startsWith(".");
          const row = document.createElement("div");
          row.className = "ag-tree-row ag-tree-dir";
          row.style.paddingLeft = `${8 + depth * 14}px`;
          row.innerHTML = `
            ${renderGuides(depth)}
            <i data-lucide="${isOpen ? "chevron-down" : "chevron-right"}" class="w-3.5 h-3.5 text-slate-500 shrink-0"></i>
            <span class="ag-folder-icon-wrap">
              <i data-lucide="${isOpen ? "folder-open" : "folder"}" class="w-3.5 h-3.5 ${isHiddenDir ? "text-slate-500" : "text-slate-400"} shrink-0"></i>
              ${dotColor ? `<span class="ag-folder-dot" style="background:${dotColor};"></span>` : ""}
            </span>
            <span class="ag-tree-label ${isHiddenDir ? "text-slate-400" : ""}">${escapeHtml(node.name)}</span>
            <span class="ag-tree-actions">
              <button class="ag-tree-act-btn" data-act="newfile" title="Tạo tệp trong thư mục này">+</button>
              <button class="ag-tree-act-btn" data-act="delete" title="Xóa thư mục">×</button>
            </span>
          `;
          row.addEventListener("click", (e) => {
            const actBtn = e.target.closest("[data-act]");
            if (actBtn) {
              e.stopPropagation();
              if (actBtn.dataset.act === "newfile") promptCreateFile(node.path);
              if (actBtn.dataset.act === "delete") deleteFileOrDir(node.path);
              return;
            }
            if (state.expandedDirs.has(node.path)) state.expandedDirs.delete(node.path);
            else state.expandedDirs.add(node.path);
            renderFileTree();
          });
          container.appendChild(row);
          if (isOpen) renderNodes(children, depth + 1);
        } else {
          if (filter && !node.path.toLowerCase().includes(filter)) continue;
          const row = document.createElement("div");
          row.className = `ag-tree-row ${state.activeTabPath === node.path ? "selected" : ""}`;
          row.style.paddingLeft = `${22 + depth * 14}px`;
          row.title = node.path;
          row.innerHTML = `
            ${renderGuides(depth)}
            ${renderTreeFileBadge(node.name)}
            <span class="ag-tree-label">${escapeHtml(node.name)}</span>
            <span class="ag-tree-actions">
              <button class="ag-tree-act-btn" data-act="pin" title="Ghim @file vào ngữ cảnh chat">@</button>
              <button class="ag-tree-act-btn" data-act="rename" title="Đổi tên">✎</button>
              <button class="ag-tree-act-btn" data-act="delete" title="Xóa tệp">×</button>
            </span>
          `;
          row.addEventListener("click", (e) => {
            const actBtn = e.target.closest("[data-act]");
            if (actBtn) {
              e.stopPropagation();
              if (actBtn.dataset.act === "pin") pinFileToComposer(node.path);
              if (actBtn.dataset.act === "rename") renameFileOrDir(node.path);
              if (actBtn.dataset.act === "delete") deleteFileOrDir(node.path);
              return;
            }
            openWorkspacePath(node.path);
          });
          container.appendChild(row);
        }
      }
    };

    if (!state.tree || state.tree.length === 0) {
      container.innerHTML = `<div class="p-4 text-xs text-slate-500 text-center">Thư mục trống. Hãy tạo tệp mới hoặc yêu cầu Agent khởi tạo dự án.</div>`;
    } else {
      renderNodes(state.tree, 0);
    }
    refreshIcons();
  }

  async function promptCreateFile(parentDir = "") {
    const prefix = parentDir ? `${parentDir}/` : "";
    const name = window.prompt("Nhập đường dẫn tệp mới:", `${prefix}new-file.js`);
    if (!name || !name.trim()) return;
    try {
      await apiJson("/api/file-action", {
        method: "POST",
        body: JSON.stringify({ action: "create_file", path: name.trim(), content: "" })
      });
      showToast(`Đã tạo tệp ${name.trim()}`, "success");
      await openCodeFile(name.trim());
    } catch (err) {
      showToast(err.message, "error");
    }
  }

  async function promptCreateFolder() {
    const name = window.prompt("Nhập tên thư mục mới:", "src");
    if (!name || !name.trim()) return;
    try {
      await apiJson("/api/file-action", {
        method: "POST",
        body: JSON.stringify({ action: "create_dir", path: name.trim() })
      });
      showToast(`Đã tạo thư mục ${name.trim()}`, "success");
    } catch (err) {
      showToast(err.message, "error");
    }
  }

  async function renameFileOrDir(relPath) {
    const next = window.prompt("Đổi tên thành:", relPath);
    if (!next || !next.trim() || next.trim() === relPath) return;
    try {
      await apiJson("/api/file-action", {
        method: "POST",
        body: JSON.stringify({ action: "rename", path: relPath, newPath: next.trim() })
      });
      showToast(`Đã đổi tên thành ${next.trim()}`, "success");
    } catch (err) {
      showToast(err.message, "error");
    }
  }

  async function deleteFileOrDir(relPath) {
    if (!window.confirm(`Xác nhận xóa "${relPath}"? (Tệp sẽ được sao lưu Checkpoint trước khi xóa)`)) return;
    try {
      await apiJson("/api/file-action", {
        method: "POST",
        body: JSON.stringify({ action: "delete", path: relPath })
      });
      closeTab(relPath);
      showToast(`Đã xóa ${relPath}`, "success");
    } catch (err) {
      showToast(err.message, "error");
    }
  }

  // =========================================================================
  // CODE EDITOR WITH LIVE SYNTAX HIGHLIGHTING
  // =========================================================================

  function openWorkspacePath(relPath, jumpLine = null) {
    const ext = extOf(relPath);
    if (IMAGE_EXTS.has(ext) || AUDIO_EXTS.has(ext)) {
      openSpriteInspector(relPath);
    } else {
      openCodeFile(relPath, jumpLine);
    }
  }

  async function openCodeFile(relPath, jumpLine = null) {
    try {
      const existing = state.openTabs.find((t) => t.path === relPath);
      if (!existing) {
        const data = await apiJson(`/api/file?path=${encodeURIComponent(relPath)}`);
        state.openTabs.push({
          path: data.path,
          content: data.content,
          savedContent: data.content,
          syntax: data.syntax || { ok: true }
        });
        syncFileProblem(data.path, data.syntax);
      }
      state.activeTabPath = relPath;
      switchCenterView("code");
      renderEditorTabs();
      renderActiveEditor();
      renderFileTree();
      if (jumpLine && Number.isFinite(jumpLine)) {
        scrollEditorToLine(jumpLine);
      }
    } catch (err) {
      showToast(err.message, "error");
    }
  }

  async function reloadOpenTabIfClean(relPath) {
    const tab = state.openTabs.find((t) => t.path === relPath);
    if (!tab) return;
    const isDirty = tab.content !== tab.savedContent;
    if (isDirty) return;
    try {
      const data = await apiJson(`/api/file?path=${encodeURIComponent(relPath)}`);
      tab.content = data.content;
      tab.savedContent = data.content;
      tab.syntax = data.syntax || { ok: true };
      syncFileProblem(data.path, data.syntax);
      if (state.activeTabPath === relPath) renderActiveEditor();
      renderEditorTabs();
    } catch {
      // File có thể đã bị xóa.
    }
  }

  function closeTab(relPath) {
    const idx = state.openTabs.findIndex((t) => t.path === relPath);
    if (idx < 0) return;
    state.openTabs.splice(idx, 1);
    if (state.activeTabPath === relPath) {
      state.activeTabPath = state.openTabs[Math.max(0, idx - 1)]?.path || null;
    }
    renderEditorTabs();
    renderActiveEditor();
    renderFileTree();
  }

  function renderEditorTabs() {
    const wrap = $("editorTabs");
    wrap.innerHTML = "";
    for (const tab of state.openTabs) {
      const isDirty = tab.content !== tab.savedContent;
      const name = tab.path.split("/").pop();
      const meta = fileIconMeta(tab.path);
      const btn = document.createElement("div");
      btn.className = `ag-file-tab ${state.activeTabPath === tab.path && state.activeCenterView === "code" ? "active" : ""}`;
      btn.title = tab.path;
      btn.innerHTML = `
        ${renderTreeFileBadge(name)}
        <span>${escapeHtml(name)}</span>
        ${isDirty ? '<span class="w-1.5 h-1.5 rounded-full bg-amber-400"></span>' : ""}
        <button class="ag-tab-close" type="button" title="Đóng tab">×</button>
      `;
      btn.addEventListener("click", (e) => {
        if (e.target.closest(".ag-tab-close")) {
          e.stopPropagation();
          closeTab(tab.path);
          return;
        }
        state.activeTabPath = tab.path;
        switchCenterView("code");
        renderEditorTabs();
        renderActiveEditor();
        renderFileTree();
      });
      wrap.appendChild(btn);
    }
    refreshIcons();
  }

  function renderSyntaxHighlight(content, relPath) {
    const codeEl = $("editorHighlightCode");
    const ext = extOf(relPath);
    const langInfo = LANG_MAP[ext];
    // Thêm ký tự xuống dòng cuối để không lệch chiều cao dòng cuối khi so khớp textarea
    const safeText = content.endsWith("\n") ? `${content} ` : content;

    if (window.hljs && langInfo && window.hljs.getLanguage(langInfo.hljs)) {
      try {
        const res = window.hljs.highlight(safeText, { language: langInfo.hljs, ignoreIllegals: true });
        codeEl.innerHTML = res.value;
      } catch {
        codeEl.textContent = safeText;
      }
    } else {
      codeEl.textContent = safeText;
    }

    const lines = Math.max(1, content.split("\n").length);
    const nums = [];
    for (let i = 1; i <= lines; i++) nums.push(i);
    $("editorGutter").textContent = nums.join("\n");
  }

  function updateCursorStatus() {
    const ta = $("editorTextarea");
    if (!ta || !state.activeTabPath) {
      $("sbCursorPos").textContent = "Ln 1, Col 1";
      return;
    }
    const pos = ta.selectionStart || 0;
    const before = ta.value.slice(0, pos);
    const lines = before.split("\n");
    const ln = lines.length;
    const col = lines[lines.length - 1].length + 1;
    $("sbCursorPos").textContent = `Ln ${ln}, Col ${col}`;
  }

  function scrollEditorToLine(lineNumber) {
    const ta = $("editorTextarea");
    if (!ta) return;
    const lines = ta.value.split("\n");
    const targetLn = Math.max(1, Math.min(lines.length, Number(lineNumber) || 1));
    let offset = 0;
    for (let i = 0; i < targetLn - 1; i++) offset += lines[i].length + 1;
    const lineLen = lines[targetLn - 1]?.length || 0;
    ta.focus();
    ta.setSelectionRange(offset, offset + lineLen);
    const lineHeight = 21;
    const targetScrollTop = Math.max(0, (targetLn - 4) * lineHeight);
    ta.scrollTop = targetScrollTop;
    syncEditorScroll();
    updateCursorStatus();
  }

  function syncEditorScroll() {
    const ta = $("editorTextarea");
    const pre = $("editorHighlightPre");
    const gutter = $("editorGutter");
    pre.scrollTop = ta.scrollTop;
    pre.scrollLeft = ta.scrollLeft;
    gutter.scrollTop = ta.scrollTop;
  }

  function renderActiveEditor() {
    const tab = state.openTabs.find((t) => t.path === state.activeTabPath);
    if (!tab) {
      $("editorWelcome").classList.remove("hidden");
      $("editorContainer").classList.add("hidden");
      $("sbLang").textContent = "Plain Text";
      $("sbCursorPos").textContent = "Ln 1, Col 1";
      return;
    }

    $("editorWelcome").classList.add("hidden");
    $("editorContainer").classList.remove("hidden");

    const parts = [state.workspaceName, ...tab.path.split("/")];
    $("editorBreadcrumb").innerHTML = parts
      .map((p, idx) =>
        idx === parts.length - 1
          ? `<span class="text-slate-100 font-medium">${escapeHtml(p)}</span>`
          : `<span>${escapeHtml(p)}</span><span class="opacity-40">›</span>`
      )
      .join("");

    const langInfo = LANG_MAP[extOf(tab.path)];
    $("sbLang").textContent = langInfo ? langInfo.label : "Plain Text";

    const isDirty = tab.content !== tab.savedContent;
    $("editorDirtyDot").classList.toggle("hidden", !isDirty);

    const badge = $("editorSyntaxBadge");
    if (tab.syntax && tab.syntax.ok === false) {
      badge.className = "ag-syntax-badge err";
      badge.textContent = `Syntax: ${tab.syntax.error || "Lỗi cú pháp"}`;
      badge.classList.remove("hidden");
    } else if (tab.syntax && tab.syntax.checked) {
      badge.className = "ag-syntax-badge ok";
      badge.textContent = "Syntax OK";
      badge.classList.remove("hidden");
    } else {
      badge.classList.add("hidden");
    }

    const ta = $("editorTextarea");
    if (ta.value !== tab.content) ta.value = tab.content;
    renderSyntaxHighlight(tab.content, tab.path);
    syncEditorScroll();
    updateCursorStatus();
  }

  async function saveActiveFile() {
    const tab = state.openTabs.find((t) => t.path === state.activeTabPath);
    if (!tab) return;
    try {
      const res = await apiJson("/api/save", {
        method: "POST",
        body: JSON.stringify({ path: tab.path, content: tab.content })
      });
      tab.savedContent = tab.content;
      tab.syntax = res.syntax || { ok: true };
      syncFileProblem(tab.path, tab.syntax);
      renderEditorTabs();
      renderActiveEditor();
      showToast(`Đã lưu ${tab.path}`, tab.syntax?.ok === false ? "warn" : "success");
    } catch (err) {
      showToast(err.message, "error");
    }
  }

  // =========================================================================
  // GLOBAL PROJECT SEARCH
  // =========================================================================

  async function runGlobalSearch() {
    const q = ($("globalSearchInput")?.value || "").trim();
    const meta = $("globalSearchMeta");
    const box = $("globalSearchResults");
    if (!q) {
      meta.textContent = "Nhập từ khóa và nhấn Enter";
      box.innerHTML = "";
      return;
    }
    meta.textContent = "Đang tìm kiếm...";
    try {
      const data = await apiJson(
        `/api/search?q=${encodeURIComponent(q)}&regex=${state.searchRegex ? "true" : "false"}`
      );
      const matches = data.matches || [];
      meta.textContent = `${matches.length} kết quả trong ${data.scannedFiles} tệp`;
      box.innerHTML = "";

      if (matches.length === 0) {
        box.innerHTML = `<div class="p-3 text-xs text-slate-500 text-center">Không tìm thấy kết quả khớp "${escapeHtml(q)}".</div>`;
        return;
      }

      const grouped = new Map();
      for (const m of matches) {
        if (!grouped.has(m.path)) grouped.set(m.path, []);
        grouped.get(m.path).push(m);
      }

      for (const [filePath, hits] of grouped) {
        const groupEl = document.createElement("div");
        groupEl.className = "ag-search-group";
        groupEl.innerHTML = `
          <div class="ag-search-file">
            <span class="truncate">${escapeHtml(filePath)}</span>
            <span class="ag-muted-tag">${hits.length}</span>
          </div>
        `;
        for (const h of hits) {
          const hitBtn = document.createElement("button");
          hitBtn.type = "button";
          hitBtn.className = "ag-search-hit";
          hitBtn.innerHTML = `
            <span class="ag-search-ln">${h.line}</span>
            <span class="ag-search-text">${escapeHtml(h.text)}</span>
          `;
          hitBtn.addEventListener("click", () => openCodeFile(filePath, h.line));
          groupEl.appendChild(hitBtn);
        }
        box.appendChild(groupEl);
      }
    } catch (err) {
      meta.textContent = err.message;
      showToast(err.message, "error");
    }
  }

  // =========================================================================
  // DIFF REVIEW (LCS Line-by-Line)
  // =========================================================================

  function computeLineDiff(oldText, newText) {
    const a = String(oldText ?? "").split(/\r?\n/);
    const b = String(newText ?? "").split(/\r?\n/);
    const maxMatrix = 900;

    if (a.length > maxMatrix || b.length > maxMatrix) {
      const rows = [];
      let i = 0;
      let j = 0;
      while (i < a.length || j < b.length) {
        if (i < a.length && j < b.length && a[i] === b[j]) {
          rows.push({ type: "ctx", oldLn: i + 1, newLn: j + 1, text: a[i] });
          i++;
          j++;
        } else {
          if (i < a.length) {
            rows.push({ type: "del", oldLn: i + 1, newLn: "", text: a[i] });
            i++;
          }
          if (j < b.length) {
            rows.push({ type: "add", oldLn: "", newLn: j + 1, text: b[j] });
            j++;
          }
        }
      }
      return rows;
    }

    const m = a.length;
    const n = b.length;
    const dp = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }

    const rows = [];
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (a[i] === b[j]) {
        rows.push({ type: "ctx", oldLn: i + 1, newLn: j + 1, text: a[i] });
        i++;
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        rows.push({ type: "del", oldLn: i + 1, newLn: "", text: a[i] });
        i++;
      } else {
        rows.push({ type: "add", oldLn: "", newLn: j + 1, text: b[j] });
        j++;
      }
    }
    while (i < m) {
      rows.push({ type: "del", oldLn: i + 1, newLn: "", text: a[i] });
      i++;
    }
    while (j < n) {
      rows.push({ type: "add", oldLn: "", newLn: j + 1, text: b[j] });
      j++;
    }
    return rows;
  }

  function updatePendingDiffBadge() {
    const count = state.pendingDiffs.size;
    const badge = $("badgePendingDiffs");
    badge.textContent = String(count);
    badge.classList.toggle("hidden", count === 0);
  }

  function showDiff(diffObj, { focusTab = true } = {}) {
    if (!diffObj) return;
    state.diffHistory.set(diffObj.id, diffObj);
    state.activeDiffId = diffObj.id;

    $("diffEmpty").classList.add("hidden");
    $("diffContainer").classList.remove("hidden");
    $("diffFilePath").textContent = diffObj.path || "";

    const isPending = state.pendingDiffs.has(diffObj.id);
    const pill = $("diffStatusPill");
    if (isPending) {
      pill.className = "ag-pill amber";
      pill.textContent = "Pending Review";
    } else if (diffObj.status === "rejected") {
      pill.className = "ag-pill red";
      pill.textContent = "Rejected";
    } else {
      pill.className = "ag-pill emerald";
      pill.textContent = "Applied";
    }
    $("diffActionBar").classList.toggle("hidden", !isPending);

    const rows = computeLineDiff(diffObj.oldContent || "", diffObj.newContent || "");
    let added = 0;
    let removed = 0;
    const html = rows
      .map((r) => {
        if (r.type === "add") added++;
        if (r.type === "del") removed++;
        const sign = r.type === "add" ? "+" : r.type === "del" ? "-" : " ";
        return `<div class="ag-diff-row ${r.type}"><span class="ag-diff-num">${r.oldLn}</span><span class="ag-diff-num">${r.newLn}</span><span class="ag-diff-sign">${sign}</span><span>${escapeHtml(r.text)}</span></div>`;
      })
      .join("");

    $("diffStats").innerHTML = `<span class="text-emerald-400">+${added}</span> <span class="text-red-400">-${removed}</span>`;
    $("diffLines").innerHTML = html;

    if (focusTab) switchCenterView("diff");
  }

  // =========================================================================
  // ARTIFACTS & LIVE TASK CHECKLIST PARSER
  // =========================================================================

  const CODE_FILE_EXT_RE = /\.(html?|css|scss|less|js|mjs|cjs|ts|tsx|jsx|json|md|py|txt|svg|xml|yml|yaml|sql|sh|ps1)$/i;

  function langDefaultFilename(lang) {
    const l = String(lang || "").trim().toLowerCase();
    const map = {
      html: "index.html",
      htm: "index.html",
      css: "style.css",
      js: "script.js",
      javascript: "script.js",
      mjs: "script.mjs",
      ts: "script.ts",
      typescript: "script.ts",
      tsx: "App.tsx",
      jsx: "App.jsx",
      json: "data.json",
      py: "main.py",
      python: "main.py",
      md: "README.md",
      svg: "icon.svg",
      xml: "data.xml",
      sql: "query.sql"
    };
    return map[l] || "output.txt";
  }

  function cleanCandidatePath(raw) {
    const s = String(raw || "")
      .trim()
      .replace(/^["'`(<[]+/, "")
      .replace(/["'`>\])`:;,]+$/, "")
      .replace(/\\/g, "/")
      .replace(/^\.\/+/, "");
    if (!s || s.includes("..") || /^[a-zA-Z]:/.test(s) || s.startsWith("/")) return "";
    if (!CODE_FILE_EXT_RE.test(s)) return "";
    return s;
  }

  function detectSuggestedFilePath(prevLines, codeStr, lang) {
    // 1. Dò dòng tiêu đề / mô tả ngay trước khối code (VD: ### index.html, **`src/app.js`**, Tệp: style.css)
    for (let k = prevLines.length - 1; k >= Math.max(0, prevLines.length - 3); k--) {
      const line = String(prevLines[k] || "").trim();
      if (!line) continue;
      const backtickMatches = [...line.matchAll(/`([^`\n]+)`/g)];
      for (const m of backtickMatches.reverse()) {
        const hit = cleanCandidatePath(m[1]);
        if (hit) return { path: hit, explicit: true };
      }
      const tokenMatch = line.match(
        /(?:file|tệp|path|đường dẫn)?\s*[:\-]?\s*([A-Za-z0-9_.\-/\\]+\.(?:html?|css|scss|js|mjs|cjs|ts|tsx|jsx|json|md|py|txt|svg|xml|yml|yaml|sql))\b/i
      );
      if (tokenMatch) {
        const hit = cleanCandidatePath(tokenMatch[1]);
        if (hit) return { path: hit, explicit: true };
      }
      if (line.length > 0) break;
    }

    // 2. Dò comment dòng đầu bên trong code block (VD: // src/app.js, <!-- index.html -->, /* style.css */)
    const firstLine = String(codeStr || "").split(/\r?\n/)[0]?.trim() || "";
    const commentMatch = firstLine.match(
      /^(?:\/\/|#|\/\*|<!--)\s*(?:file|tệp|path)?\s*[:\-]?\s*([A-Za-z0-9_.\-/\\]+\.(?:html?|css|scss|js|mjs|cjs|ts|tsx|jsx|json|md|py|txt|svg|xml|yml|yaml|sql))(?:\s*\*\/|\s*-->)?$/i
    );
    if (commentMatch) {
      const hit = cleanCandidatePath(commentMatch[1]);
      if (hit) return { path: hit, explicit: true };
    }

    return { path: langDefaultFilename(lang), explicit: false };
  }

  function extractCodeBlocksFromMarkdown(md) {
    const raw = String(md || "").replace(/\r\n/g, "\n");
    const lines = raw.split("\n");
    const blocks = [];
    let inCode = false;
    let codeLang = "";
    let codeBuf = [];
    let prevLines = [];

    for (const line of lines) {
      if (line.trim().startsWith("```")) {
        if (!inCode) {
          inCode = true;
          codeLang = line.trim().slice(3).trim();
          codeBuf = [];
        } else {
          const content = codeBuf.join("\n");
          if (content.trim().length > 0 && !/^(?:xml)$/i.test(codeLang)) {
            const info = detectSuggestedFilePath(prevLines, content, codeLang);
            blocks.push({ path: info.path, explicit: info.explicit, lang: codeLang, content });
          }
          inCode = false;
          codeLang = "";
          codeBuf = [];
          prevLines = [];
        }
        continue;
      }
      if (inCode) {
        codeBuf.push(line);
      } else {
        prevLines.push(line);
        if (prevLines.length > 5) prevLines.shift();
      }
    }
    return blocks;
  }

  async function saveCodeToWorkspace(relPath, content, btn = null) {
    const clean = String(relPath || "").trim().replace(/\\/g, "/").replace(/^\.\/+/, "");
    if (!clean) return false;
    try {
      const res = await apiJson("/api/save", {
        method: "POST",
        body: JSON.stringify({ path: clean, content: String(content ?? ""), fromAgent: true })
      });
      if (btn) {
        const orig = btn.innerHTML;
        btn.classList.add("copied", "saved");
        btn.textContent = "Đã lưu ✓";
        setTimeout(() => {
          btn.classList.remove("copied");
          if (!btn.classList.contains("ag-apply-file-chip")) btn.innerHTML = orig;
        }, 1800);
      }
      if (res.syntax && !res.syntax.valid) {
        showToast(`Đã lưu ${clean} (Cảnh báo cú pháp: ${res.syntax.error})`, "warn", 4200);
      } else {
        showToast(`Đã lưu vào workspace: ${clean}`, "success", 2200);
      }
      return true;
    } catch (err) {
      showToast(`Lỗi lưu ${clean}: ${err.message}`, "error", 4000);
      return false;
    }
  }

  function renderMarkdownRich(md) {
    const raw = String(md || "").replace(/\r\n/g, "\n");
    const lines = raw.split("\n");
    const out = [];
    let inCode = false;
    let codeLang = "";
    let codeBuf = [];
    let prevContextLines = [];
    let inUl = false;

    const closeList = () => {
      if (inUl) {
        out.push("</ul>");
        inUl = false;
      }
    };

    const resolveWorkspaceFileRef = (rawToken) => {
      const cleaned = String(rawToken || "").trim().replace(/^@/, "");
      const m = cleaned.match(/^([a-zA-Z0-9_./-]+\.[a-zA-Z0-9]{1,8})(?::(\d+)(?:-\d+)?)?$/);
      if (!m) return null;
      const candidate = m[1].replace(/^\.\//, "");
      const line = m[2] ? Number(m[2]) : null;
      const files = state.flatFiles || [];
      if (files.includes(candidate)) return { path: candidate, line };
      const byBase = files.find((f) => f === candidate || f.endsWith(`/${candidate}`));
      return byBase ? { path: byBase, line } : null;
    };

    const inlineFormat = (text) =>
      escapeHtml(text)
        .replace(/\[([^\]]+)\]\(([^)]+)\)/g, (full, label, href) => {
          const cleanHref = String(href || "").replace(/^file:\/\/\//i, "").replace(/#L(\d+).*$/i, ":$1");
          const ref = resolveWorkspaceFileRef(cleanHref) || resolveWorkspaceFileRef(label);
          if (ref) {
            return `<button type="button" class="ag-file-ref-link" data-open-file="${escapeHtml(ref.path)}"${ref.line ? ` data-open-line="${ref.line}"` : ""} title="Mở ${escapeHtml(ref.path)} trong Code Editor">${label}</button>`;
          }
          if (/^https?:\/\//i.test(href)) {
            return `<a href="${href}" target="_blank" rel="noopener noreferrer" class="text-indigo-400 underline hover:text-indigo-300">${label}</a>`;
          }
          return full;
        })
        .replace(/`([^`]+)`/g, (_, code) => {
          const ref = resolveWorkspaceFileRef(code);
          if (ref) {
            return `<button type="button" class="ag-file-ref-link" data-open-file="${escapeHtml(ref.path)}"${ref.line ? ` data-open-line="${ref.line}"` : ""} title="Mở ${escapeHtml(ref.path)} trong Code Editor">${code}</button>`;
          }
          return `<code>${code}</code>`;
        })
        .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
        .replace(/\*([^*]+)\*/g, "<em>$1</em>");

    const renderCodeBlock = (codeStr, lang, contextLines) => {
      let rendered = escapeHtml(codeStr);
      if (window.hljs && lang && window.hljs.getLanguage(lang)) {
        try {
          rendered = window.hljs.highlight(codeStr, { language: lang, ignoreIllegals: true }).value;
        } catch {
          // Fallback
        }
      }
      const info = detectSuggestedFilePath(contextLines, codeStr, lang);
      const label = escapeHtml(info.explicit ? `${lang || "file"} · ${info.path}` : lang || "text");
      const safePathAttr = escapeHtml(info.path);
      return `<div class="ag-code-wrap"><div class="ag-code-head"><span>${label}</span><div class="ag-code-head-actions"><button type="button" class="ag-code-save-btn" data-suggested-path="${safePathAttr}" title="Ghi khối code này vào tệp trong workspace">Lưu file</button><button type="button" class="ag-code-copy-btn">Copy</button></div></div><pre><code>${rendered}</code></pre></div>`;
    };

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];

      if (line.trim().startsWith("```")) {
        closeList();
        if (!inCode) {
          inCode = true;
          codeLang = line.trim().slice(3).trim();
          codeBuf = [];
        } else {
          out.push(renderCodeBlock(codeBuf.join("\n"), codeLang, prevContextLines));
          inCode = false;
          codeLang = "";
          codeBuf = [];
          prevContextLines = [];
        }
        continue;
      }

      if (inCode) {
        codeBuf.push(line);
        continue;
      }

      prevContextLines.push(line);
      if (prevContextLines.length > 5) prevContextLines.shift();

      // GitHub-style Alerts: > [!NOTE] ...
      const alertMatch = line.match(/^>\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(.*)$/i);
      if (alertMatch) {
        closeList();
        const kind = alertMatch[1].toLowerCase();
        const bodyLines = [];
        if (alertMatch[2]) bodyLines.push(alertMatch[2]);
        while (i + 1 < lines.length && lines[i + 1].trim().startsWith(">")) {
          i++;
          bodyLines.push(lines[i].replace(/^>\s?/, ""));
        }
        out.push(
          `<div class="ag-md-alert ${kind}"><div class="ag-md-alert-title">${kind}</div><div>${bodyLines
            .map((l) => inlineFormat(l))
            .join("<br />")}</div></div>`
        );
        continue;
      }

      // Markdown Tables: | col1 | col2 |
      if (
        line.trim().startsWith("|") &&
        line.trim().endsWith("|") &&
        i + 1 < lines.length &&
        /^\s*\|[\s:\-|]+\|\s*$/.test(lines[i + 1])
      ) {
        closeList();
        const parseRow = (rowLine) =>
          rowLine
            .trim()
            .replace(/^\|/, "")
            .replace(/\|$/, "")
            .split("|")
            .map((c) => c.trim());
        const headers = parseRow(line);
        i++; // skip separator line
        const bodyRows = [];
        while (i + 1 < lines.length && lines[i + 1].trim().startsWith("|") && lines[i + 1].trim().endsWith("|")) {
          i++;
          bodyRows.push(parseRow(lines[i]));
        }
        const thead = `<thead><tr>${headers.map((h) => `<th>${inlineFormat(h)}</th>`).join("")}</tr></thead>`;
        const tbody = `<tbody>${bodyRows
          .map((r) => `<tr>${r.map((c) => `<td>${inlineFormat(c)}</td>`).join("")}</tr>`)
          .join("")}</tbody>`;
        out.push(`<div class="ag-md-table-wrap"><table class="ag-md-table">${thead}${tbody}</table></div>`);
        continue;
      }

      const h3 = line.match(/^###\s+(.*)$/);
      if (h3) {
        closeList();
        out.push(`<h3>${inlineFormat(h3[1])}</h3>`);
        continue;
      }
      const h2 = line.match(/^##\s+(.*)$/);
      if (h2) {
        closeList();
        out.push(`<h2>${inlineFormat(h2[1])}</h2>`);
        continue;
      }
      const h1 = line.match(/^#\s+(.*)$/);
      if (h1) {
        closeList();
        out.push(`<h1>${inlineFormat(h1[1])}</h1>`);
        continue;
      }

      const taskMatch = line.match(/^\s*[-*]\s+\[([ xX/])\]\s+(.*)$/);
      if (taskMatch) {
        if (!inUl) {
          out.push('<ul style="list-style:none;padding-left:4px;">');
          inUl = true;
        }
        const mark = taskMatch[1].toLowerCase();
        const badge =
          mark === "x"
            ? '<span class="text-emerald-400 font-mono mr-1.5">[✓]</span>'
            : mark === "/"
            ? '<span class="text-indigo-400 font-mono mr-1.5">[•]</span>'
            : '<span class="text-slate-500 font-mono mr-1.5">[ ]</span>';
        out.push(`<li>${badge}<span class="${mark === "x" ? "line-through text-slate-400" : ""}">${inlineFormat(taskMatch[2])}</span></li>`);
        continue;
      }

      const liMatch = line.match(/^\s*[-*]\s+(.*)$/);
      if (liMatch) {
        if (!inUl) {
          out.push("<ul>");
          inUl = true;
        }
        out.push(`<li>${inlineFormat(liMatch[1])}</li>`);
        continue;
      }

      if (!line.trim()) {
        closeList();
        continue;
      }

      closeList();
      out.push(`<p>${inlineFormat(line)}</p>`);
    }
    if (inCode && codeBuf.length > 0) {
      out.push(renderCodeBlock(codeBuf.join("\n"), codeLang, prevContextLines));
    }
    closeList();
    return out.join("\n");
  }

  function parseTaskChecklistFromArtifacts() {
    const taskArt = state.artifacts.find((a) => a.filename === "task.md");
    if (!taskArt || !taskArt.content) return [];
    const items = [];
    for (const line of taskArt.content.split(/\r?\n/)) {
      const m = line.match(/^\s*[-*]\s+\[([ xX/])\]\s+(.+)$/);
      if (m) {
        items.push({
          status: m[1].toLowerCase() === "x" ? "done" : m[1] === "/" ? "active" : "pending",
          label: m[2].trim()
        });
      }
    }
    return items;
  }

  function renderArtifactsUi() {
    const count = state.artifacts.length;
    const badge = $("badgeArtifacts");
    badge.textContent = String(count);
    badge.classList.toggle("hidden", count === 0);

    const strip = $("artifactTabsStrip");
    const sideList = $("sidebarArtifactsList");
    strip.innerHTML = "";
    sideList.innerHTML = "";

    if (count === 0) {
      $("artifactEmpty").classList.remove("hidden");
      $("artifactContent").classList.add("hidden");
      $("btnApprovePlan").classList.add("hidden");
      sideList.innerHTML = `<div class="p-3 text-xs text-slate-500 text-center">Chưa có Artifact nào.</div>`;
      renderProgressCard();
      return;
    }

    if (!state.activeArtifactFile || !state.artifacts.some((a) => a.filename === state.activeArtifactFile)) {
      state.activeArtifactFile = state.artifacts[0].filename;
    }

    for (const art of state.artifacts) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `ag-artifact-pill ${state.activeArtifactFile === art.filename ? "active" : ""}`;
      btn.textContent = art.filename;
      btn.addEventListener("click", () => {
        state.activeArtifactFile = art.filename;
        renderArtifactsUi();
      });
      strip.appendChild(btn);

      const sBtn = document.createElement("button");
      sBtn.type = "button";
      sBtn.className = "ag-problem-row";
      sBtn.innerHTML = `
        <i data-lucide="file-text" class="w-3.5 h-3.5 text-indigo-400 shrink-0"></i>
        <span class="font-mono text-xs text-slate-200 truncate flex-1">${escapeHtml(art.filename)}</span>
        <span class="text-[10px] text-slate-500">${formatTime(art.updatedAt)}</span>
      `;
      sBtn.addEventListener("click", () => {
        state.activeArtifactFile = art.filename;
        renderArtifactsUi();
        switchCenterView("artifacts");
      });
      sideList.appendChild(sBtn);
    }

    const active = state.artifacts.find((a) => a.filename === state.activeArtifactFile);
    $("artifactEmpty").classList.add("hidden");
    $("artifactContent").classList.remove("hidden");
    $("artifactContent").innerHTML = renderMarkdownRich(active?.content || "");
    $("btnApprovePlan").classList.toggle("hidden", active?.filename !== "implementation_plan.md");

    renderProgressCard();
    refreshIcons();
  }

  // =========================================================================
  // ASSET & SPRITE SHEET INSPECTOR
  // =========================================================================

  async function openSpriteInspector(relPath) {
    try {
      const info = await apiJson(`/api/asset-info?path=${encodeURIComponent(relPath)}`);
      state.spriteAsset = info;
      switchCenterView("sprite");

      $("spriteEmpty").classList.add("hidden");
      $("spriteContainer").classList.remove("hidden");
      $("spriteFilePath").textContent = info.path;

      const isAudio = AUDIO_EXTS.has(info.ext);
      $("spriteImageControls").classList.toggle("hidden", isAudio);
      $("spriteCanvasStage").classList.toggle("hidden", isAudio);
      $("spriteAudioStage").classList.toggle("hidden", !isAudio);

      const alphaBadge = $("spriteAlphaBadge");
      if (isAudio) {
        alphaBadge.classList.add("hidden");
        $("spriteMetaStrip").innerHTML = `<span>Loại: Audio (${escapeHtml(info.ext)})</span><span>Dung lượng: ${formatBytes(info.bytes)}</span>`;
        $("spriteAudioTitle").textContent = info.path;
        $("spriteAudioPlayer").src = `${info.rawUrl}?t=${Date.now()}`;
        return;
      }

      if (info.png && info.png.valid) {
        alphaBadge.classList.remove("hidden");
        if (info.png.hasAlphaChannel && !info.png.opaqueCornersWarning) {
          alphaBadge.className = "ag-pill emerald";
          alphaBadge.textContent = "Alpha Transparent OK";
        } else if (!info.png.hasAlphaChannel) {
          alphaBadge.className = "ag-pill red";
          alphaBadge.textContent = "Thiếu kênh Alpha";
        } else {
          alphaBadge.className = "ag-pill amber";
          alphaBadge.textContent = "Cảnh báo nền đặc 4 góc";
        }
      } else {
        alphaBadge.classList.add("hidden");
      }

      const img = new Image();
      img.onload = () => {
        state.spriteImageObj = img;
        drawSpriteCanvas();
      };
      img.src = `${info.rawUrl}?t=${Date.now()}`;
    } catch (err) {
      showToast(err.message, "error");
    }
  }

  function getSelectedSpriteGrid() {
    const val = $("spriteGridSelect").value;
    if (val === "custom") return Math.max(0, Number($("spriteGridCustom").value) || 0);
    return Number(val) || 0;
  }

  function drawSpriteCanvas() {
    const img = state.spriteImageObj;
    const info = state.spriteAsset;
    if (!img || !info) return;

    const zoom = (Number($("spriteZoomRange").value) || 100) / 100;
    $("spriteZoomLabel").textContent = `${Math.round(zoom * 100)}%`;

    const grid = getSelectedSpriteGrid();
    const w = Math.max(1, Math.round(img.naturalWidth * zoom));
    const h = Math.max(1, Math.round(img.naturalHeight * zoom));

    const canvas = $("spriteCanvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);

    let gridText = "Lưới: Tắt";
    if (grid > 0) {
      const cols = img.naturalWidth / grid;
      const rows = img.naturalHeight / grid;
      const divisible = Number.isInteger(cols) && Number.isInteger(rows);
      gridText = `Lưới ${grid}×${grid}: ${cols.toFixed(divisible ? 0 : 2)} cột × ${rows.toFixed(divisible ? 0 : 2)} hàng ${divisible ? "(Chuẩn)" : "(Lẻ!)"}`;

      ctx.strokeStyle = divisible ? "rgba(52, 211, 153, 0.72)" : "rgba(245, 158, 11, 0.8)";
      ctx.lineWidth = 1;
      for (let x = grid; x < img.naturalWidth; x += grid) {
        const px = Math.round(x * zoom) + 0.5;
        ctx.beginPath();
        ctx.moveTo(px, 0);
        ctx.lineTo(px, h);
        ctx.stroke();
      }
      for (let y = grid; y < img.naturalHeight; y += grid) {
        const py = Math.round(y * zoom) + 0.5;
        ctx.beginPath();
        ctx.moveTo(0, py);
        ctx.lineTo(w, py);
        ctx.stroke();
      }
    }

    $("spriteMetaStrip").innerHTML = `
      <span>Kích thước: <strong class="text-slate-100">${img.naturalWidth}×${img.naturalHeight}px</strong></span>
      <span>Dung lượng: ${formatBytes(info.bytes)}</span>
      <span>${escapeHtml(gridText)}</span>
    `;
  }

  // =========================================================================
  // LIVE PREVIEW & TELEMETRY
  // =========================================================================

  function reloadPreview(entryOverride = null) {
    if (entryOverride !== null) $("previewEntryInput").value = entryOverride;
    const entry = ($("previewEntryInput").value || "index.html").replace(/^\/+/, "");
    state.telemetry = { fps: 0, avgFrameMs: 0, errors: [], failedResources: [], canvases: [] };
    updateTelemetryHud();
    $("previewFrame").src = `/preview/${encodeURI(entry)}?t=${Date.now()}`;
  }

  function updateTelemetryHud() {
    const t = state.telemetry;
    const fpsStr = t.fps ? `${Math.round(t.fps)}` : "--";
    $("hudFps").textContent = fpsStr;
    $("hudFrameMs").textContent = t.avgFrameMs ? `${t.avgFrameMs.toFixed(1)}ms` : "--";
    $("hudErrors").textContent = String(t.errors.length);
    $("hudErrors").className = t.errors.length > 0 ? "text-red-400" : "text-slate-200";
    $("hud404").textContent = String(t.failedResources.length);
    $("hud404").className = t.failedResources.length > 0 ? "text-amber-400" : "text-slate-200";

    const fpsBadge = $("badgePreviewFps");
    if (t.fps > 0) {
      fpsBadge.textContent = `${Math.round(t.fps)} FPS`;
      fpsBadge.classList.remove("hidden");
    } else {
      fpsBadge.classList.add("hidden");
    }
  }

  function requestPreviewSnapshot() {
    return new Promise((resolve) => {
      const frame = $("previewFrame");
      if (!frame || !frame.contentWindow) {
        resolve(null);
        return;
      }
      const reqId = `snap-${Date.now()}`;
      const timer = setTimeout(() => {
        window.removeEventListener("message", handler);
        resolve(null);
      }, 1500);
      const handler = (ev) => {
        if (ev.data && ev.data.source === "gemini-ide-telemetry" && ev.data.type === "SNAPSHOT_RESULT" && ev.data.reqId === reqId) {
          clearTimeout(timer);
          window.removeEventListener("message", handler);
          resolve(ev.data.dataUrl || null);
        }
      };
      window.addEventListener("message", handler);
      frame.contentWindow.postMessage({ type: "CAPTURE_SNAPSHOT", reqId }, "*");
    });
  }

  window.addEventListener("message", (ev) => {
    const msg = ev.data;
    if (!msg || msg.source !== "gemini-ide-telemetry") return;
    if (msg.type === "METRICS") {
      state.telemetry.fps = Number(msg.fps) || 0;
      state.telemetry.avgFrameMs = Number(msg.avgFrameMs) || 0;
      if (Array.isArray(msg.canvases)) state.telemetry.canvases = msg.canvases;
      updateTelemetryHud();
    } else if (msg.type === "ERROR") {
      state.telemetry.errors.push(msg.detail || msg.message || "Runtime error");
      updateTelemetryHud();
      addProblem(`preview-err-${state.telemetry.errors.length}`, {
        severity: "error",
        file: $("previewEntryInput").value || "index.html",
        line: 0,
        message: `[Preview] ${msg.detail || msg.message}`
      });
    } else if (msg.type === "RESOURCE_404") {
      state.telemetry.failedResources.push(msg.url || "404 resource");
      updateTelemetryHud();
      addProblem(`preview-404-${msg.url}`, {
        severity: "warn",
        file: $("previewEntryInput").value || "index.html",
        line: 0,
        message: `[Preview 404] ${msg.url}`
      });
    }
  });

  function handleInspectRuntimeRequest(msg) {
    switchCenterView("preview");
    const entry = String(msg.entry || "index.html").replace(/^\/+/, "");
    const duration = Math.max(800, Math.min(10000, Number(msg.durationMs) || 2500));
    reloadPreview(entry);

    setTimeout(async () => {
      sendWs({
        type: "INSPECT_RUNTIME_RESULT",
        id: msg.id,
        report: {
          url: msg.url || `/preview/${entry}`,
          fps: state.telemetry.fps,
          avgFrameMs: state.telemetry.avgFrameMs,
          errors: state.telemetry.errors.slice(0, 30),
          failedResources: state.telemetry.failedResources.slice(0, 30),
          canvases: state.telemetry.canvases
        }
      });
    }, duration);
  }

  // =========================================================================
  // BOTTOM DRAWER: INTERACTIVE TERMINAL, PROBLEMS, BRIDGE LOGS, BG PROCESSES
  // =========================================================================

  function appendLogEntry(entry) {
    const list = entry.channel === "bridge" ? $("bridgeLogList") : $("terminalLogList");
    if (!list) return;
    const row = document.createElement("div");
    row.className = `ag-log-line ${entry.level || "info"}`;
    row.innerHTML = `<span class="ag-log-time">${formatTime(entry.ts)}</span><span>${escapeHtml(entry.text)}</span>`;
    list.appendChild(row);
    while (list.children.length > 400) list.firstElementChild.remove();
    list.scrollTop = list.scrollHeight;
  }

  async function executeInteractiveTerminalCommand(cmd) {
    const trimmed = String(cmd || "").trim();
    if (!trimmed) return;
    state.termHistory.unshift(trimmed);
    if (state.termHistory.length > 50) state.termHistory.pop();
    state.termHistoryIdx = -1;
    $("terminalCmdInput").value = "";
    try {
      await apiJson("/api/terminal/exec", {
        method: "POST",
        body: JSON.stringify({ command: trimmed })
      });
    } catch (err) {
      appendLogEntry({ channel: "terminal", level: "error", text: err.message, ts: Date.now() });
    }
  }

  function addProblem(key, item) {
    state.problems.set(key, item);
    renderProblems();
  }

  function syncFileProblem(relPath, syntax) {
    const key = `syntax:${relPath}`;
    if (syntax && syntax.ok === false) {
      state.problems.set(key, {
        severity: "error",
        file: relPath,
        line: syntax.line || 1,
        message: `[Syntax Guard] ${syntax.error || "Lỗi cú pháp"}`
      });
    } else {
      state.problems.delete(key);
    }
    renderProblems();
  }

  function renderProblems() {
    const count = state.problems.size;
    const badge = $("badgeProblems");
    badge.textContent = String(count);
    badge.classList.toggle("hidden", count === 0);
    $("sbProblemsText").textContent = `${count} problem${count === 1 ? "" : "s"}`;

    const list = $("problemsList");
    list.innerHTML = "";
    if (count === 0) {
      list.innerHTML = `<div class="p-4 text-xs text-slate-500 text-center">Không phát hiện lỗi cú pháp hay cảnh báo runtime nào.</div>`;
      return;
    }
    for (const item of state.problems.values()) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "ag-problem-row";
      const iconColor = item.severity === "error" ? "text-red-400" : "text-amber-400";
      btn.innerHTML = `
        <i data-lucide="${item.severity === "error" ? "x-circle" : "alert-triangle"}" class="w-3.5 h-3.5 ${iconColor} shrink-0"></i>
        <span class="font-mono text-[11px] text-indigo-300 shrink-0">${escapeHtml(item.file)}${item.line ? `:${item.line}` : ""}</span>
        <span class="text-xs text-slate-300 truncate">${escapeHtml(item.message)}</span>
      `;
      btn.addEventListener("click", () => {
        if (item.file) openWorkspacePath(item.file, item.line || null);
      });
      list.appendChild(btn);
    }
    refreshIcons();
  }

  function renderBgProcesses() {
    const count = state.bgProcesses.filter((p) => p.running).length;
    const badge = $("badgeBgProcs");
    badge.textContent = String(count);
    badge.classList.toggle("hidden", count === 0);

    const list = $("bgProcessesList");
    list.innerHTML = "";
    if (state.bgProcesses.length === 0) {
      list.innerHTML = `<div class="p-4 text-xs text-slate-500 text-center">Chưa có tiến trình chạy nền nào.</div>`;
      return;
    }
    for (const p of state.bgProcesses) {
      const row = document.createElement("div");
      row.className = "ag-cp-card flex items-center justify-between gap-3";
      row.innerHTML = `
        <div class="min-w-0">
          <div class="font-mono text-xs text-slate-200 truncate">${escapeHtml(p.command)}</div>
          <div class="text-[11px] text-slate-400">PID: ${p.pid || "?"} · ${p.running ? '<span class="text-emerald-400">Running</span>' : `Exited (${p.exitCode})`}</div>
        </div>
        ${p.running ? `<button class="ag-btn-danger text-[11px]" data-stop="${escapeHtml(p.id)}" type="button">Stop</button>` : ""}
      `;
      row.querySelector("[data-stop]")?.addEventListener("click", async () => {
        try {
          const res = await apiJson("/api/bg-processes/stop", {
            method: "POST",
            body: JSON.stringify({ id: p.id })
          });
          state.bgProcesses = res.processes || [];
          renderBgProcesses();
        } catch (err) {
          showToast(err.message, "error");
        }
      });
      list.appendChild(row);
    }
  }

  // =========================================================================
  // CHECKPOINTS & KNOWLEDGE (RULES / REPO MAP / MEMORY)
  // =========================================================================

  function renderCheckpoints() {
    const list = $("checkpointsList");
    const badge = $("railCheckpointCount");
    badge.textContent = String(state.checkpoints.length);
    badge.classList.toggle("hidden", state.checkpoints.length === 0);

    list.innerHTML = "";
    if (state.checkpoints.length === 0) {
      list.innerHTML = `<div class="p-4 text-xs text-slate-500 text-center">Chưa có mốc sao lưu nào.</div>`;
      return;
    }

    for (const cp of state.checkpoints) {
      const card = document.createElement("div");
      card.className = "ag-cp-card space-y-1.5";
      const files = (cp.files || []).map((f) => f.path || f).slice(0, 4);
      card.innerHTML = `
        <div class="flex items-start justify-between gap-2">
          <div class="min-w-0">
            <div class="text-xs font-medium text-slate-200 truncate" title="${escapeHtml(cp.label || cp.id)}">${escapeHtml(cp.label || cp.id)}</div>
            <div class="text-[10.5px] text-slate-500 font-mono">${formatTime(cp.createdAt)} · ${cp.fileCount || files.length} tệp</div>
          </div>
          <button type="button" class="ag-btn-ghost text-[11px] py-0.5 px-2 shrink-0" data-rb="${escapeHtml(cp.id)}">↺ Rollback</button>
        </div>
        ${files.length ? `<div class="font-mono text-[10.5px] text-slate-400 truncate">${escapeHtml(files.join(", "))}</div>` : ""}
      `;
      card.querySelector("[data-rb]")?.addEventListener("click", async () => {
        if (!window.confirm(`Khôi phục các tệp về mốc "${cp.label || cp.id}"?`)) return;
        try {
          const res = await apiJson("/api/checkpoints/rollback", {
            method: "POST",
            body: JSON.stringify({ id: cp.id })
          });
          showToast(`Đã hoàn tác ${(res.restored || []).length} tệp.`, "success");
        } catch (err) {
          showToast(err.message, "error");
        }
      });
      list.appendChild(card);
    }
  }

  // =========================================================================
  // DESKTOP NOTIFICATION & SOUND ALERTS (Web Audio API — zero external assets)
  // =========================================================================
  const ALERTS_STORAGE_KEY = "ag_alerts_enabled";
  let alertsEnabled = true;
  try {
    const savedAlert = localStorage.getItem(ALERTS_STORAGE_KEY);
    if (savedAlert === "0") alertsEnabled = false;
  } catch {
    // Bỏ qua.
  }

  let sharedAudioCtx = null;
  function playAlertTone(kind = "done") {
    if (!alertsEnabled) return;
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      if (!sharedAudioCtx) sharedAudioCtx = new AudioCtx();
      if (sharedAudioCtx.state === "suspended") sharedAudioCtx.resume().catch(() => {});
      const now = sharedAudioCtx.currentTime;
      const notes =
        kind === "error"
          ? [
              { freq: 330, start: 0, dur: 0.14 },
              { freq: 262, start: 0.16, dur: 0.18 }
            ]
          : kind === "approval"
          ? [
              { freq: 587.33, start: 0, dur: 0.11 },
              { freq: 783.99, start: 0.13, dur: 0.16 }
            ]
          : [
              { freq: 523.25, start: 0, dur: 0.11 },
              { freq: 659.25, start: 0.12, dur: 0.18 }
            ];
      for (const n of notes) {
        const osc = sharedAudioCtx.createOscillator();
        const gain = sharedAudioCtx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(n.freq, now + n.start);
        gain.gain.setValueAtTime(0.001, now + n.start);
        gain.gain.exponentialRampToValueAtTime(0.08, now + n.start + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + n.start + n.dur);
        osc.connect(gain);
        gain.connect(sharedAudioCtx.destination);
        osc.start(now + n.start);
        osc.stop(now + n.start + n.dur + 0.02);
      }
    } catch {
      // Bỏ qua nếu trình duyệt chưa cho phép audio.
    }
  }

  function notifyAgentEvent(kind, title, body) {
    if (!alertsEnabled) return;
    playAlertTone(kind);
    try {
      if (document.hidden && "Notification" in window && Notification.permission === "granted") {
        new Notification(title, { body: String(body || "").slice(0, 140), silent: true });
      }
    } catch {
      // Bỏ qua.
    }
  }

  function updateAlertsBtnUi() {
    const btn = $("btnToggleAlerts");
    if (!btn) return;
    btn.classList.toggle("text-indigo-400", alertsEnabled);
    btn.classList.toggle("text-slate-500", !alertsEnabled);
    btn.innerHTML = `<i data-lucide="${alertsEnabled ? "bell" : "bell-off"}" class="w-3.5 h-3.5"></i>`;
    if (window.lucide) window.lucide.createIcons();
  }

  function renderAnalyticsPanel() {
    const mem = state.memory || {};
    const stats = mem.stats || {};
    const analytics = mem.analytics || {};
    const byModel = analytics.byModel || {};
    const recentRuns = Array.isArray(analytics.recentRuns) ? analytics.recentRuns : [];

    const kpiGrid = $("analyticsKpiGrid");
    if (kpiGrid) {
      const totalTokens = (stats.totalPromptTokens || 0) + (state.agent?.tokenStats?.totalPromptTokens || 0);
      const savedTokens = (stats.totalSavedTokens || 0) + (state.agent?.tokenStats?.savedTokens || 0);
      const kpis = [
        { label: "Tổng phiên", value: stats.totalRuns || 0, accent: "text-slate-100" },
        { label: "Tự sửa lỗi", value: stats.autoFixedErrors || 0, accent: "text-emerald-300" },
        { label: "Token dùng", value: `~${totalTokens.toLocaleString()}`, accent: "text-indigo-300" },
        { label: "Đã tiết kiệm", value: `~${savedTokens.toLocaleString()}`, accent: "text-amber-300" }
      ];
      kpiGrid.innerHTML = kpis
        .map(
          (k) => `<div class="rounded-lg border border-white/[0.07] bg-white/[0.02] px-2.5 py-2">
            <div class="text-[10px] text-slate-500">${k.label}</div>
            <div class="text-sm font-semibold font-mono ${k.accent} mt-0.5">${k.value}</div>
          </div>`
        )
        .join("");
    }

    const barsEl = $("analyticsModelBars");
    if (barsEl) {
      const entries = Object.entries(byModel);
      if (entries.length === 0) {
        barsEl.innerHTML = '<div class="text-[11px] text-slate-500 italic">Chưa có dữ liệu tốc độ model.</div>';
      } else {
        const maxAvg = Math.max(...entries.map(([, v]) => v.avgMs || 1), 1000);
        barsEl.innerHTML = entries
          .map(([name, v]) => {
            const sec = ((v.avgMs || 0) / 1000).toFixed(1);
            const pct = Math.min(100, Math.max(10, Math.round(((v.avgMs || 0) / maxAvg) * 100)));
            return `<div class="rounded-md border border-white/[0.06] bg-white/[0.02] p-2 text-[10.5px] space-y-1">
              <div class="flex items-center justify-between gap-2">
                <span class="text-slate-200 font-medium truncate">${escapeHtml(name)}</span>
                <span class="font-mono text-indigo-300 shrink-0">${sec}s/lượt (${v.calls || 0})</span>
              </div>
              <div class="h-1.5 rounded-full bg-white/[0.06] overflow-hidden">
                <div class="h-full rounded-full bg-indigo-500/80" style="width:${pct}%"></div>
              </div>
            </div>`;
          })
          .join("");
      }
    }

    const runsEl = $("analyticsRecentRuns");
    if (runsEl) {
      if (recentRuns.length === 0) {
        runsEl.innerHTML = '<div class="text-[11px] text-slate-500 italic">Chưa có phiên hoàn tất nào.</div>';
      } else {
        runsEl.innerHTML = recentRuns
          .slice(0, 8)
          .map((r) => {
            const sec = ((r.durationMs || 0) / 1000).toFixed(1);
            const dot = r.ok ? "text-emerald-400" : "text-rose-400";
            return `<div class="rounded-md border border-white/[0.06] bg-white/[0.02] px-2 py-1.5 text-[10.5px]">
              <div class="flex items-center justify-between gap-1.5">
                <span class="truncate text-slate-200"><span class="${dot}">●</span> ${escapeHtml(r.task || "(Không tiêu đề)")}</span>
                <span class="font-mono text-[10px] text-slate-400 shrink-0">${sec}s</span>
              </div>
              <div class="text-[9.5px] text-slate-500 mt-0.5">${escapeHtml(r.model || "Gemini")} · ${r.steps || 1} bước · ~${r.tokens || 0} tok</div>
            </div>`;
          })
          .join("");
      }
    }
  }

  function renderMemoryPanel() {
    const mem = state.memory || {};
    const stats = mem.stats || {};
    const lessons = Array.isArray(mem.lessons) ? mem.lessons : [];

    const statsBar = $("memoryStatsBar");
    if (statsBar) {
      statsBar.innerHTML =
        `<span class="px-1.5 py-0.5 rounded bg-white/[0.04] border border-white/[0.06]">Phiên: <b class="text-slate-200">${stats.totalRuns || 0}</b></span>` +
        `<span class="px-1.5 py-0.5 rounded bg-emerald-500/10 border border-emerald-500/20 text-emerald-300">Tự sửa lỗi: <b>${stats.autoFixedErrors || 0}</b></span>` +
        `<span class="px-1.5 py-0.5 rounded bg-indigo-500/10 border border-indigo-500/20 text-indigo-300">Bài học: <b>${lessons.length}</b></span>`;
    }

    const profileBox = $("memoryProfileBox");
    if (profileBox) {
      const prof = mem.profile;
      if (prof && prof.summary) {
        profileBox.classList.remove("hidden");
        const stackBadges = (prof.stack || [])
          .slice(0, 6)
          .map((s) => `<span class="px-1.5 py-0.2 rounded bg-indigo-500/15 text-indigo-300 font-mono text-[9.5px]">${escapeHtml(s)}</span>`)
          .join(" ");
        const verifyLine = prof.verifyCommands?.length
          ? `<div class="text-slate-400 mt-0.5">Kiểm chứng: <code class="text-emerald-300">${escapeHtml(prof.verifyCommands.join(" | "))}</code></div>`
          : "";
        profileBox.innerHTML = `<div class="flex flex-wrap gap-1 mb-1">${stackBadges}</div><div class="text-slate-300">${escapeHtml(prof.summary)}</div>${verifyLine}`;
      } else {
        profileBox.classList.add("hidden");
      }
    }

    const listEl = $("memoryLessonsList");
    if (listEl) {
      listEl.innerHTML = "";
      if (lessons.length === 0) {
        listEl.innerHTML =
          '<div class="text-[11px] text-slate-500 italic">Chưa có bài học nào. Agent sẽ tự rút kinh nghiệm khi gặp lỗi hoặc bạn có thể dạy thêm bằng ô trên / lệnh <code>/learn</code>.</div>';
      } else {
        for (const item of lessons) {
          const card = document.createElement("div");
          card.className = "rounded-lg border border-white/[0.07] bg-white/[0.02] p-2 text-[11px] space-y-1";
          const srcLabel = item.source === "user" ? "Bạn dạy" : item.source === "agent" ? "Agent" : "Tự học";
          card.innerHTML = `
            <div class="flex items-center justify-between gap-1.5">
              <div class="flex items-center gap-1">
                <span class="px-1.5 py-0.2 rounded bg-indigo-500/15 text-indigo-300 font-mono text-[10px]">${escapeHtml(item.category || "pattern")}</span>
                <span class="text-[10px] text-slate-500">${escapeHtml(srcLabel)} · ×${item.hits || 1}</span>
              </div>
              <button type="button" class="ag-lesson-del text-slate-500 hover:text-rose-400 text-[10px] px-1" title="Xóa bài học">✕</button>
            </div>
            <div class="text-slate-200 leading-snug">${escapeHtml(item.lesson || "")}</div>
          `;
          card.querySelector(".ag-lesson-del")?.addEventListener("click", async () => {
            try {
              const res = await apiJson("/api/memory/lesson", {
                method: "DELETE",
                body: JSON.stringify({ id: item.id })
              });
              state.memory = res.memory || state.memory;
              renderMemoryPanel();
              showToast("Đã xóa bài học.", "info");
            } catch (err) {
              showToast(err.message, "error");
            }
          });
          listEl.appendChild(card);
        }
      }
    }

    const pre = $("memoryJsonPre");
    if (pre) pre.textContent = JSON.stringify(mem, null, 2);
    renderAnalyticsPanel();
  }

  function renderKnowledge() {
    $("rulesTextarea").value = state.rules || "";
    $("repoMapPre").textContent = state.repoMap || "(Chưa có bản đồ dự án)";
    renderMemoryPanel();
  }

  // =========================================================================
  // AGENT STATE, PIPELINE TRACKER, LOCAL PERMISSIONS, MODE & MODEL POPOVERS
  // =========================================================================

  function updateBridgeUi() {
    const pill = $("bridgeStatusPill");
    const online = state.extensionConnected;
    pill.classList.toggle("online", online);
    pill.classList.toggle("offline", !online);
    $("bridgeStatusText").textContent = online ? "Gemini Online" : "Waiting Extension";
    $("sbBridgeDot").className = `ag-sb-dot ${online ? "online" : "offline"}`;
    $("sbBridgeText").textContent = online ? "Gemini Web Online" : "Bridge Offline";
  }

  function renderLocalSessions() {
    const listEl = $("localSessionsList");
    if (!listEl) return;
    const sessions = Array.isArray(state.sessions) ? state.sessions : [];
    if (sessions.length === 0) {
      listEl.innerHTML = '<div class="px-2.5 py-2 text-[11px] text-slate-500">Chưa có phiên đã lưu.</div>';
      return;
    }
    listEl.innerHTML = "";
    for (const s of sessions) {
      const active = s.id === state.activeSessionId;
      const row = document.createElement("div");
      row.className = `flex items-center justify-between gap-1.5 rounded-md px-2 py-1.5 text-[11px] cursor-pointer transition ${
        active ? "bg-indigo-500/20 text-indigo-200 border border-indigo-400/25" : "hover:bg-white/[0.05] text-slate-300"
      }`;
      row.innerHTML = `
        <div class="min-w-0 flex-1">
          <div class="truncate font-medium">${escapeHtml(s.title || "Phiên chat")}</div>
          <div class="text-[9.5px] text-slate-500">${s.messageCount || 0} tin nhắn</div>
        </div>
        <button type="button" class="ag-sess-del text-slate-500 hover:text-rose-400 px-1 text-[10px]" title="Xóa phiên này">✕</button>
      `;
      row.addEventListener("click", async (e) => {
        if (e.target.closest(".ag-sess-del")) return;
        closeAllPopovers();
        try {
          await apiJson("/api/sessions/load", { method: "POST", body: JSON.stringify({ id: s.id }) });
          showToast(`Đã mở lại phiên: ${s.title || "Phiên chat"}`, "success");
        } catch (err) {
          showToast(err.message, "error");
        }
      });
      row.querySelector(".ag-sess-del")?.addEventListener("click", async (e) => {
        e.stopPropagation();
        try {
          await apiJson("/api/sessions", { method: "DELETE", body: JSON.stringify({ id: s.id }) });
          showToast("Đã xóa phiên chat đã lưu.", "info");
        } catch (err) {
          showToast(err.message, "error");
        }
      });
      listEl.appendChild(row);
    }
  }

  function renderChatsDropdown() {
    const labelEl = $("chatTriggerLabel");
    const listEl = $("chatOptionsList");
    const isNewChat = state.activeChatId === "new-chat";
    const activeChat = isNewChat
      ? null
      : state.chats.find((c) => c.active) ||
        state.chats.find((c) => state.activeChatId && c.id === state.activeChatId) ||
        null;

    if (isNewChat) {
      labelEl.textContent = state.activeChatTitle || "Cuộc trò chuyện mới";
    } else if (activeChat) {
      labelEl.textContent = activeChat.title;
    } else if (state.activeChatTitle) {
      labelEl.textContent = state.activeChatTitle;
    } else if (state.chats.length > 0) {
      labelEl.textContent = "Cuộc trò chuyện mới";
    } else {
      labelEl.textContent = state.extensionConnected ? "Bấm 🔄 để đồng bộ Top 10 Chat" : "Chưa kết nối Gemini Web";
    }

    listEl.innerHTML = "";
    if (!state.chats || state.chats.length === 0) {
      listEl.innerHTML = `<div class="px-3 py-3 text-xs text-slate-400">Chưa có danh sách chat. Bấm "Đồng bộ" để quét Top 10 đoạn chat từ Gemini Web.</div>`;
    } else {
      for (const c of state.chats) {
        const isActive = Boolean(c.active) || Boolean(state.activeChatId && c.id === state.activeChatId);
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = `ag-menu-option ${isActive ? "selected" : ""}`;
        btn.innerHTML = `
          <span class="ag-menu-icon"><i data-lucide="message-square" class="w-3.5 h-3.5"></i></span>
          <span class="ag-menu-body">
            <span class="ag-menu-title truncate">${escapeHtml(c.title)}</span>
          </span>
          <i data-lucide="check" class="ag-menu-check w-4 h-4"></i>
        `;
        btn.addEventListener("click", () => {
          closeAllPopovers();
          sendWs({
            type: "SELECT_CHAT",
            chatId: c.id,
            index: typeof c.index === "number" ? c.index : null,
            title: c.title,
            href: c.href || ""
          });
          showToast(`Đang chuyển sang "${c.title}"...`, "info", 1800);
        });
        listEl.appendChild(btn);
      }
    }

    populateRoutingChatSelects();
    refreshIcons();
  }

  function geminiSparkleSvg(gradId, size = 14) {
    return `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" aria-hidden="true"><defs><linearGradient id="${gradId}" x1="0" y1="0" x2="24" y2="24" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#4285F4" /><stop offset="38%" stop-color="#34A853" /><stop offset="70%" stop-color="#FBBC05" /><stop offset="100%" stop-color="#EA4335" /></linearGradient></defs><path d="M12 1.5C12.8 7.5 16.5 11.2 22.5 12C16.5 12.8 12.8 16.5 12 22.5C11.2 16.5 7.5 12.8 1.5 12C7.5 11.2 11.2 7.5 12 1.5Z" fill="url(#${gradId})" /></svg>`;
  }

  function parseModelDisplayParts(m) {
    const rawName = String(m.name || "").trim();
    const rawDesc = String(m.description || "").trim();
    const isNew = /\bnew\b|\bmới\b/i.test(`${rawName} ${rawDesc}`);
    const levelMatch = `${rawName} ${rawDesc}`.match(/\b(extra\s*high|low|medium|high|minimal|max)\b/i);
    const levelLabel = levelMatch
      ? levelMatch[1].replace(/\s+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase())
      : "";
    const shortSub = levelLabel || (rawDesc && rawDesc.length <= 20 ? rawDesc : "");
    return {
      title: rawName || "Gemini",
      sub: shortSub,
      isNew,
      tooltip: rawDesc || m.lockReason || rawName
    };
  }

  function renderCurrentModelUi() {
    const label = state.currentModel || "Gemini Web";
    const triggerLabel = $("modelTriggerLabel");
    if (triggerLabel) triggerLabel.textContent = label;
    const sbModel = $("sbModel");
    if (sbModel) sbModel.textContent = label;
    renderModelPopover();
    refreshIcons();
  }

  const BAD_MODEL_ITEM_RE = /\b(upload\s*files?|add\s*from\s*drive|import\s*code|google\s*drive|photos|camera|record|microphone|tải\s*tệp|thêm\s*từ\s*drive|nhập\s*mã)\b/i;

  const DEFAULT_GEMINI_MODELS = [
    {
      index: 0,
      name: "Auto",
      description: "Adapts to your needs",
      aliases: ["Auto", "Adapts to your needs"]
    },
    {
      index: 1,
      name: "4 Hydrogen",
      description: "Everyday help",
      aliases: ["4 Hydrogen", "Hydrogen", "Everyday help"]
    },
    {
      index: 2,
      name: "4 Neon",
      description: "Deeper analysis",
      aliases: ["4 Neon", "Neon", "Deeper analysis"]
    },
    {
      index: 3,
      name: "4 Carbon",
      description: "Code & complex work",
      aliases: ["4 Carbon", "Carbon", "Code & complex work"]
    }
  ];

  function filterValidModels(list) {
    return Array.isArray(list)
      ? list.filter((m) => m && !BAD_MODEL_ITEM_RE.test(`${m.name || ""} ${m.description || ""}`))
      : [];
  }

  function getDisplayedModels() {
    const clean = filterValidModels(state.models);
    return clean.length > 0 ? clean : DEFAULT_GEMINI_MODELS;
  }

  function renderModelPopover() {
    const listEl = $("modelListBody");
    const refreshBtn = $("btnRefreshModels");
    if (refreshBtn) refreshBtn.classList.toggle("spinning", Boolean(state.modelsLoading));
    if (!listEl) return;

    const models = getDisplayedModels();
    const curLower = String(state.currentModel || "").toLowerCase();
    const hasExplicitSelected = models.some((m) => m.selected);
    listEl.innerHTML = models
      .map((m, i) => {
        const info = parseModelDisplayParts(m);
        const coreName = String(m.name || "").toLowerCase().replace(/^4\s+/, "");
        const isSelected = hasExplicitSelected
          ? Boolean(m.selected)
          : Boolean(
              curLower &&
                (m.name?.toLowerCase() === curLower ||
                  (coreName && curLower.includes(coreName)) ||
                  (m.description && curLower.includes(m.description.toLowerCase())))
            );
        const subHtml = info.sub ? `<span class="ag-model-sub">${escapeHtml(info.sub)}</span>` : "";
        const newHtml = info.isNew ? '<span class="ag-model-new-badge">New</span>' : "";
        const trailHtml = m.locked
          ? '<i data-lucide="lock" class="w-3.5 h-3.5 text-red-400"></i>'
          : isSelected
          ? '<i data-lucide="check" class="w-3.5 h-3.5"></i>'
          : '<i data-lucide="chevron-right" class="w-3.5 h-3.5"></i>';
        return `
          <button
            type="button"
            class="ag-model-row${isSelected ? " selected" : ""}${m.locked ? " locked" : ""}"
            data-model-idx="${i}"
            title="${escapeHtml(m.locked ? m.lockReason || info.tooltip : info.tooltip)}"
            ${m.locked ? "disabled" : ""}
          >
            <span class="ag-gemini-sparkle">${geminiSparkleSvg(`agSparkleRow-${i}`, 14)}</span>
            <span class="ag-model-row-main">
              <span class="ag-model-name">${escapeHtml(info.title)}</span>
              ${subHtml}
              ${newHtml}
              <span class="ag-model-info-icon" aria-hidden="true"><i data-lucide="info" class="w-3 h-3"></i></span>
            </span>
            <span class="ag-model-trail">${trailHtml}</span>
          </button>
        `;
      })
      .join("");

    const thinkBar = $("modelThinkingBar");
    if (thinkBar) {
      thinkBar.classList.remove("hidden");
      thinkBar.classList.toggle("locked", Boolean(state.thinkingLevel?.locked));
      const fallbackThinkMatch = curLower.match(/\b(extra\s*high|low|medium|high)\b/i);
      const curThink = String(state.thinkingLevel?.current || (fallbackThinkMatch ? fallbackThinkMatch[1].replace(/\s+/g, " ") : "")).toLowerCase();
      thinkBar.querySelectorAll(".ag-thinking-pill[data-think]").forEach((p) => {
        p.disabled = Boolean(state.thinkingLevel?.locked);
        p.classList.toggle("active", Boolean(curThink) && p.dataset.think.toLowerCase() === curThink);
      });
    }
  }

  function renderModeUi() {
    const mode = state.handoffEnterMode ? "handoff" : (state.agent.mode || "direct");
    const meta = {
      handoff: { label: "Handoff", icon: "file-text" },
      planning: { label: "Plan", icon: "compass" },
      direct: { label: "Fast", icon: "zap" },
      pipeline: { label: "Pipeline", icon: "git-branch" }
    }[mode] || { label: "Fast", icon: "zap" };

    $("modeTriggerLabel").textContent = meta.label;
    $("modeTriggerIcon").setAttribute("data-lucide", meta.icon);

    document.querySelectorAll("#modePopover .ag-menu-option[data-mode]").forEach((opt) => {
      opt.classList.toggle("selected", opt.dataset.mode === mode);
    });
    refreshIcons();
  }

  function renderPermissionUi() {
    const smartChk = $("chkSmartModelRouting");
    if (smartChk) smartChk.checked = Boolean(state.agent.smartModelRouting);

    const perm = state.agent.permissionMode || "review";
    const meta = {
      review: { label: "Review", sb: "Request Review", icon: "lock" },
      auto: { label: "Auto", sb: "Auto", icon: "shield" },
      turbo: { label: "Turbo", sb: "Turbo Autopilot", icon: "shield-alert" }
    }[perm] || { label: "Review", sb: "Request Review", icon: "lock" };

    const btn = $("permTriggerBtn");
    btn.className = `ag-perm-pill ${perm}`;
    $("permTriggerLabel").textContent = meta.label;
    $("permTriggerIcon").setAttribute("data-lucide", meta.icon);
    $("sbPerm").textContent = meta.sb;

    document.querySelectorAll("#permPopover .ag-perm-option[data-perm]").forEach((opt) => {
      opt.classList.toggle("selected", opt.dataset.perm === perm);
    });
    refreshIcons();
  }

  function renderProgressCard() {
    const card = $("agentProgressCard");
    const liveSteps = Array.isArray(state.agent.liveSteps) ? state.agent.liveSteps : [];
    const tasks =
      liveSteps.length > 0
        ? liveSteps.map((s) => ({
            status: s.status === "in_progress" ? "active" : s.status || "pending",
            label: s.title || ""
          }))
        : parseTaskChecklistFromArtifacts();
    const isActive = state.agent.busy || state.agent.paused || state.agent.activeStage !== "idle";
    const showCard = isActive || state.agent.mode === "pipeline" || tasks.length > 0;
    card.classList.toggle("hidden", !showCard);
    if (!showCard) return;

    const orb = $("progressOrb");
    orb.classList.toggle("running", state.agent.busy);

    const stageLabels = {
      idle: "Sẵn sàng",
      planner: "Planning",
      coder: "Coder Sub-Agent",
      tester: "Tester Sub-Agent",
      fixer: "Bug-Fixer Sub-Agent",
      perf: "Performance Sub-Agent",
      direct: "Direct Agent"
    };
    const stageText = stageLabels[state.agent.activeStage] || "Agent Pipeline";
    const focusText = String(state.agent.currentFocus || "").trim();
    $("progressTitle").textContent =
      state.agent.busy && focusText
        ? focusText
        : state.agent.busy
        ? `${stageText} · Bước ${state.agent.step}/${state.agent.maxSteps}`
        : tasks.length > 0
        ? liveSteps.length > 0
          ? "Các bước thực hiện"
          : "Tiến độ kế hoạch (task.md)"
        : "4-Stage Sub-Agent Pipeline";

    if (tasks.length > 0) {
      const done = tasks.filter((t) => t.status === "done").length;
      $("progressRatio").textContent = `${done}/${tasks.length}`;
    } else {
      $("progressRatio").textContent = state.agent.fixCycles > 0 ? `Fix ${state.agent.fixCycles}/${state.agent.maxFixCycles}` : "";
    }

    const order = ["planner", "coder", "tester", "fixer", "perf"];
    const activeIdx = order.indexOf(state.agent.activeStage);
    document.querySelectorAll("#pipelineStagesRow .ag-stage-chip").forEach((chip) => {
      const idx = order.indexOf(chip.dataset.stage);
      chip.classList.toggle("active", chip.dataset.stage === state.agent.activeStage);
      chip.classList.toggle("done", activeIdx > idx && idx >= 0);
    });

    const checklistEl = $("liveTaskChecklist");
    if (tasks.length > 0) {
      checklistEl.classList.remove("hidden");
      checklistEl.innerHTML = tasks
        .slice(0, 12)
        .map((t) => {
          const icon =
            t.status === "done"
              ? '<span class="text-emerald-400 font-mono">✓</span>'
              : t.status === "active"
              ? '<span class="ag-spinner ag-spinner-sm" aria-hidden="true"></span>'
              : t.status === "failed"
              ? '<span class="text-red-400 font-mono">✕</span>'
              : t.status === "skipped"
              ? '<span class="text-slate-500 font-mono">–</span>'
              : '<span class="text-slate-600 font-mono">○</span>';
          return `<div class="ag-task-item ${t.status === "done" ? "done" : ""}">${icon}<span class="truncate">${escapeHtml(t.label)}</span></div>`;
        })
        .join("");
    } else {
      checklistEl.classList.add("hidden");
    }

    $("progressBody").classList.toggle("collapsed", !state.progressExpanded);
    $("progressChevron").style.transform = state.progressExpanded ? "rotate(0deg)" : "rotate(-90deg)";
  }

  function renderAgentState() {
    const a = state.agent;
    const turnStr = `${a.turnCount}/${a.handoffThreshold}`;
    $("turnCounterText").textContent = turnStr;
    $("sbTurnText").textContent = `Turn ${turnStr}`;
    $("btnTurnHandoff").classList.toggle("warn", a.turnCount >= Math.max(1, a.handoffThreshold - 3));
    $("btnRulesToggle").classList.toggle("active", Boolean(a.includeRulesNext));

    renderModeUi();
    renderPermissionUi();
    renderProgressCard();

    const strip = $("agentStatusBar");
    const timerEl = $("statusStripTimer");
    const isWorking = ["waiting", "generating", "tools", "approval"].includes(a.state);

    if (a.state === "idle") {
      if (state.runStartedAt) state.lastRunDurationMs = Date.now() - state.runStartedAt;
      strip.classList.add("hidden");
      stopElapsedTimer();
      clearThinkingBubble();
      clearStreamBubble();
      maybeDispatchQueuedPrompt();
    } else {
      strip.classList.remove("hidden");
      const dot = $("statusStripPulse");
      dot.classList.toggle("paused", a.paused);

      const liveFocus = String(a.currentFocus || "").trim();
      const stateTextMap = {
        waiting: liveFocus ? `Bước ${a.step}/${a.maxSteps} — ${liveFocus}` : `Bước ${a.step}/${a.maxSteps} — Đang gửi tới Gemini Web...`,
        generating: liveFocus ? `Bước ${a.step}/${a.maxSteps} — ${liveFocus}` : `Bước ${a.step}/${a.maxSteps} — Gemini Web đang sinh phản hồi...`,
        tools: liveFocus ? `Bước ${a.step}/${a.maxSteps} — ${liveFocus}` : `Bước ${a.step}/${a.maxSteps} — Đang thực thi công cụ cục bộ...`,
        approval: liveFocus || `Đang chờ bạn duyệt Diff / Lệnh Terminal...`,
        paused: `Đã tạm dừng${a.pauseReason ? `: ${a.pauseReason}` : ""}`
      };
      $("statusStripText").textContent = stateTextMap[a.state] || a.state;
      $("btnPauseAgent").classList.toggle("hidden", a.paused || !a.busy);
      $("btnResumeAgent").classList.toggle("hidden", !a.paused);

      if (isWorking) {
        startElapsedTimer();
        timerEl?.classList.remove("hidden");
        if (["waiting", "generating", "tools"].includes(a.state) && !state.streamBubbleEl) {
          const bubbleLabelMap = {
            waiting: liveFocus || "Đang gửi yêu cầu tới Gemini Web...",
            generating: liveFocus || "Đang suy nghĩ & đợi phản hồi...",
            tools: liveFocus || "Đang thực thi công cụ cục bộ..."
          };
          showThinkingBubble(bubbleLabelMap[a.state] || "Đang xử lý...");
        } else if (a.state === "approval") {
          clearThinkingBubble();
        }
      } else {
        stopElapsedTimer();
        timerEl?.classList.add("hidden");
        clearThinkingBubble();
      }
    }

    updateSendButtonMode();

    // Sync settings modal inputs
    $("setHandoffThreshold").value = a.handoffThreshold;
    $("setPaceMin").value = a.paceDelayMinMs;
    $("setPaceMax").value = a.paceDelayMaxMs;
    if (a.subAgentRouting) {
      $("setRoutingMode").value = a.subAgentRouting.mode || "same_chat";
      $("routingChatSelectors").classList.toggle("hidden", a.subAgentRouting.mode !== "multi_chat");
    }
  }

  // =========================================================================
  // CHAT STREAM & ANTIGRAVITY TOOL EXECUTION CARDS
  // =========================================================================

  function hideChatEmpty() {
    $("chatEmptyState")?.classList.add("hidden");
  }

  function isChatNearBottom() {
    const el = $("chatStream");
    if (!el) return true;
    return el.scrollHeight - el.scrollTop - el.clientHeight < 90;
  }

  function updateScrollBottomBtn() {
    const btn = $("btnScrollChatBottom");
    if (!btn) return;
    btn.classList.toggle("hidden", isChatNearBottom());
  }

  function scrollChatBottom(force = false) {
    const el = $("chatStream");
    if (!el) return;
    if (force || state.stickToBottom) {
      el.scrollTop = el.scrollHeight;
      state.stickToBottom = true;
    }
    updateScrollBottomBtn();
  }

  function updateSendButtonMode() {
    const btn = $("btnSendPrompt");
    const ta = $("promptInput");
    if (!btn || !ta) return;
    const hasContent = Boolean(ta.value.trim()) || state.pastedImages.length > 0 || state.droppedContexts.length > 0;
    const isBusy = Boolean(state.agent.busy);
    const nextMode = isBusy && !hasContent ? "stop" : isBusy && hasContent ? "queue" : "send";
    if (btn.dataset.mode === nextMode) return;
    btn.dataset.mode = nextMode;

    btn.classList.remove("stop-mode", "queue-mode");
    if (nextMode === "stop") {
      btn.classList.add("stop-mode");
      btn.title = "Dừng Agent đang chạy";
      btn.innerHTML = '<i data-lucide="square" class="w-3.5 h-3.5"></i>';
    } else if (nextMode === "queue") {
      btn.classList.add("queue-mode");
      btn.title = "Xếp hàng gửi ngay sau khi lượt hiện tại xong (Enter)";
      btn.innerHTML = '<i data-lucide="corner-down-left" class="w-3.5 h-3.5"></i>';
    } else {
      btn.title = "Gửi yêu cầu (Enter)";
      btn.innerHTML = '<i data-lucide="arrow-up" class="w-4 h-4"></i>';
    }
    refreshIcons();
  }

  function renderPromptQueue() {
    const wrap = $("queuedPromptsStrip");
    if (!wrap) return;
    if (state.promptQueue.length === 0) {
      wrap.classList.add("hidden");
      wrap.innerHTML = "";
      return;
    }
    wrap.classList.remove("hidden");
    wrap.innerHTML = `
      <div class="ag-queue-header">
        <span>Hàng chờ (${state.promptQueue.length}) — tự gửi khi xong lượt hiện tại</span>
        <button type="button" class="ag-queue-btn danger" data-q-action="clear">Xóa hết</button>
      </div>
      ${state.promptQueue
        .map((item, idx) => {
          const extraCount = (item.attachments?.length || 0) + (item.images?.length || 0);
          const extraTag = extraCount > 0 ? ` <span class="text-[10px] text-indigo-300">(+${extraCount} tệp/ảnh)</span>` : "";
          return `
            <div class="ag-queue-item" data-q-idx="${idx}">
              <span class="text-[10px] font-mono text-indigo-300">#${idx + 1}</span>
              <span class="ag-queue-text" title="${escapeHtml(item.text)}">${escapeHtml(item.text || "(chỉ ảnh)")}${extraTag}</span>
              <button type="button" class="ag-queue-btn" data-q-action="steer" data-q-idx="${idx}" title="Dừng lượt hiện tại và gửi ngay">Gửi ngay</button>
              <button type="button" class="ag-queue-btn danger" data-q-action="remove" data-q-idx="${idx}" title="Bỏ khỏi hàng chờ">×</button>
            </div>
          `;
        })
        .join("")}
    `;
  }

  function dispatchPromptPayload(payload) {
    const ok = sendWs({
      type: "SEND_PROMPT",
      text: payload.text,
      attachments: payload.attachments || [],
      images: payload.images || [],
      extraContexts: payload.extraContexts || [],
      activeFile: state.activeTabPath || null,
      activeProblems: [...state.problems.values()].slice(0, 6)
    });
    if (ok && payload.text) {
      state.promptHistory = [payload.text, ...state.promptHistory.filter((p) => p !== payload.text)].slice(0, 40);
      state.promptHistoryIdx = -1;
    }
    return ok;
  }

  function maybeDispatchQueuedPrompt() {
    clearTimeout(state.queueDispatchTimer);
    if (state.agent.state !== "idle") return;

    const next = state.pendingSteerItem || state.promptQueue[0];
    if (!next) return;

    state.queueDispatchTimer = setTimeout(() => {
      if (state.agent.state !== "idle") return;
      let item = null;
      if (state.pendingSteerItem) {
        item = state.pendingSteerItem;
        state.pendingSteerItem = null;
      } else {
        item = state.promptQueue.shift();
        renderPromptQueue();
      }
      if (item) dispatchPromptPayload(item);
    }, 220);
  }

  async function copyTextWithFeedback(text, btn) {
    try {
      await navigator.clipboard.writeText(String(text ?? ""));
    } catch {
      const ta = document.createElement("textarea");
      ta.value = String(text ?? "");
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand("copy");
      } catch {}
      ta.remove();
    }
    if (!btn) return;
    const orig = btn.innerHTML;
    btn.classList.add("copied");
    btn.textContent = "Copied ✓";
    setTimeout(() => {
      btn.classList.remove("copied");
      btn.innerHTML = orig;
    }, 1200);
  }

  function formatElapsed(ms) {
    const secs = Math.max(0, Math.floor(ms / 1000));
    if (secs < 60) return `${secs}s`;
    const mins = Math.floor(secs / 60);
    const rem = String(secs % 60).padStart(2, "0");
    return `${mins}m ${rem}s`;
  }

  function updateElapsedDisplays() {
    if (!state.runStartedAt) return;
    const text = formatElapsed(Date.now() - state.runStartedAt);
    const stripTimer = $("statusStripTimer");
    if (stripTimer) stripTimer.textContent = text;
    if (state.thinkingBubbleEl) {
      const bubbleTimer = state.thinkingBubbleEl.querySelector(".ag-status-timer");
      if (bubbleTimer) bubbleTimer.textContent = text;
    }
  }

  function startElapsedTimer() {
    if (!state.runStartedAt) state.runStartedAt = Date.now();
    updateElapsedDisplays();
    if (!state.elapsedTimerId) {
      state.elapsedTimerId = setInterval(updateElapsedDisplays, 1000);
    }
  }

  function stopElapsedTimer() {
    if (state.elapsedTimerId) {
      clearInterval(state.elapsedTimerId);
      state.elapsedTimerId = null;
    }
    state.runStartedAt = null;
    const stripTimer = $("statusStripTimer");
    if (stripTimer) stripTimer.textContent = "0s";
  }

  function clearThinkingBubble() {
    if (state.thinkingBubbleEl) {
      state.thinkingBubbleEl.remove();
      state.thinkingBubbleEl = null;
    }
  }

  function showThinkingBubble(label) {
    hideChatEmpty();
    if (!state.thinkingBubbleEl) {
      const el = document.createElement("div");
      el.className = "ag-thinking-row";
      el.innerHTML = `
        <span class="ag-spinner" aria-hidden="true"></span>
        <span class="ag-thinking-shimmer">${escapeHtml(label)}</span>
        <span class="ag-status-timer">${state.runStartedAt ? formatElapsed(Date.now() - state.runStartedAt) : "0s"}</span>
      `;
      $("chatStream").appendChild(el);
      state.thinkingBubbleEl = el;
      scrollChatBottom();
      return;
    }
    const textEl = state.thinkingBubbleEl.querySelector(".ag-thinking-shimmer");
    if (textEl) textEl.textContent = label;
    $("chatStream").appendChild(state.thinkingBubbleEl);
    scrollChatBottom();
  }

  function renderThoughtBoxHtml(thoughts, durationMs, { isThinking = false, expanded = false } = {}) {
    const clean = String(thoughts || "").trim();
    if (!clean) return "";
    const secs = durationMs >= 1000 ? formatElapsed(durationMs) : durationMs > 0 ? "1s" : "";
    const label = isThinking
      ? `Đang suy nghĩ...${secs ? ` ${secs}` : ""}`
      : secs
      ? `Đã suy nghĩ trong ${secs}`
      : "Quá trình suy nghĩ";
    const iconHtml = isThinking
      ? '<span class="ag-spinner ag-spinner-sm" aria-hidden="true"></span>'
      : '<span class="text-indigo-300 text-xs" aria-hidden="true">✦</span>';
    const titleCls = isThinking ? "ag-thought-title ag-thinking-shimmer" : "ag-thought-title";
    const boxCls = `ag-thought-box${isThinking ? " thinking" : ""}${expanded ? " expanded" : ""}`;
    return `
      <div class="${boxCls}">
        <button type="button" class="ag-thought-head" data-thought-toggle="true">
          ${iconHtml}
          <span class="${titleCls}">${escapeHtml(label)}</span>
          <span class="ag-thought-chevron" aria-hidden="true">▸</span>
        </button>
        <div class="ag-thought-body">${escapeHtml(clean)}</div>
      </div>
    `;
  }

  function clearStreamBubble() {
    if (state.streamBubbleEl) {
      state.streamBubbleEl.remove();
      state.streamBubbleEl = null;
    }
    state.liveThoughtExpanded = null;
  }

  function updateStreamBubble(text, stage, thoughts = "", thoughtDurationMs = 0) {
    hideChatEmpty();
    const hasText = Boolean(String(text || "").trim());
    const hasThoughts = Boolean(String(thoughts || "").trim());
    if (!hasText && !hasThoughts) {
      clearStreamBubble();
      return;
    }
    clearThinkingBubble();
    if (!state.streamBubbleEl) {
      const el = document.createElement("div");
      el.className = "ag-msg-agent";
      $("chatStream").appendChild(el);
      state.streamBubbleEl = el;
    }

    const isThinking = hasThoughts && !hasText;
    // DeepSeek R1: tự mở khi đang suy nghĩ, tự gập lại khi bắt đầu ra câu trả lời chính (trừ khi user tự bấm)
    const expanded = state.liveThoughtExpanded !== null ? state.liveThoughtExpanded : isThinking;
    const thoughtHtml = hasThoughts
      ? renderThoughtBoxHtml(thoughts, thoughtDurationMs, { isThinking, expanded })
      : "";
    const metaLabel = isThinking ? "Đang suy nghĩ..." : "Đang phản hồi...";
    const bodyHtml = hasText ? `<div>${renderMarkdownRich(text)}</div>` : "";

    state.streamBubbleEl.innerHTML = `
      <div class="ag-msg-agent-meta">
        <span class="ag-stage-pill">${escapeHtml(stage || "agent")}</span>
        <span class="ag-spinner ag-spinner-sm" aria-hidden="true"></span>
        <span class="text-indigo-300">${metaLabel}</span>
      </div>
      ${thoughtHtml}
      ${bodyHtml}
    `;
    // Giữ thanh cuộn trong hộp suy nghĩ đi theo dòng mới nhất khi đang nghĩ
    if (isThinking && expanded) {
      const tb = state.streamBubbleEl.querySelector(".ag-thought-body");
      if (tb) tb.scrollTop = tb.scrollHeight;
    }
    scrollChatBottom();
  }

  function toolDisplayMeta(name, args) {
    const a = args || {};
    const baseName = (p) => String(p || "").split("/").filter(Boolean).pop() || String(p || "");
    switch (name) {
      case "list_dir":
        return { icon: "folder-tree", verb: "Analyzed", target: `${a.path || "."}/`, compact: true };
      case "search_files":
        return { icon: "search", verb: "Searched", target: `"${a.query || ""}"`, compact: true };
      case "read_file": {
        const range = a.start && a.end ? `#L${a.start}-${a.end}` : a.start ? `#L${a.start}` : "";
        return {
          icon: "file-search",
          verb: "Analyzed",
          target: `${baseName(a.path)}${range}`,
          filePath: a.path || "",
          jumpLine: a.start || 1,
          compact: true
        };
      }
      case "write_file":
        return { icon: "file-edit", verb: "Wrote", target: baseName(a.path) || a.path || "", filePath: a.path || "" };
      case "replace_in_file":
        return { icon: "diff", verb: "Edited", target: baseName(a.path) || a.path || "", filePath: a.path || "" };
      case "file_ops":
        return { icon: "folder-cog", verb: `File ${a.action || "op"}`, target: a.path || "" };
      case "run_command":
        return { icon: "terminal", verb: "Ran", target: a.command || "" };
      case "update_artifact":
        return { icon: "file-text", verb: "Updated artifact", target: a.type || "" };
      case "inspect_runtime":
        return { icon: "activity", verb: "Analyzed runtime", target: a.entry || "index.html", compact: true };
      case "audit_assets":
        return { icon: "scan-eye", verb: "Analyzed assets", target: a.path || ".", compact: true };
      default:
        return { icon: "wrench", verb: name || "Tool", target: a.path || "" };
    }
  }

  function createOrUpdateToolCard(ev) {
    hideChatEmpty();
    clearStreamBubble();

    let card = state.toolCards.get(ev.id);
    if (!card) {
      card = document.createElement("div");
      const meta = toolDisplayMeta(ev.name, ev.args);
      card.className = `ag-tool-card${meta.compact ? " compact" : ""}`;
      card.dataset.toolId = ev.id;
      const targetHtml = meta.filePath
        ? `<button type="button" class="ag-tool-file-link" data-open-file="${escapeHtml(meta.filePath)}" data-jump-line="${meta.jumpLine || 1}" title="Mở ${escapeHtml(meta.filePath)} trong Editor">${escapeHtml(meta.target)}</button>`
        : `<code>${escapeHtml(meta.target)}</code>`;
      card.innerHTML = `
        <div class="ag-tool-head">
          <span class="ag-tool-chevron"><i data-lucide="chevron-right" class="w-3 h-3"></i></span>
          <span class="ag-tool-icon"><i data-lucide="${meta.icon}" class="w-3.5 h-3.5"></i></span>
          <span class="ag-tool-title"><strong>${escapeHtml(meta.verb)}</strong> ${targetHtml}</span>
          <span class="ag-tool-summary-meta"></span>
          <span class="ag-tool-duration font-mono text-[10px] text-slate-500"></span>
          <span class="ag-tool-status running"><span class="ag-spinner ag-spinner-sm" aria-hidden="true"></span><span>Running</span></span>
        </div>
        <div class="ag-tool-guard-banner hidden"></div>
        <div class="ag-tool-inline-actions hidden"></div>
        <div class="ag-tool-body"></div>
      `;
      card.querySelector(".ag-tool-head").addEventListener("click", (e) => {
        const fileLink = e.target.closest(".ag-tool-file-link[data-open-file]");
        if (fileLink) {
          e.stopPropagation();
          openCodeFile(fileLink.dataset.openFile, Number(fileLink.dataset.jumpLine) || null);
          return;
        }
        card.classList.toggle("expanded");
      });
      $("chatStream").appendChild(card);
      state.toolCards.set(ev.id, card);
    }

    const status = ev.status || "running";
    card.classList.remove("running", "done", "pending", "error", "skipped");
    card.classList.add(status);

    const statusEl = card.querySelector(".ag-tool-status");
    statusEl.className = `ag-tool-status ${status}`;
    if (status === "running") {
      statusEl.innerHTML = '<span class="ag-spinner ag-spinner-sm" aria-hidden="true"></span><span>Running</span>';
    } else {
      statusEl.textContent =
        status === "pending"
          ? "Awaiting Approval"
          : status === "done"
          ? "Done"
          : status === "skipped"
          ? "Skipped"
          : "Error";
    }

    if (Number.isFinite(ev.durationMs)) {
      card.querySelector(".ag-tool-duration").textContent = `${ev.durationMs}ms`;
    }
    if (ev.summary) {
      const sumEl = card.querySelector(".ag-tool-summary-meta");
      if (sumEl) sumEl.textContent = ev.summary;
    }

    if (ev.guardWarning) {
      const banner = card.querySelector(".ag-tool-guard-banner");
      banner.textContent = `🛡 Guard: ${ev.guardWarning}`;
      banner.classList.remove("hidden");
    }

    const actions = card.querySelector(".ag-tool-inline-actions");
    actions.innerHTML = "";

    if (ev.diff) {
      state.diffHistory.set(ev.diff.id, ev.diff);
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "ag-btn-ghost text-[11px] py-0.5 px-2";
      btn.textContent = "Xem Diff";
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        showDiff(state.diffHistory.get(ev.diff.id) || ev.diff, { focusTab: true });
      });
      actions.appendChild(btn);
    }

    if (ev.filename) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "ag-btn-ghost text-[11px] py-0.5 px-2";
      btn.textContent = `Mở ${ev.filename}`;
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        state.activeArtifactFile = ev.filename;
        renderArtifactsUi();
        switchCenterView("artifacts");
      });
      actions.appendChild(btn);
    }

    if (ev.approvalId && state.pendingCommands.has(ev.approvalId)) {
      const cmdId = ev.approvalId;
      const runBtn = document.createElement("button");
      runBtn.type = "button";
      runBtn.className = "ag-btn-success text-[11px] py-0.5 px-2.5";
      runBtn.textContent = "▶ Run";
      runBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        sendWs({ type: "COMMAND_DECISION", id: cmdId, approved: true });
      });

      const skipBtn = document.createElement("button");
      skipBtn.type = "button";
      skipBtn.className = "ag-btn-danger text-[11px] py-0.5 px-2.5";
      skipBtn.textContent = "Skip";
      skipBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        sendWs({ type: "COMMAND_DECISION", id: cmdId, approved: false });
      });

      actions.appendChild(runBtn);
      actions.appendChild(skipBtn);
    }

    actions.classList.toggle("hidden", actions.children.length === 0);

    if (ev.output !== undefined || ev.summary !== undefined) {
      const body = card.querySelector(".ag-tool-body");
      const text = [ev.summary, ev.output].filter(Boolean).join("\n\n");
      body.textContent = text;
    }

    refreshIcons();
    scrollChatBottom();
  }

  function appendChatEvent(ev) {
    if (!ev || !ev.type) return;

    if (ev.type === "USER_MESSAGE") {
      hideChatEmpty();
      clearStreamBubble();
      const wrap = document.createElement("div");
      wrap.className = "ag-msg-user-wrap";
      const el = document.createElement("div");
      el.className = "ag-msg-user";
      let extras = "";
      if (Array.isArray(ev.attachments) && ev.attachments.length > 0) {
        extras += `\n\n` + ev.attachments.map((f) => `@${f}`).join("  ");
      }
      const fullText = `${ev.text || ""}${extras}`;
      el.textContent = fullText;
      el.dataset.rawText = ev.text || "";

      const actions = document.createElement("div");
      actions.className = "ag-msg-actions";
      const copyBtn = document.createElement("button");
      copyBtn.type = "button";
      copyBtn.className = "ag-msg-action-btn";
      copyBtn.dataset.msgAction = "copy-user";
      copyBtn.textContent = "Copy";
      const reuseBtn = document.createElement("button");
      reuseBtn.type = "button";
      reuseBtn.className = "ag-msg-action-btn";
      reuseBtn.dataset.msgAction = "reuse-user";
      reuseBtn.textContent = "Dùng lại";
      actions.appendChild(copyBtn);
      actions.appendChild(reuseBtn);

      wrap.appendChild(el);
      wrap.appendChild(actions);
      $("chatStream").appendChild(wrap);
      scrollChatBottom(true);
      return;
    }

    if (ev.type === "AGENT_MESSAGE") {
      hideChatEmpty();
      clearThinkingBubble();
      clearStreamBubble();
      const elapsedMs = state.runStartedAt ? Date.now() - state.runStartedAt : state.lastRunDurationMs;
      if (!state.runStartedAt) state.lastRunDurationMs = null;
      const elapsedHtml = elapsedMs && elapsedMs >= 1000 ? `<span class="ag-msg-elapsed">· ${formatElapsed(elapsedMs)}</span>` : "";
      const el = document.createElement("div");
      el.className = "ag-msg-agent";
      el.dataset.rawMarkdown = ev.text || "";
      const extractedBlocks = extractCodeBlocksFromMarkdown(ev.text || "");
      const explicitBlocks = extractedBlocks.filter((b) => b.explicit);
      let applyBarHtml = "";
      if (explicitBlocks.length > 0) {
        const chipsHtml = explicitBlocks
          .map(
            (b, i) =>
              `<button type="button" class="ag-apply-file-chip" data-apply-idx="${i}" title="Ghi tệp ${escapeHtml(b.path)}">${escapeHtml(b.path)}</button>`
          )
          .join("");
        applyBarHtml = `
          <div class="ag-apply-files-bar">
            <div class="ag-apply-files-head">
              <span>Phát hiện <strong>${explicitBlocks.length}</strong> tệp code có thể ghi vào máy tính</span>
              <button type="button" class="ag-btn-success text-[11px] py-0.5 px-2" data-save-all="true">Lưu tất cả (${explicitBlocks.length})</button>
            </div>
            <div class="ag-apply-files-list">${chipsHtml}</div>
          </div>
        `;
      }
      const thoughtHtml = ev.thoughts
        ? renderThoughtBoxHtml(ev.thoughts, Number(ev.thoughtDurationMs || 0), { isThinking: false, expanded: false })
        : "";
      const bodyHtml = ev.text ? `<div>${renderMarkdownRich(ev.text)}</div>` : "";
      const footerHtml = ev.text
        ? `<div class="ag-msg-agent-footer"><div class="ag-msg-actions"><button type="button" class="ag-msg-action-btn" data-msg-action="copy-agent">Copy</button></div></div>`
        : "";
      el.innerHTML = `
        <div class="ag-msg-agent-meta">
          <span class="ag-stage-pill">${escapeHtml(ev.stage || "agent")}</span>
          <span>${formatTime(ev.ts)}</span>
          ${elapsedHtml}
        </div>
        ${thoughtHtml}
        ${bodyHtml}
        ${applyBarHtml}
        ${footerHtml}
      `;
      if (explicitBlocks.length > 0) {
        el._extractedFiles = explicitBlocks;
      }
      $("chatStream").appendChild(el);
      scrollChatBottom();
      return;
    }

    if (ev.type === "AGENT_QUESTION") {
      hideChatEmpty();
      clearThinkingBubble();
      const card = document.createElement("div");
      card.className = "ag-question-card";
      card.dataset.questionId = ev.id;
      const opts = Array.isArray(ev.options) ? ev.options : [];
      const optsHtml = opts
        .map((opt) => {
          const isRec = /^\((?:Recommended|Đề xuất)\)/i.test(opt);
          return `<button type="button" class="ag-question-opt${isRec ? " recommended" : ""}" data-q-opt="${escapeHtml(opt)}">${escapeHtml(opt)}</button>`;
        })
        .join("");
      card.innerHTML = `
        <div class="ag-question-title">${escapeHtml(ev.question || "Agent cần bạn xác nhận:")}</div>
        ${optsHtml ? `<div class="ag-question-options">${optsHtml}</div>` : ""}
        <div class="ag-question-custom">
          <input type="text" class="ag-input flex-1 text-xs" placeholder="Hoặc nhập câu trả lời khác..." data-q-input="true" />
          <button type="button" class="ag-btn-primary text-xs px-2.5" data-q-send="true">Gửi</button>
        </div>
        <div class="ag-question-resolved-note hidden"></div>
      `;
      $("chatStream").appendChild(card);
      scrollChatBottom(true);
      return;
    }

    if (ev.type === "QUESTION_RESOLVED") {
      const card = $("chatStream")?.querySelector(`.ag-question-card[data-question-id="${ev.id}"]`);
      if (card) {
        card.classList.add("resolved");
        card.querySelectorAll(".ag-question-opt").forEach((b) => {
          b.disabled = true;
          if (ev.answer && b.dataset.qOpt === ev.answer) b.classList.add("chosen");
        });
        card.querySelector(".ag-question-custom")?.classList.add("hidden");
        const note = card.querySelector(".ag-question-resolved-note");
        if (note) {
          note.textContent = ev.answer ? `✓ Đã trả lời: ${ev.answer}` : `Đã hủy câu hỏi (${ev.reason || "stopped"})`;
          note.classList.remove("hidden");
        }
      }
      return;
    }

    if (ev.type === "NOTE") {
      hideChatEmpty();
      const rawNote = String(ev.text || "").trim();
      const NOTE_ICON_MAP = [
        { re: /^🔄\s*/, icon: "refresh-cw" },
        { re: /^⏸️?\s*/, icon: "pause" },
        { re: /^▶️?\s*/, icon: "play" },
        { re: /^✅\s*/, icon: "check-circle-2" },
        { re: /^⚡\s*/, icon: "zap" },
        { re: /^🧠\s*/, icon: "cpu" },
        { re: /^🔍\s*/, icon: "search" },
        { re: /^🎯\s*/, icon: "target" },
        { re: /^💡\s*/, icon: "info" },
        { re: /^⚠️?\s*/, icon: "alert-triangle" },
        { re: /^🛑\s*/, icon: "octagon-alert" }
      ];
      let lucideIcon = "info";
      let cleanText = rawNote;
      for (const item of NOTE_ICON_MAP) {
        if (item.re.test(rawNote)) {
          lucideIcon = item.icon;
          cleanText = rawNote.replace(item.re, "");
          break;
        }
      }
      const el = document.createElement("div");
      el.className = "ag-msg-note flex items-start gap-2";
      el.innerHTML = `<i data-lucide="${lucideIcon}" class="w-3.5 h-3.5 text-slate-400 shrink-0 mt-0.5"></i><span class="min-w-0 flex-1">${escapeHtml(cleanText)}</span>`;
      $("chatStream").appendChild(el);
      refreshIcons();
      scrollChatBottom();
      return;
    }

    if (ev.type === "ERROR") {
      if (ev.ephemeral) {
        showToast(ev.message || "Có lỗi xảy ra.", "error", 4500);
        return;
      }
      hideChatEmpty();
      clearThinkingBubble();
      clearStreamBubble();
      const el = document.createElement("div");
      el.className = "ag-msg-error";
      el.textContent = ev.message || "Lỗi hệ thống.";
      $("chatStream").appendChild(el);
      scrollChatBottom();
      return;
    }

    if (ev.type === "TOOL_START" || ev.type === "TOOL_UPDATE" || ev.type === "TOOL_RESULT") {
      createOrUpdateToolCard(ev);
      if (ev.type === "TOOL_RESULT" && ev.name === "audit_assets" && ev.output) {
        if (/FAIL|Thiếu|Lỗi|Cảnh báo/i.test(ev.output)) {
          addProblem("audit-assets-latest", {
            severity: "warn",
            file: "audit_assets",
            line: 0,
            message: ev.summary || "Phát hiện cảnh báo trong kiểm định Asset/PNG/JSON."
          });
        }
      }
    }
  }

  function resetChatStreamUi() {
    state.toolCards.clear();
    stopElapsedTimer();
    state.lastRunDurationMs = null;
    state.stickToBottom = true;
    clearThinkingBubble();
    clearStreamBubble();
    const stream = $("chatStream");
    Array.from(stream.children).forEach((ch) => {
      if (ch.id !== "chatEmptyState") ch.remove();
    });
    $("chatEmptyState")?.classList.remove("hidden");
    updateScrollBottomBtn();
  }

  // =========================================================================
  // COMPOSER: ATTACHMENTS, AUTOCOMPLETE (/ and @), PASTE IMAGE & SEND
  // =========================================================================

  function pinFileToComposer(relPath) {
    if (!relPath) return;
    if (!state.pinnedFiles.includes(relPath)) {
      state.pinnedFiles.push(relPath);
      renderComposerAttachments();
      showToast(`Đã ghim @${relPath}`, "info", 1600);
    }
    $("promptInput")?.focus();
  }

  function renderComposerAttachments() {
    const wrap = $("composerAttachments");
    wrap.innerHTML = "";
    const total = state.pinnedFiles.length + state.pastedImages.length + state.droppedContexts.length;
    wrap.classList.toggle("hidden", total === 0);
    updateSendButtonMode();

    for (const f of state.pinnedFiles) {
      const chip = document.createElement("span");
      chip.className = "ag-attach-chip";
      chip.innerHTML = `<span>@${escapeHtml(f)}</span><button type="button" title="Gỡ tệp">×</button>`;
      chip.querySelector("button").addEventListener("click", () => {
        state.pinnedFiles = state.pinnedFiles.filter((x) => x !== f);
        renderComposerAttachments();
      });
      wrap.appendChild(chip);
    }

    for (let i = 0; i < state.pastedImages.length; i++) {
      const img = state.pastedImages[i];
      const chip = document.createElement("span");
      chip.className = "ag-attach-chip";
      chip.innerHTML = `<img src="${img.dataUrl}" alt="" /><span>${escapeHtml(img.name)}</span><button type="button" title="Gỡ ảnh">×</button>`;
      chip.querySelector("button").addEventListener("click", () => {
        state.pastedImages.splice(i, 1);
        renderComposerAttachments();
      });
      wrap.appendChild(chip);
    }

    for (let i = 0; i < state.droppedContexts.length; i++) {
      const ctx = state.droppedContexts[i];
      const chip = document.createElement("span");
      chip.className = "ag-attach-chip";
      chip.innerHTML = `<i data-lucide="file-spreadsheet" class="w-3 h-3 text-slate-400"></i><span>${escapeHtml(ctx.name)}</span><button type="button" title="Gỡ tệp dữ liệu">×</button>`;
      chip.querySelector("button").addEventListener("click", () => {
        state.droppedContexts.splice(i, 1);
        renderComposerAttachments();
      });
      wrap.appendChild(chip);
    }
    if (state.droppedContexts.length > 0) refreshIcons();
  }

  function hideAutocomplete() {
    $("composerPopup")?.classList.add("hidden");
    state.acItems = [];
    state.acTrigger = null;
  }

  function updateAutocomplete() {
    const input = $("promptInput");
    const val = input.value;
    const caret = input.selectionStart || 0;
    const before = val.slice(0, caret);

    // 1. Slash workflow at start of prompt
    const slashMatch = before.match(/^\/([a-zA-Z0-9_-]*)$/);
    if (slashMatch) {
      const q = slashMatch[1].toLowerCase();
      const items = SLASH_WORKFLOWS.filter((w) => w.cmd.slice(1).includes(q)).map((w) => ({
        kind: "slash",
        label: w.cmd,
        desc: w.desc,
        value: w.cmd
      }));
      renderAutocomplete(items, "/");
      return;
    }

    // 2. @file / @folder mention anywhere
    const atMatch = before.match(/(?:^|\s)@([^\s@]*)$/);
    if (atMatch) {
      const q = atMatch[1].toLowerCase();
      const folderCandidates = [".", ...(state.flatFolders || [])]
        .filter((d) => d === "." || d.toLowerCase().includes(q))
        .slice(0, 5)
        .map((d) => ({
          kind: "file",
          label: d === "." ? "@./" : `@${d}/`,
          desc: d === "." ? "Đọc cả src workspace" : "Đọc cả thư mục mã nguồn",
          value: d
        }));
      const fileItems = state.flatFiles
        .filter((f) => f.toLowerCase().includes(q))
        .slice(0, 11)
        .map((f) => ({
          kind: "file",
          label: `@${f}`,
          desc: "Ghim tệp vào ngữ cảnh",
          value: f
        }));
      renderAutocomplete([...folderCandidates, ...fileItems].slice(0, 14), "@");
      return;
    }

    hideAutocomplete();
  }

  function renderAutocomplete(items, trigger) {
    const popup = $("composerPopup");
    if (!items || items.length === 0) {
      hideAutocomplete();
      return;
    }
    state.acItems = items;
    state.acIndex = 0;
    state.acTrigger = trigger;

    popup.innerHTML = "";
    items.forEach((item, idx) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `ag-ac-item ${idx === 0 ? "selected" : ""}`;
      btn.innerHTML = `
        <span class="font-mono text-indigo-300 truncate">${escapeHtml(item.label)}</span>
        <span class="text-[11px] text-slate-400 truncate">${escapeHtml(item.desc)}</span>
      `;
      btn.addEventListener("mousedown", (e) => {
        e.preventDefault();
        applyAutocompleteItem(item);
      });
      popup.appendChild(btn);
    });
    popup.classList.remove("hidden");
  }

  function highlightAutocompleteIndex() {
    const items = $("composerPopup").querySelectorAll(".ag-ac-item");
    items.forEach((el, idx) => el.classList.toggle("selected", idx === state.acIndex));
    items[state.acIndex]?.scrollIntoView({ block: "nearest" });
  }

  function applyAutocompleteItem(item) {
    const input = $("promptInput");
    const caret = input.selectionStart || 0;
    const before = input.value.slice(0, caret);
    const after = input.value.slice(caret);

    if (item.kind === "slash") {
      input.value = `${item.value} ${after.trimStart()}`;
      input.setSelectionRange(item.value.length + 1, item.value.length + 1);
    } else if (item.kind === "file") {
      const replaced = before.replace(/@([^\s@]*)$/, "");
      input.value = `${replaced}${after}`;
      pinFileToComposer(item.value);
    }
    hideAutocomplete();
    autoGrowPrompt();
    input.focus();
  }

  function autoGrowPrompt() {
    const ta = $("promptInput");
    ta.style.height = "auto";
    ta.style.height = `${Math.min(180, Math.max(52, ta.scrollHeight))}px`;
  }

  function sendPrompt() {
    const ta = $("promptInput");
    const text = ta.value.trim();
    const hasContent = Boolean(text) || state.pastedImages.length > 0 || state.droppedContexts.length > 0;

    // Khi Agent đang chạy và ô nhập trống: nút chính đóng vai trò Stop giống Antigravity
    if (!hasContent) {
      if (state.agent.busy) sendWs({ type: "STOP_AGENT" });
      return;
    }

    hideAutocomplete();
    if (state.handoffEnterMode && text && !text.startsWith("/")) {
      apiJson("/api/handoff/step1", { method: "POST", body: JSON.stringify({ task: text }) })
        .then((res) => {
          if (res.status) updateHandoffBar(res.status);
          ta.value = "";
          autoGrowPrompt();
          updateSendButtonMode();
          showToast("Handoff B1: đã gửi sang Gemini web lập HANDOFF.md.", "success");
        })
        .catch((err) => showToast(`Lỗi Handoff B1: ${err.message}`, "error"));
      return;
    }

    const payload = {
      text: text || "Hãy phân tích dữ liệu / tệp đính kèm này.",
      attachments: [...state.pinnedFiles],
      images: [...state.pastedImages],
      extraContexts: state.droppedContexts.map((d) => d.summary)
    };

    if (state.agent.busy) {
      state.promptQueue.push(payload);
      renderPromptQueue();
      showToast(`Đã xếp hàng (${state.promptQueue.length}) — sẽ tự gửi khi lượt hiện tại xong.`, "info", 1800);
      ta.value = "";
      autoGrowPrompt();
      state.pinnedFiles = [];
      state.pastedImages = [];
      state.droppedContexts = [];
      renderComposerAttachments();
      updateSendButtonMode();
      return;
    }

    const ok = dispatchPromptPayload(payload);
    if (ok) {
      ta.value = "";
      autoGrowPrompt();
      state.pinnedFiles = [];
      state.pastedImages = [];
      state.droppedContexts = [];
      renderComposerAttachments();
      updateSendButtonMode();
    }
  }

  // =========================================================================
  // COMMAND PALETTE (Ctrl+K / Ctrl+P)
  // =========================================================================

  function openCommandPalette() {
    closeAllPopovers();
    $("commandPaletteModal").classList.remove("hidden");
    const input = $("cmdPaletteInput");
    input.value = "";
    renderCommandPalette("");
    setTimeout(() => input.focus(), 20);
  }

  function closeCommandPalette() {
    $("commandPaletteModal").classList.add("hidden");
  }

  function buildCommandPaletteItems(query) {
    const q = String(query || "").trim().toLowerCase();
    const items = [];

    // 1. IDE Actions
    const actions = [
      { label: "Mở Live Preview & Telemetry", cat: "View", icon: "monitor-play", run: () => switchCenterView("preview") },
      { label: "Mở Global Project Search", cat: "Search", icon: "search", run: () => switchLeftRail("search") },
      { label: "Mở Artifacts (Task / Plan / Reports)", cat: "View", icon: "file-text", run: () => switchCenterView("artifacts") },
      { label: "Mở Checkpoints & Rollback", cat: "View", icon: "history", run: () => switchLeftRail("checkpoints") },
      { label: "Tạo đoạn chat mới trên Gemini Web", cat: "Chat", icon: "plus", run: () => sendWs({ type: "NEW_CHAT" }) },
      { label: "Đồng bộ Top 10 Chat từ Gemini Web", cat: "Chat", icon: "refresh-cw", run: () => sendWs({ type: "SCAN_CHATS" }) },
      { label: "Nén ngữ cảnh sang chat mới (/compact)", cat: "Agent", icon: "minimize-2", run: () => sendWs({ type: "TRIGGER_HANDOFF" }) },
      { label: "Mở Cài đặt (Agent, Tabs, DOM Selectors)", cat: "Settings", icon: "settings", run: () => openSettingsModal() }
    ];
    for (const a of actions) items.push(a);

    // 2. Slash Workflows
    for (const w of SLASH_WORKFLOWS) {
      items.push({
        label: `${w.cmd} — ${w.desc}`,
        cat: "Workflow",
        icon: "terminal",
        run: () => {
          toggleRightSidebar(true);
          $("promptInput").value = `${w.cmd} `;
          autoGrowPrompt();
          $("promptInput").focus();
        }
      });
    }

    // 3. Top 10 Chats
    for (const c of state.chats) {
      items.push({
        label: `Chat: ${c.title}`,
        cat: "Gemini Chat",
        icon: "message-square",
        run: () =>
          sendWs({
            type: "SELECT_CHAT",
            chatId: c.id,
            index: typeof c.index === "number" ? c.index : null,
            title: c.title,
            href: c.href || ""
          })
      });
    }

    // 4. Workspace Files
    for (const f of state.flatFiles) {
      items.push({
        label: f,
        cat: "File",
        icon: fileIconMeta(f).icon,
        run: () => openWorkspacePath(f)
      });
    }

    if (!q) return items.slice(0, 24);
    return items.filter((it) => it.label.toLowerCase().includes(q) || it.cat.toLowerCase().includes(q)).slice(0, 28);
  }

  function renderCommandPalette(query) {
    state.cmdItems = buildCommandPaletteItems(query);
    state.cmdIndex = 0;
    const box = $("cmdPaletteResults");
    box.innerHTML = "";

    if (state.cmdItems.length === 0) {
      box.innerHTML = `<div class="p-4 text-xs text-slate-500 text-center">Không tìm thấy mục nào khớp.</div>`;
      return;
    }

    state.cmdItems.forEach((it, idx) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `ag-cmd-item ${idx === 0 ? "selected" : ""}`;
      btn.innerHTML = `
        <i data-lucide="${it.icon}" class="w-4 h-4 text-slate-400 shrink-0"></i>
        <span class="truncate text-xs">${escapeHtml(it.label)}</span>
        <span class="ag-cmd-cat">${escapeHtml(it.cat)}</span>
      `;
      btn.addEventListener("click", () => {
        closeCommandPalette();
        it.run();
      });
      box.appendChild(btn);
    });
    refreshIcons();
  }

  function highlightCmdIndex() {
    const els = $("cmdPaletteResults").querySelectorAll(".ag-cmd-item");
    els.forEach((el, idx) => el.classList.toggle("selected", idx === state.cmdIndex));
    els[state.cmdIndex]?.scrollIntoView({ block: "nearest" });
  }

  // =========================================================================
  // SETTINGS MODAL (AGENT / ROUTING / GEMINI TABS / DOM SELECTORS)
  // =========================================================================

  function populateRoutingChatSelects() {
    const ids = ["routeCoderChat", "routeTesterChat", "routeFixerChat", "routePerfChat"];
    const roles = ["coder", "tester", "fixer", "perf"];
    const savedMap = state.agent.subAgentRouting?.chatIds || {};

    ids.forEach((elId, idx) => {
      const sel = $(elId);
      if (!sel) return;
      const role = roles[idx];
      sel.innerHTML = `<option value="">-- Dùng đoạn chat hiện tại --</option>`;
      for (const c of state.chats) {
        const opt = document.createElement("option");
        opt.value = c.id || c.title;
        opt.textContent = c.title;
        if (savedMap[role] && savedMap[role] === opt.value) opt.selected = true;
        sel.appendChild(opt);
      }
    });
  }

  function renderGeminiTabsList() {
    const list = $("geminiTabsList");
    list.innerHTML = "";
    if (!state.geminiTabs || state.geminiTabs.length === 0) {
      list.innerHTML = `<div class="p-4 text-xs text-slate-500 text-center">Chưa phát hiện tab gemini.google.com nào đang mở.</div>`;
      return;
    }
    for (const t of state.geminiTabs) {
      const isPrimary = state.primaryTabId === t.id;
      const row = document.createElement("div");
      row.className = "ag-cp-card flex items-center justify-between gap-3";
      row.innerHTML = `
        <div class="min-w-0">
          <div class="text-xs font-medium text-slate-200 truncate">${escapeHtml(t.title || "Gemini Tab")}</div>
          <div class="font-mono text-[10.5px] text-slate-500 truncate">Tab #${t.id} · ${escapeHtml(t.url || "")}</div>
        </div>
        <button type="button" class="${isPrimary ? "ag-btn-success" : "ag-btn-ghost"} text-[11px] shrink-0">
          ${isPrimary ? "✓ Đã ghim chính" : "Ghim làm Tab chính"}
        </button>
      `;
      row.querySelector("button").addEventListener("click", () => {
        sendWs({ type: "PIN_TAB", tabId: t.id, role: "primary" });
        showToast(`Đã ghim Tab #${t.id} làm đầu não chính.`, "success");
      });
      list.appendChild(row);
    }
  }

  function openSettingsModal(initialTab = "agent") {
    closeAllPopovers();
    $("settingsModal").classList.remove("hidden");
    switchSettingsTab(initialTab);
    populateRoutingChatSelects();
    renderGeminiTabsList();
    const merged = { ...state.selectorDefaults, ...state.selectorOverrides };
    $("selectorsJsonInput").value = JSON.stringify(merged, null, 2);
    if (state.extensionConnected) {
      sendWs({ type: "LIST_GEMINI_TABS" });
      sendWs({ type: "GET_SELECTORS" });
    }
  }

  function switchSettingsTab(tab) {
    document.querySelectorAll(".ag-modal-tab[data-stab]").forEach((b) => {
      b.classList.toggle("active", b.dataset.stab === tab);
    });
    const map = { agent: "stabAgent", tabs: "stabTabs", selectors: "stabSelectors" };
    Object.values(map).forEach((id) => $(id)?.classList.remove("active"));
    $(map[tab])?.classList.add("active");
  }

  // =========================================================================
  // WEBSOCKET CONNECTION & MESSAGE DISPATCH
  // =========================================================================

  function connectWebSocket() {
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(`${proto}//${location.host}`);
    state.ws = ws;

    ws.onopen = () => {
      state.wsConnected = true;
    };

    ws.onmessage = (ev) => {
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      handleServerMessage(msg);
    };

    ws.onclose = () => {
      state.wsConnected = false;
      state.extensionConnected = false;
      updateBridgeUi();
      setTimeout(connectWebSocket, 2500);
    };
  }

  function handleServerMessage(msg) {
    switch (msg.type) {
      case "HELLO": {
        state.workspace = msg.workspace || "";
        state.workspaceName = msg.workspaceName || "workspace";
        state.extensionConnected = Boolean(msg.extensionConnected);
        if (msg.agent) state.agent = { ...state.agent, ...msg.agent };
        state.chats = msg.chats || [];
        state.activeChatId = msg.activeChatId || null;
        state.activeChatTitle = msg.activeChatTitle || "";
        state.sessions = msg.sessions || [];
        state.activeSessionId = msg.activeSessionId || null;
        state.currentModel = msg.currentModel || "";
        if (Array.isArray(msg.models)) state.models = filterValidModels(msg.models);
        if (typeof msg.modelsScanned === "boolean") state.modelsScanned = msg.modelsScanned;
        if (msg.thinkingLevel) state.thinkingLevel = { ...state.thinkingLevel, ...msg.thinkingLevel };
        renderCurrentModelUi();
        if (state.extensionConnected) {
          sendWs({ type: "GET_CURRENT_MODEL" });
        }
        state.geminiTabs = msg.geminiTabs || [];
        state.primaryTabId = msg.primaryTabId ?? null;
        if (msg.roleTabMap) state.roleTabMap = msg.roleTabMap;
        state.selectorDefaults = msg.defaults || {};
        state.selectorOverrides = msg.selectorOverrides || {};
        state.rules = msg.rules || "";
        state.memory = msg.memory || {};
        state.repoMap = msg.repoMap || "";
        state.checkpoints = msg.checkpoints || [];
        state.artifacts = msg.artifacts || [];
        state.bgProcesses = msg.bgProcesses || [];

        state.pendingDiffs.clear();
        for (const d of msg.pendingDiffs || []) {
          state.pendingDiffs.set(d.id, d);
          state.diffHistory.set(d.id, d);
        }
        state.pendingCommands.clear();
        for (const c of msg.pendingCommands || []) {
          state.pendingCommands.set(c.id, c);
        }

        updateWorkspaceUi();
        updateBridgeUi();
        renderChatsDropdown();
        renderLocalSessions();
        renderCurrentModelUi();
        renderAgentState();
        renderCheckpoints();
        renderArtifactsUi();
        renderKnowledge();
        renderBgProcesses();
        updatePendingDiffBadge();

        $("terminalLogList").innerHTML = "";
        $("bridgeLogList").innerHTML = "";
        for (const entry of msg.logs || []) appendLogEntry(entry);

        resetChatStreamUi();
        for (const h of msg.history || []) appendChatEvent(h);
        if (msg.activeStream || msg.activeThoughts) {
          updateStreamBubble(
            msg.activeStream || "",
            state.agent.activeStage,
            msg.activeThoughts || "",
            msg.activeThoughtMs || 0
          );
        }
        break;
      }

      case "EXTENSION_STATUS":
        state.extensionConnected = Boolean(msg.connected);
        updateBridgeUi();
        if (state.extensionConnected) {
          sendWs({ type: "SCAN_CHATS" });
          sendWs({ type: "GET_CURRENT_MODEL" });
          sendWs({ type: "LIST_GEMINI_TABS" });
        }
        break;

      case "AGENT_STATE": {
        const prevState = state.agent.state;
        const prevBusy = Boolean(state.agent.busy);
        state.agent = { ...state.agent, ...msg };
        renderAgentState();
        renderAnalyticsPanel();
        if (prevBusy && state.agent.state === "idle") {
          notifyAgentEvent("done", "Antigravity IDE — Hoàn tất!", "Agent đã hoàn thành nhiệm vụ.");
        } else if (prevState !== "paused" && state.agent.state === "paused") {
          notifyAgentEvent("error", "Antigravity IDE — Đã tạm dừng", state.agent.pauseReason || "Agent cần bạn kiểm tra.");
        }
        break;
      }

      case "FILE_TREE":
        state.tree = msg.tree || [];
        state.flatFiles = flattenTree(state.tree);
        state.flatFolders = flattenFolders(state.tree);
        if (msg.workspace) {
          state.workspace = msg.workspace;
          state.workspaceName = msg.workspace.split(/[\\/]/).filter(Boolean).pop() || "workspace";
          updateWorkspaceUi();
        }
        if (msg.repoMap !== undefined) {
          state.repoMap = msg.repoMap;
          $("repoMapPre").textContent = state.repoMap;
        }
        renderFileTree();
        break;

      case "FILE_CHANGED":
        if (msg.path) reloadOpenTabIfClean(msg.path);
        break;

      case "SESSION_SWITCHED":
        state.sessions = msg.sessions || [];
        state.activeSessionId = msg.activeSessionId || null;
        renderLocalSessions();
        resetChatStreamUi();
        for (const h of msg.history || []) appendChatEvent(h);
        break;

      case "WORKSPACE_CHANGED":
        if (Array.isArray(msg.sessions)) {
          state.sessions = msg.sessions;
          state.activeSessionId = msg.activeSessionId || null;
          renderLocalSessions();
        }
        if (Array.isArray(msg.history)) {
          resetChatStreamUi();
          for (const h of msg.history) appendChatEvent(h);
        }
        state.workspace = msg.workspace || "";
        state.workspaceName = msg.workspaceName || "workspace";
        state.tree = msg.tree || [];
        state.flatFiles = flattenTree(state.tree);
        state.flatFolders = flattenFolders(state.tree);
        state.openTabs = [];
        state.activeTabPath = null;
        state.rules = msg.rules || "";
        state.memory = msg.memory || {};
        state.repoMap = msg.repoMap || "";
        state.checkpoints = msg.checkpoints || [];
        state.artifacts = msg.artifacts || [];
        state.problems.clear();
        updateWorkspaceUi();
        renderFileTree();
        renderEditorTabs();
        renderActiveEditor();
        renderCheckpoints();
        renderArtifactsUi();
        renderKnowledge();
        renderProblems();
        showToast(`Đã mở workspace: ${state.workspaceName}`, "success");
        break;

      case "CHATS_LIST":
        state.chats = msg.chats || [];
        if (msg.activeChatId) {
          state.activeChatId = msg.activeChatId;
          state.activeChatTitle = msg.activeTitle || (msg.activeChatId === "new-chat" ? "Cuộc trò chuyện mới" : "");
        } else if (state.activeChatId === "new-chat") {
          state.activeChatTitle = state.activeChatTitle || "Cuộc trò chuyện mới";
        } else {
          state.activeChatId = null;
          state.activeChatTitle = msg.activeTitle || "";
        }
        renderChatsDropdown();
        break;

      case "CHAT_SELECTED":
        if (msg.ok) {
          if (msg.isNew) {
            state.chats = (state.chats || []).map((c) => ({ ...c, active: false }));
          }
          state.activeChatId = msg.chatId || (msg.isNew ? "new-chat" : null);
          state.activeChatTitle = msg.title || (msg.isNew ? "Cuộc trò chuyện mới" : "");
          renderChatsDropdown();
          showToast(`Đã chuyển chat: ${state.activeChatTitle || "Mới"}`, "success");
        } else if (msg.error) {
          showToast(msg.error, "error");
        }
        break;

      case "CURRENT_MODEL":
        if (msg.currentModel) state.currentModel = msg.currentModel;
        renderCurrentModelUi();
        break;

      case "MODELS_LIST":
        state.modelsLoading = false;
        if (Array.isArray(msg.models)) state.models = filterValidModels(msg.models);
        if (typeof msg.scanned === "boolean") state.modelsScanned = msg.scanned;
        if (msg.currentModel) state.currentModel = msg.currentModel;
        if (msg.thinkingLevel) state.thinkingLevel = { ...state.thinkingLevel, ...msg.thinkingLevel };
        state.modelsError = msg.error || "";
        renderCurrentModelUi();
        break;

      case "MODEL_SELECTED":
        state.modelsLoading = false;
        if (msg.currentModel) state.currentModel = msg.currentModel;
        if (Array.isArray(msg.models)) state.models = filterValidModels(msg.models);
        if (msg.thinkingLevel) state.thinkingLevel = { ...state.thinkingLevel, ...msg.thinkingLevel };
        if (msg.ok === false && msg.error) showToast(msg.error, "error");
        else if (msg.ok && msg.modelName) showToast(`Đã chuyển model: ${msg.modelName}`, "success", 1800);
        renderCurrentModelUi();
        break;

      case "GEMINI_TABS":
        state.geminiTabs = msg.tabs || [];
        state.primaryTabId = msg.primaryTabId ?? null;
        if (msg.roleTabMap) state.roleTabMap = msg.roleTabMap;
        renderGeminiTabsList();
        break;

      case "SELECTORS_DATA":
        state.selectorDefaults = msg.defaults || state.selectorDefaults;
        state.selectorOverrides = msg.overrides || {};
        $("selectorsJsonInput").value = JSON.stringify(msg.selectors || state.selectorDefaults, null, 2);
        break;

      case "SELECTORS_SAVED":
        showToast(msg.note || "Đã lưu & đồng bộ DOM Selectors.", "success");
        break;

      case "CHECKPOINTS_LIST":
        state.checkpoints = msg.checkpoints || [];
        renderCheckpoints();
        break;

      case "ARTIFACT_UPDATED":
        state.artifacts = msg.artifacts || [];
        if (msg.artifact?.filename) state.activeArtifactFile = msg.artifact.filename;
        renderArtifactsUi();
        break;

      case "RULES_UPDATED":
        state.rules = msg.rules || "";
        $("rulesTextarea").value = state.rules;
        break;

      case "MEMORY_UPDATED":
        state.memory = msg.memory || {};
        renderMemoryPanel();
        break;

      case "CHILD_WORKERS_STATE": {
        const strip = $("childWorkersStrip");
        const list = $("childWorkersList");
        const badge = $("tokenOptimizerBadge");
        const workers = Array.isArray(msg.workers) ? msg.workers : [];
        if (badge && msg.tokenStats) {
          const saved = Number(msg.tokenStats.savedTokens || 0);
          badge.textContent = saved > 0 ? `-${saved} tok` : `~${msg.tokenStats.totalPromptTokens || 0} tok`;
        }
        if (strip && list) {
          if (workers.length === 0) {
            strip.classList.add("hidden");
            list.innerHTML = "";
          } else {
            strip.classList.remove("hidden");
            list.innerHTML = workers
              .map((w) => {
                const dot =
                  w.status === "done"
                    ? "text-emerald-400"
                    : w.status === "error" || w.status === "stopped"
                    ? "text-rose-400"
                    : "text-amber-300 animate-pulse";
                const statusText =
                  w.status === "spawning"
                    ? "Đang mở tab..."
                    : w.status === "running"
                    ? `Bước ${w.step || 1}`
                    : w.status === "done"
                    ? "Xong"
                    : w.status === "error"
                    ? "Lỗi"
                    : "Đã dừng";
                const filesTxt = w.files?.length ? ` · ${w.files.join(", ")}` : "";
                return `<div class="flex items-center justify-between gap-2 text-[10.5px] bg-black/20 rounded px-2 py-1" data-worker-id="${escapeHtml(w.workerId)}">
                  <span class="truncate text-slate-200"><span class="${dot}">●</span> <b>${escapeHtml(w.name)}</b><span class="text-slate-400">${escapeHtml(filesTxt)}</span></span>
                  <span class="font-mono text-[10px] text-slate-400 shrink-0">${escapeHtml(statusText)}</span>
                </div>`;
              })
              .join("");
          }
        }
        break;
      }

      case "CHILD_WORKER_STREAM":
        break;

      case "BG_PROCESSES":
        state.bgProcesses = msg.processes || [];
        renderBgProcesses();
        break;

      case "LOG":
        if (msg.entry) appendLogEntry(msg.entry);
        break;

      case "LOGS_CLEARED":
        $("terminalLogList").innerHTML = "";
        $("bridgeLogList").innerHTML = "";
        break;

      case "CHAT_CLEARED":
        resetChatStreamUi();
        break;

      case "AGENT_STREAM":
        updateStreamBubble(
          msg.text || "",
          msg.stage || state.agent.activeStage,
          msg.thoughts || "",
          msg.thoughtDurationMs || 0
        );
        break;

      case "PENDING_DIFF":
        if (msg.diff) {
          state.pendingDiffs.set(msg.diff.id, msg.diff);
          updatePendingDiffBadge();
          showDiff(msg.diff, { focusTab: true });
          notifyAgentEvent("approval", "Antigravity IDE — Chờ duyệt Diff", `Sửa tệp: ${msg.diff.path}`);
        }
        break;

      case "DIFF_RESOLVED": {
        const d = state.pendingDiffs.get(msg.id) || state.diffHistory.get(msg.id);
        state.pendingDiffs.delete(msg.id);
        updatePendingDiffBadge();
        if (d) {
          d.status = msg.approved ? "applied" : "rejected";
          if (state.activeDiffId === msg.id) showDiff(d, { focusTab: false });
        }
        break;
      }

      case "PENDING_COMMAND":
        state.pendingCommands.set(msg.id, msg);
        createOrUpdateToolCard({ id: msg.toolId, name: "run_command", status: "pending", approvalId: msg.id });
        notifyAgentEvent("approval", "Antigravity IDE — Chờ duyệt lệnh", msg.command || "Lệnh Terminal");
        break;

      case "COMMAND_RESOLVED":
        state.pendingCommands.delete(msg.id);
        createOrUpdateToolCard({
          id: msg.toolId,
          name: "run_command",
          status: msg.approved ? "running" : "skipped"
        });
        break;

      case "INSPECT_RUNTIME_REQUEST":
        handleInspectRuntimeRequest(msg);
        break;

      case "HANDOFF_STATUS":
        updateHandoffBar(msg.status);
        break;

      case "USER_MESSAGE":
      case "AGENT_MESSAGE":
      case "NOTE":
      case "ERROR":
      case "TOOL_START":
      case "TOOL_UPDATE":
      case "TOOL_RESULT":
      case "AGENT_QUESTION":
      case "QUESTION_RESOLVED":
        appendChatEvent(msg);
        break;

      default:
        break;
    }
  }

  // =========================================================================
  // DOM EVENT BINDINGS & GLOBAL KEYBOARD SHORTCUTS
  // =========================================================================

  function updateHandoffBar(status) {
    const pill = $("handoffPhasePill");
    if (!pill || !status) return;
    const labels = {
      idle: status.handoffExists ? "HANDOFF.md sẵn sàng" : "Sẵn sàng",
      planning: "B1: Gemini đang lập...",
      waiting_antigravity: "Chờ Antigravity sửa code",
      running_antigravity: "B2: Antigravity đang chạy...",
      reviewing: "B3: Gemini đang review...",
      done: "Hoàn tất ✓",
      error: "Lỗi — kiểm tra tab Gemini"
    };
    const palette = {
      idle: { bg: "rgba(20,184,166,0.16)", fg: "#5eead4" },
      planning: { bg: "rgba(56,189,248,0.18)", fg: "#7dd3fc" },
      waiting_antigravity: { bg: "rgba(245,158,11,0.18)", fg: "#fcd34d" },
      running_antigravity: { bg: "rgba(99,102,241,0.2)", fg: "#c7d2fe" },
      reviewing: { bg: "rgba(56,189,248,0.18)", fg: "#7dd3fc" },
      done: { bg: "rgba(34,197,94,0.18)", fg: "#4ade80" },
      error: { bg: "rgba(239,68,68,0.2)", fg: "#fca5a5" }
    };
    const c = palette[status.phase] || palette.idle;
    pill.textContent = labels[status.phase] || "Handoff";
    pill.style.background = c.bg;
    pill.style.color = c.fg;
    pill.title = status.lastError || "";
    const s2 = $("btnHandoffStep2");
    if (s2) {
      s2.textContent = status.agyInstalled ? "2. Code (AG CLI)" : "2. Code (AG IDE)";
    }
  }

  function bindEvents() {
    // Top bar
    $("btnWorkspacePill").addEventListener("click", (e) => {
      e.stopPropagation();
      togglePopover("workspacePopover");
      setTimeout(() => $("workspacePathInput")?.focus(), 20);
    });

    async function loadFolderBrowser(targetPath) {
      const panel = $("folderBrowserPanel");
      const drivesEl = $("folderBrowserDrives");
      const listEl = $("folderBrowserList");
      panel.classList.remove("hidden");
      listEl.innerHTML = '<div class="text-[11px] text-slate-400 px-2 py-2">Đang tải danh sách thư mục...</div>';
      try {
        const q = targetPath ? `?path=${encodeURIComponent(targetPath)}` : "";
        const res = await apiJson(`/api/browse-dirs${q}`);
        $("workspacePathInput").value = res.currentPath || "";

        const curRoot = (res.currentPath || "").slice(0, 3).toUpperCase();
        drivesEl.innerHTML = (res.drives || [])
          .map(
            (d) =>
              `<button type="button" class="ag-drive-btn${d.toUpperCase() === curRoot ? " active" : ""}" data-dir="${escapeHtml(d)}">${escapeHtml(d.replace(/\\$/, ""))}</button>`
          )
          .join("");

        const rows = [];
        if (res.parentPath) {
          rows.push(
            `<button type="button" class="ag-folder-item text-indigo-300" data-dir="${escapeHtml(res.parentPath)}"><span>↩</span><span>.. (Lên 1 cấp)</span></button>`
          );
        }
        for (const d of res.dirs || []) {
          rows.push(
            `<button type="button" class="ag-folder-item" data-dir="${escapeHtml(d.path)}"><span>📁</span><span class="truncate">${escapeHtml(d.name)}</span></button>`
          );
        }
        listEl.innerHTML =
          rows.length > 0
            ? rows.join("")
            : '<div class="text-[11px] text-slate-400 px-2 py-2">(Thư mục không có thư mục con)</div>';
      } catch (err) {
        listEl.innerHTML = `<div class="text-[11px] text-red-300 px-2 py-2">${escapeHtml(err.message)}</div>`;
      }
    }

    $("btnPickWorkspaceFolder").addEventListener("click", (e) => {
      e.stopPropagation();
      const panel = $("folderBrowserPanel");
      if (!panel.classList.contains("hidden")) {
        panel.classList.add("hidden");
        return;
      }
      const startPath = $("workspacePathInput").value.trim() || state.workspace;
      loadFolderBrowser(startPath);
    });

    $("folderBrowserPanel").addEventListener("click", (e) => {
      e.stopPropagation();
      const btn = e.target.closest("[data-dir]");
      if (!btn) return;
      loadFolderBrowser(btn.dataset.dir);
    });

    $("folderBrowserPanel").addEventListener("dblclick", (e) => {
      e.stopPropagation();
      const btn = e.target.closest("[data-dir]");
      if (!btn) return;
      $("workspacePathInput").value = btn.dataset.dir;
      $("btnOpenWorkspace").click();
    });

    $("btnOpenWorkspace").addEventListener("click", async () => {
      const target = $("workspacePathInput").value.trim();
      if (!target) return;
      try {
        await apiJson("/api/workspace", {
          method: "POST",
          body: JSON.stringify({ path: target, createIfMissing: $("chkCreateWorkspace").checked })
        });
        closeAllPopovers();
      } catch (err) {
        showToast(err.message, "error");
      }
    });
    $("workspacePathInput").addEventListener("keydown", (e) => {
      if (e.key === "Enter") $("btnOpenWorkspace").click();
    });

    $("btnCommandPalette").addEventListener("click", openCommandPalette);
    $("bridgeStatusPill").addEventListener("click", () => {
      if (state.extensionConnected) sendWs({ type: "SCAN_CHATS" });
      else openSettingsModal("tabs");
    });

    $("btnToggleLeft").addEventListener("click", () => toggleLeftSidebar());
    $("btnToggleBottom").addEventListener("click", () => toggleBottomDrawer());
    $("btnToggleRight").addEventListener("click", () => toggleRightSidebar());
    $("btnOpenSettings").addEventListener("click", () => openSettingsModal("agent"));
    $("railBtnSettings").addEventListener("click", () => openSettingsModal("agent"));
    $("railBtnPreview").addEventListener("click", () => switchCenterView("preview"));

    // Left Rail
    document.querySelectorAll(".ag-rail-btn[data-rail]").forEach((btn) => {
      btn.addEventListener("click", () => switchLeftRail(btn.dataset.rail));
    });

    // Explorer controls
    $("btnNewFile").addEventListener("click", () => promptCreateFile(""));
    $("btnNewFolder").addEventListener("click", promptCreateFolder);
    $("btnRefreshTree").addEventListener("click", () => sendWs({ type: "REFRESH_TREE" }));
    $("btnCollapseTree")?.addEventListener("click", () => {
      state.expandedDirs.clear();
      renderFileTree();
    });
    $("fileFilterInput").addEventListener("input", renderFileTree);

    // Global Search
    $("btnSearchRegex").addEventListener("click", () => {
      state.searchRegex = !state.searchRegex;
      $("btnSearchRegex").classList.toggle("active", state.searchRegex);
    });
    $("btnRunGlobalSearch").addEventListener("click", runGlobalSearch);
    $("btnClearSearch").addEventListener("click", () => {
      $("globalSearchInput").value = "";
      $("globalSearchResults").innerHTML = "";
      $("globalSearchMeta").textContent = "Nhập từ khóa và nhấn Enter";
    });
    $("globalSearchInput").addEventListener("keydown", (e) => {
      if (e.key === "Enter") runGlobalSearch();
    });

    // Checkpoints & Knowledge
    $("btnRefreshCheckpoints").addEventListener("click", async () => {
      try {
        const res = await apiJson("/api/checkpoints");
        state.checkpoints = res.checkpoints || [];
        renderCheckpoints();
      } catch (err) {
        showToast(err.message, "error");
      }
    });

    document.querySelectorAll(".ag-subtab[data-know]").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll(".ag-subtab[data-know]").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        const map = { rules: "knowRules", artifacts: "knowArtifacts", map: "knowMap", memory: "knowMemory", stats: "knowStats" };
        Object.values(map).forEach((id) => $(id)?.classList.remove("active"));
        $(map[btn.dataset.know])?.classList.add("active");
      });
    });

    $("btnRefreshKnowledge").addEventListener("click", async () => {
      try {
        const res = await apiJson("/api/rules-memory");
        state.rules = res.rules || "";
        state.memory = res.memory || {};
        state.repoMap = res.repoMap || "";
        renderKnowledge();
        showToast("Đã làm mới Repo Map & Memory.", "info", 1800);
      } catch (err) {
        showToast(err.message, "error");
      }
    });

    $("btnSaveRules").addEventListener("click", async () => {
      try {
        await apiJson("/api/rules", {
          method: "POST",
          body: JSON.stringify({ content: $("rulesTextarea").value })
        });
        showToast("Đã lưu .gemini-ide/rules.md", "success");
      } catch (err) {
        showToast(err.message, "error");
      }
    });

    const submitNewLesson = async () => {
      const input = $("newLessonInput");
      const text = String(input?.value || "").trim();
      if (text.length < 8) {
        showToast("Bài học cần ít nhất 8 ký tự.", "warn");
        return;
      }
      try {
        const res = await apiJson("/api/memory/lesson", {
          method: "POST",
          body: JSON.stringify({ lesson: text, category: "pattern" })
        });
        state.memory = res.memory || state.memory;
        renderMemoryPanel();
        if (input) input.value = "";
        showToast("Agent đã ghi nhớ bài học mới.", "success");
      } catch (err) {
        showToast(err.message, "error");
      }
    };
    $("btnAddLesson")?.addEventListener("click", submitNewLesson);
    $("newLessonInput")?.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        submitNewLesson();
      }
    });
    updateAlertsBtnUi();
    $("btnToggleAlerts")?.addEventListener("click", async () => {
      alertsEnabled = !alertsEnabled;
      try {
        localStorage.setItem(ALERTS_STORAGE_KEY, alertsEnabled ? "1" : "0");
      } catch {
        // Bỏ qua.
      }
      updateAlertsBtnUi();
      if (alertsEnabled) {
        if ("Notification" in window && Notification.permission === "default") {
          try {
            await Notification.requestPermission();
          } catch {
            // Bỏ qua.
          }
        }
        playAlertTone("done");
        showToast("Đã bật âm thanh & thông báo Desktop.", "success");
      } else {
        showToast("Đã tắt âm thanh & thông báo Desktop.", "info");
      }
    });

    $("btnResetAnalytics")?.addEventListener("click", async () => {
      try {
        const res = await apiJson("/api/analytics/reset", { method: "POST" });
        state.memory = res.memory || state.memory;
        renderMemoryPanel();
        showToast("Đã đặt lại bảng thống kê hiệu suất.", "info");
      } catch (err) {
        showToast(err.message, "error");
      }
    });

    $("btnNewLocalSession")?.addEventListener("click", async () => {
      closeAllPopovers();
      try {
        await apiJson("/api/sessions/new", { method: "POST" });
        showToast("Đã tạo phiên chat cục bộ mới.", "success");
      } catch (err) {
        showToast(err.message, "error");
      }
    });

    $("chkSmartModelRouting")?.addEventListener("change", (e) => {
      const enabled = Boolean(e.target.checked);
      sendWs({ type: "SET_SETTINGS", smartModelRouting: enabled });
      showToast(
        enabled
          ? "Đã bật Smart Model Router (tự chọn Hydrogen / Neon / Carbon theo độ khó)."
          : "Đã tắt Smart Model Router (giữ model bạn chọn thủ công).",
        "info"
      );
    });

    $("btnCloseChildTabs")?.addEventListener("click", () => {
      sendWs({ type: "CLOSE_ALL_CHILD_TABS" });
      showToast("Đã gửi lệnh đóng các khung chat con.", "info");
    });

    $("btnTrainProject")?.addEventListener("click", async () => {
      const btn = $("btnTrainProject");
      if (btn) btn.disabled = true;
      try {
        const res = await apiJson("/api/memory/train", { method: "POST" });
        state.memory = res.memory || state.memory;
        renderMemoryPanel();
        showToast(`Đã tự train xong dự án (${(res.profile?.stack || []).join(", ") || "OK"}).`, "success");
      } catch (err) {
        showToast(err.message, "error");
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    // Center View Tabs & Welcome actions
    document.querySelectorAll(".ag-view-tab[data-view]").forEach((btn) => {
      btn.addEventListener("click", () => switchCenterView(btn.dataset.view));
    });
    $("welcomeCmdPalette").addEventListener("click", openCommandPalette);
    $("welcomeGlobalSearch").addEventListener("click", () => switchLeftRail("search"));
    $("welcomeOpenPreview").addEventListener("click", () => switchCenterView("preview"));
    $("welcomeFocusAgent").addEventListener("click", () => {
      toggleRightSidebar(true);
      $("promptInput")?.focus();
    });

    // Code Editor events
    const editorTa = $("editorTextarea");
    editorTa.addEventListener("input", () => {
      const tab = state.openTabs.find((t) => t.path === state.activeTabPath);
      if (!tab) return;
      tab.content = editorTa.value;
      renderSyntaxHighlight(tab.content, tab.path);
      $("editorDirtyDot").classList.toggle("hidden", tab.content === tab.savedContent);
      renderEditorTabs();
      updateCursorStatus();
    });
    editorTa.addEventListener("scroll", syncEditorScroll);
    editorTa.addEventListener("keyup", updateCursorStatus);
    editorTa.addEventListener("click", updateCursorStatus);
    editorTa.addEventListener("keydown", (e) => {
      if (e.key === "Tab") {
        e.preventDefault();
        const s = editorTa.selectionStart;
        const end = editorTa.selectionEnd;
        editorTa.value = `${editorTa.value.slice(0, s)}  ${editorTa.value.slice(end)}`;
        editorTa.selectionStart = editorTa.selectionEnd = s + 2;
        editorTa.dispatchEvent(new Event("input"));
      }
    });
    $("btnSaveFile").addEventListener("click", saveActiveFile);
    $("btnPinCurrentFile").addEventListener("click", () => {
      if (state.activeTabPath) pinFileToComposer(state.activeTabPath);
    });

    // Diff actions
    $("btnAcceptDiff").addEventListener("click", () => {
      if (state.activeDiffId) sendWs({ type: "DIFF_DECISION", id: state.activeDiffId, approved: true });
    });
    $("btnRejectDiff").addEventListener("click", () => {
      if (state.activeDiffId) sendWs({ type: "DIFF_DECISION", id: state.activeDiffId, approved: false });
    });

    // Artifacts Approve Plan
    $("btnApprovePlan").addEventListener("click", () => {
      sendWs({ type: "APPROVE_PLAN" });
      showToast("Đã duyệt kế hoạch — kích hoạt 4-Agent Pipeline!", "success");
    });

    // Sprite controls
    $("spriteGridSelect").addEventListener("change", () => {
      $("spriteGridCustom").classList.toggle("hidden", $("spriteGridSelect").value !== "custom");
      drawSpriteCanvas();
    });
    $("spriteGridCustom").addEventListener("input", drawSpriteCanvas);
    $("spriteZoomRange").addEventListener("input", drawSpriteCanvas);

    // Preview controls
    $("btnReloadPreview").addEventListener("click", () => reloadPreview());
    $("previewEntryInput").addEventListener("keydown", (e) => {
      if (e.key === "Enter") reloadPreview();
    });
    $("btnSendPreviewToTester").addEventListener("click", async () => {
      const screenshotDataUrl = await requestPreviewSnapshot();
      sendWs({
        type: "SEND_PREVIEW_TO_TESTER",
        telemetry: state.telemetry,
        screenshotDataUrl
      });
      showToast("Đã gửi ảnh chụp Canvas & Telemetry cho Tester Sub-Agent.", "success");
    });

    // Bottom Drawer tabs & interactive terminal
    document.querySelectorAll(".ag-bottom-tab[data-bottom]").forEach((btn) => {
      btn.addEventListener("click", () => switchBottomTab(btn.dataset.bottom));
    });
    $("btnClearLogs").addEventListener("click", () => sendWs({ type: "CLEAR_LOGS" }));
    $("btnCollapseBottom").addEventListener("click", () => toggleBottomDrawer(false));
    $("sbProblemsBtn").addEventListener("click", () => switchBottomTab("problems"));

    $("terminalInputForm").addEventListener("submit", (e) => {
      e.preventDefault();
      executeInteractiveTerminalCommand($("terminalCmdInput").value);
    });
    $("terminalCmdInput").addEventListener("keydown", (e) => {
      if (e.key === "ArrowUp") {
        e.preventDefault();
        if (state.termHistory.length > 0) {
          state.termHistoryIdx = Math.min(state.termHistory.length - 1, state.termHistoryIdx + 1);
          $("terminalCmdInput").value = state.termHistory[state.termHistoryIdx];
        }
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        if (state.termHistoryIdx > 0) {
          state.termHistoryIdx--;
          $("terminalCmdInput").value = state.termHistory[state.termHistoryIdx];
        } else {
          state.termHistoryIdx = -1;
          $("terminalCmdInput").value = "";
        }
      }
    });

    // Right Agent Header (Custom Antigravity Chat Switcher Popover)
    $("chatTriggerBtn").addEventListener("click", (e) => {
      e.stopPropagation();
      togglePopover("chatPopover");
    });
    $("btnPopoverSyncChats").addEventListener("click", (e) => {
      e.stopPropagation();
      sendWs({ type: "SCAN_CHATS" });
      showToast("Đang đồng bộ Top 10 Chat từ Gemini Web...", "info", 1800);
    });
    $("btnPopoverNewChat").addEventListener("click", (e) => {
      e.stopPropagation();
      closeAllPopovers();
      sendWs({ type: "NEW_CHAT" });
    });
    $("btnSyncChats").addEventListener("click", () => {
      sendWs({ type: "SCAN_CHATS" });
      showToast("Đang đồng bộ Top 10 Chat từ Gemini Web...", "info", 1800);
    });
    $("btnNewChat").addEventListener("click", () => sendWs({ type: "NEW_CHAT" }));
    $("btnTurnHandoff").addEventListener("click", () => {
      if (window.confirm("Nén ngữ cảnh hiện tại và chuyển sang đoạn chat mới (/compact)?")) {
        sendWs({ type: "TRIGGER_HANDOFF" });
      }
    });
    $("btnClearLocalChat").addEventListener("click", () => sendWs({ type: "CLEAR_CHAT_LOCAL" }));

    // Pinned Progress Card collapse
    $("btnToggleProgressCard").addEventListener("click", () => {
      state.progressExpanded = !state.progressExpanded;
      renderProgressCard();
    });

    // Starter chips
    document.querySelectorAll(".ag-starter-chip[data-prompt]").forEach((btn) => {
      btn.addEventListener("click", () => {
        $("promptInput").value = btn.dataset.prompt;
        autoGrowPrompt();
        $("promptInput").focus();
      });
    });

    // Status strip controls
    $("btnPauseAgent").addEventListener("click", () => sendWs({ type: "PAUSE_AGENT" }));
    $("btnResumeAgent").addEventListener("click", () => sendWs({ type: "RESUME_AGENT" }));
    $("btnStopAgent").addEventListener("click", () => sendWs({ type: "STOP_AGENT" }));

    // Smart auto-scroll & floating Scroll-to-Bottom button
    const chatStreamEl = $("chatStream");
    chatStreamEl.addEventListener("scroll", () => {
      state.stickToBottom = isChatNearBottom();
      updateScrollBottomBtn();
    });
    $("btnScrollChatBottom").addEventListener("click", () => scrollChatBottom(true));

    // Delegated Thought toggle / Copy / Save / Reuse handlers inside chat stream
    chatStreamEl.addEventListener("click", async (e) => {
      const thoughtToggle = e.target.closest("[data-thought-toggle]");
      if (thoughtToggle) {
        const box = thoughtToggle.closest(".ag-thought-box");
        if (!box) return;
        const willExpand = !box.classList.contains("expanded");
        box.classList.toggle("expanded", willExpand);
        if (state.streamBubbleEl && state.streamBubbleEl.contains(box)) {
          state.liveThoughtExpanded = willExpand;
        }
        return;
      }
      const qOptBtn = e.target.closest(".ag-question-opt[data-q-opt]");
      if (qOptBtn && !qOptBtn.disabled) {
        const qCard = qOptBtn.closest(".ag-question-card[data-question-id]");
        if (qCard) sendWs({ type: "QUESTION_ANSWER", id: qCard.dataset.questionId, answer: qOptBtn.dataset.qOpt });
        return;
      }
      const qSendBtn = e.target.closest('[data-q-send="true"]');
      if (qSendBtn) {
        const qCard = qSendBtn.closest(".ag-question-card[data-question-id]");
        const val = qCard?.querySelector('[data-q-input="true"]')?.value.trim();
        if (qCard && val) sendWs({ type: "QUESTION_ANSWER", id: qCard.dataset.questionId, answer: val });
        return;
      }
      const codeSaveBtn = e.target.closest(".ag-code-save-btn");
      if (codeSaveBtn) {
        const codeEl = codeSaveBtn.closest(".ag-code-wrap")?.querySelector("pre code");
        if (!codeEl) return;
        const suggested = codeSaveBtn.dataset.suggestedPath || "output.txt";
        const targetPath = window.prompt("Nhập đường dẫn tệp để lưu vào workspace:", suggested);
        if (!targetPath) return;
        await saveCodeToWorkspace(targetPath, codeEl.textContent || "", codeSaveBtn);
        return;
      }
      const applyChip = e.target.closest(".ag-apply-file-chip");
      if (applyChip) {
        const msgEl = applyChip.closest(".ag-msg-agent");
        const idx = Number(applyChip.dataset.applyIdx);
        const fileObj = msgEl?._extractedFiles?.[idx];
        if (!fileObj) return;
        await saveCodeToWorkspace(fileObj.path, fileObj.content, applyChip);
        return;
      }
      const saveAllBtn = e.target.closest('[data-save-all="true"]');
      if (saveAllBtn) {
        const msgEl = saveAllBtn.closest(".ag-msg-agent");
        const files = msgEl?._extractedFiles || [];
        if (files.length === 0) return;
        saveAllBtn.disabled = true;
        let saved = 0;
        for (let i = 0; i < files.length; i++) {
          const chip = msgEl.querySelector(`.ag-apply-file-chip[data-apply-idx="${i}"]`);
          const ok = await saveCodeToWorkspace(files[i].path, files[i].content, chip);
          if (ok) saved++;
        }
        saveAllBtn.disabled = false;
        saveAllBtn.textContent = `Đã lưu ${saved}/${files.length} ✓`;
        return;
      }
      const codeCopyBtn = e.target.closest(".ag-code-copy-btn");
      if (codeCopyBtn) {
        const codeEl = codeCopyBtn.closest(".ag-code-wrap")?.querySelector("pre code");
        if (codeEl) copyTextWithFeedback(codeEl.textContent || "", codeCopyBtn);
        return;
      }
      const msgBtn = e.target.closest("[data-msg-action]");
      if (!msgBtn) return;
      const action = msgBtn.dataset.msgAction;
      if (action === "copy-agent") {
        const raw = msgBtn.closest(".ag-msg-agent")?.dataset.rawMarkdown || "";
        copyTextWithFeedback(raw, msgBtn);
      } else if (action === "copy-user") {
        const raw = msgBtn.closest(".ag-msg-user-wrap")?.querySelector(".ag-msg-user")?.dataset.rawText || "";
        copyTextWithFeedback(raw, msgBtn);
      } else if (action === "reuse-user") {
        const raw = msgBtn.closest(".ag-msg-user-wrap")?.querySelector(".ag-msg-user")?.dataset.rawText || "";
        const ta = $("promptInput");
        ta.value = raw;
        autoGrowPrompt();
        updateSendButtonMode();
        ta.focus();
      }
    });

    // Queued follow-up prompt actions
    $("queuedPromptsStrip").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-q-action]");
      if (!btn) return;
      const action = btn.dataset.qAction;
      const idx = Number(btn.dataset.qIdx);
      if (action === "clear") {
        state.promptQueue = [];
        renderPromptQueue();
      } else if (action === "remove" && Number.isFinite(idx)) {
        state.promptQueue.splice(idx, 1);
        renderPromptQueue();
      } else if (action === "steer" && Number.isFinite(idx) && state.promptQueue[idx]) {
        const [item] = state.promptQueue.splice(idx, 1);
        renderPromptQueue();
        if (state.agent.busy) {
          state.pendingSteerItem = item;
          sendWs({ type: "STOP_AGENT" });
        } else {
          dispatchPromptPayload(item);
        }
      }
    });

    // Composer input, paste image, autocomplete, history & send
    const promptInput = $("promptInput");
    promptInput.addEventListener("input", () => {
      autoGrowPrompt();
      updateAutocomplete();
      updateSendButtonMode();
    });
    promptInput.addEventListener("keydown", (e) => {
      if (state.acItems.length > 0 && !$("composerPopup").classList.contains("hidden")) {
        if (e.key === "ArrowDown") {
          e.preventDefault();
          state.acIndex = (state.acIndex + 1) % state.acItems.length;
          highlightAutocompleteIndex();
          return;
        }
        if (e.key === "ArrowUp") {
          e.preventDefault();
          state.acIndex = (state.acIndex - 1 + state.acItems.length) % state.acItems.length;
          highlightAutocompleteIndex();
          return;
        }
        if (e.key === "Enter" || e.key === "Tab") {
          e.preventDefault();
          applyAutocompleteItem(state.acItems[state.acIndex]);
          return;
        }
        if (e.key === "Escape") {
          e.preventDefault();
          hideAutocomplete();
          return;
        }
      }

      if (e.key === "ArrowUp" && !promptInput.value && state.promptHistory.length > 0) {
        e.preventDefault();
        state.promptHistoryIdx = 0;
        promptInput.value = state.promptHistory[0];
        autoGrowPrompt();
        updateSendButtonMode();
        return;
      }
      if (e.key === "ArrowUp" && state.promptHistoryIdx >= 0 && promptInput.selectionStart === 0) {
        if (state.promptHistoryIdx + 1 < state.promptHistory.length) {
          e.preventDefault();
          state.promptHistoryIdx++;
          promptInput.value = state.promptHistory[state.promptHistoryIdx];
          autoGrowPrompt();
          updateSendButtonMode();
          return;
        }
      }
      if (e.key === "ArrowDown" && state.promptHistoryIdx >= 0 && promptInput.selectionEnd === promptInput.value.length) {
        e.preventDefault();
        state.promptHistoryIdx--;
        promptInput.value = state.promptHistoryIdx >= 0 ? state.promptHistory[state.promptHistoryIdx] : "";
        autoGrowPrompt();
        updateSendButtonMode();
        return;
      }

      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        sendPrompt();
      }
    });

    promptInput.addEventListener("paste", (e) => {
      const items = e.clipboardData?.items || [];
      for (const item of items) {
        if (item.type && item.type.startsWith("image/")) {
          const file = item.getAsFile();
          if (!file) continue;
          const reader = new FileReader();
          reader.onload = () => {
            state.pastedImages.push({
              name: file.name || `pasted-${Date.now()}.png`,
              dataUrl: reader.result
            });
            renderComposerAttachments();
          };
          reader.readAsDataURL(file);
        }
      }
    });

    $("btnQuickAttach").addEventListener("click", () => $("imageFilePicker").click());
    $("btnAttachSrc").addEventListener("click", () => {
      const hasSrc = (state.flatFolders || []).some((d) => d === "src" || d.endsWith("/src"));
      const srcDir = hasSrc
        ? state.flatFolders.find((d) => d === "src") || state.flatFolders.find((d) => d.endsWith("/src"))
        : ".";
      pinFileToComposer(srcDir);
    });
    $("imageFilePicker").addEventListener("change", (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        state.pastedImages.push({ name: file.name, dataUrl: reader.result });
        renderComposerAttachments();
      };
      reader.readAsDataURL(file);
      e.target.value = "";
    });

    $("chatStream").addEventListener("click", (e) => {
      const fileLink = e.target.closest(".ag-file-ref-link[data-open-file]");
      if (fileLink) {
        e.preventDefault();
        const filePath = fileLink.dataset.openFile;
        if (filePath) {
          openFileInEditor(filePath);
          switchCenterView("code");
        }
        return;
      }
    });

    $("btnSendPrompt").addEventListener("click", sendPrompt);

    // -----------------------------------------------------------------------
    // Handoff Mode Bar (Gemini web Plan/Review <-> Antigravity Code)
    // -----------------------------------------------------------------------
    async function refreshHandoffStatus() {
      try {
        const res = await apiJson("/api/handoff/status");
        if (res.status) updateHandoffBar(res.status);
      } catch {
        // ignore if server not ready yet
      }
    }

    if ($("btnHandoffStep1")) {
      $("btnHandoffStep1").addEventListener("click", async () => {
        const input = $("promptInput");
        const task = (input?.value || "").trim();
        if (!task) {
          showToast("Hãy nhập mô tả task vào ô chat rồi bấm '1. Plan (Gemini)'.", "warn");
          input?.focus();
          return;
        }
        try {
          const res = await apiJson("/api/handoff/step1", { method: "POST", body: JSON.stringify({ task }) });
          if (res.status) updateHandoffBar(res.status);
          if (input) input.value = "";
          showToast("Đã gửi Bước 1 sang Gemini web để lập HANDOFF.md.", "success");
        } catch (err) {
          showToast(`Lỗi Bước 1: ${err.message}`, "error");
        }
      });
    }

    if ($("btnHandoffStep2")) {
      $("btnHandoffStep2").addEventListener("click", async () => {
        try {
          const res = await apiJson("/api/handoff/step2", { method: "POST", body: JSON.stringify({ autoReview: true }) });
          if (res.status) updateHandoffBar(res.status);
          if (res.needManual && res.prompt) {
            try { await navigator.clipboard.writeText(res.prompt); } catch {}
            showToast("Chưa có agy CLI — đã copy Prompt Bước 2 vào clipboard. Dán vào Antigravity IDE!", "info");
          } else {
            showToast("Đang chạy Antigravity CLI theo HANDOFF.md...", "success");
          }
        } catch (err) {
          showToast(`Lỗi Bước 2: ${err.message}`, "error");
        }
      });
    }

    if ($("btnHandoffStep3")) {
      $("btnHandoffStep3").addEventListener("click", async () => {
        try {
          const res = await apiJson("/api/handoff/step3", { method: "POST" });
          if (res.status) updateHandoffBar(res.status);
          showToast("Đã gửi Bước 3 (Review) sang Gemini web.", "success");
        } catch (err) {
          showToast(`Lỗi Bước 3: ${err.message}`, "error");
        }
      });
    }

    if ($("btnHandoffStep4")) {
      $("btnHandoffStep4").addEventListener("click", async () => {
        try {
          const res = await apiJson("/api/handoff/step2", { method: "POST", body: JSON.stringify({ autoReview: false, step4: true }) });
          if (res.status) updateHandoffBar(res.status);
          if (res.needManual && res.prompt) {
            try { await navigator.clipboard.writeText(res.prompt); } catch {}
            showToast("Đã copy Prompt Bước 4 vào clipboard — dán vào Antigravity!", "info");
          } else {
            showToast("Đang chạy Antigravity sửa theo mục 5 HANDOFF.md...", "success");
          }
        } catch (err) {
          showToast(`Lỗi Bước 4: ${err.message}`, "error");
        }
      });
    }

    if ($("btnHandoffOpenMd")) {
      $("btnHandoffOpenMd").addEventListener("click", () => {
        openFileInEditor("HANDOFF.md");
        switchCenterView("code");
      });
    }

    refreshHandoffStatus();

    // Kéo thả tệp ảnh hoặc tệp dữ liệu lớn (.csv, .tsv, .log, .json, .txt, .md) trực tiếp vào khung chat
    const composerBox = document.querySelector(".ag-composer-box");
    if (composerBox) {
      composerBox.addEventListener("dragover", (e) => {
        e.preventDefault();
        composerBox.classList.add("ring-1", "ring-indigo-400/60");
      });
      composerBox.addEventListener("dragleave", () => {
        composerBox.classList.remove("ring-1", "ring-indigo-400/60");
      });
      composerBox.addEventListener("drop", async (e) => {
        e.preventDefault();
        composerBox.classList.remove("ring-1", "ring-indigo-400/60");
        const files = [...(e.dataTransfer?.files || [])].slice(0, 4);
        for (const file of files) {
          if (file.type?.startsWith("image/")) {
            const reader = new FileReader();
            reader.onload = () => {
              state.pastedImages.push({ name: file.name, dataUrl: reader.result });
              renderComposerAttachments();
            };
            reader.readAsDataURL(file);
          } else if (/\.(?:csv|tsv|log|json|txt|md)$/i.test(file.name)) {
            try {
              const rawText = await file.text();
              const res = await apiJson("/api/analyze-drop", {
                method: "POST",
                body: JSON.stringify({ name: file.name, content: rawText.slice(0, 8 * 1024 * 1024) })
              });
              state.droppedContexts.push({ name: file.name, kind: res.kind || "data", summary: res.summary });
              renderComposerAttachments();
              showToast(`Đã tổng hợp tệp ${file.name} sẵn sàng gửi Gemini.`, "success");
            } catch (err) {
              showToast(`Lỗi đọc tệp ${file.name}: ${err.message}`, "error");
            }
          } else {
            showToast(`Chưa hỗ trợ kéo thả định dạng: ${file.name}`, "warn");
          }
        }
      });
    }

    // Mode Popover
    $("modeTriggerBtn").addEventListener("click", (e) => {
      e.stopPropagation();
      togglePopover("modePopover");
    });

    // Antigravity Model Switcher Popover
    $("modelTriggerBtn").addEventListener("click", (e) => {
      e.stopPropagation();
      const willOpen = $("modelPopover").classList.contains("hidden");
      togglePopover("modelPopover");
      if (willOpen && state.extensionConnected && !state.modelsScanned && !state.modelsLoading) {
        state.modelsLoading = true;
        state.modelsError = "";
        renderModelPopover();
        sendWs({ type: "SCAN_MODELS" });
      } else {
        renderModelPopover();
        refreshIcons();
      }
    });
    $("btnRefreshModels").addEventListener("click", (e) => {
      e.stopPropagation();
      if (!state.extensionConnected) {
        showToast("Chưa kết nối Chrome Extension.", "error", 2200);
        return;
      }
      state.modelsLoading = true;
      state.modelsError = "";
      renderModelPopover();
      sendWs({ type: "SCAN_MODELS" });
    });
    $("modelListBody").addEventListener("click", (e) => {
      const row = e.target.closest(".ag-model-row[data-model-idx]");
      if (!row || row.disabled) return;
      const idx = Number(row.dataset.modelIdx);
      const list = getDisplayedModels();
      const model = list[idx];
      if (!model || model.locked) return;
      closeAllPopovers();
      if (!state.extensionConnected) {
        showToast("Chưa kết nối Chrome Extension (Gemini Web).", "error", 2200);
        return;
      }
      sendWs({
        type: "SELECT_MODEL",
        index: typeof model.index === "number" ? model.index : idx,
        modelName: model.name || "",
        subtitle: model.description || "",
        aliases: Array.isArray(model.aliases) ? model.aliases : [model.name, model.description].filter(Boolean),
        testId: model.testId || ""
      });
    });
    $("modelThinkingPills").addEventListener("click", (e) => {
      const pill = e.target.closest(".ag-thinking-pill[data-think]");
      if (!pill || pill.disabled) return;
      sendWs({ type: "SELECT_THINKING_LEVEL", level: pill.dataset.think });
    });
    document.querySelectorAll("#modePopover .ag-menu-option[data-mode]").forEach((opt) => {
      opt.addEventListener("click", () => {
        closeAllPopovers();
        if (opt.dataset.mode === "handoff") {
          state.handoffEnterMode = true;
          renderModeUi();
          showToast("Chế độ Handoff (.md): gõ Enter để Gemini lập HANDOFF.md.", "info");
          return;
        }
        state.handoffEnterMode = false;
        sendWs({ type: "SET_SETTINGS", mode: opt.dataset.mode });
        renderModeUi();
      });
    });
    state.handoffEnterMode = true;
    renderModeUi();

    // Rules toggle
    $("btnRulesToggle").addEventListener("click", () => {
      sendWs({ type: "SET_SETTINGS", includeRulesNext: !state.agent.includeRulesNext });
    });

    // Local Permissions Popover
    $("permTriggerBtn").addEventListener("click", (e) => {
      e.stopPropagation();
      togglePopover("permPopover");
    });
    document.querySelectorAll("#permPopover .ag-perm-option[data-perm]").forEach((opt) => {
      opt.addEventListener("click", () => {
        closeAllPopovers();
        sendWs({ type: "SET_SETTINGS", permissionMode: opt.dataset.perm });
      });
    });

    // Command Palette Modal
    $("commandPaletteModal").addEventListener("click", (e) => {
      if (e.target === $("commandPaletteModal")) closeCommandPalette();
    });
    $("cmdPaletteInput").addEventListener("input", (e) => renderCommandPalette(e.target.value));
    $("cmdPaletteInput").addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        closeCommandPalette();
      } else if (e.key === "ArrowDown" && state.cmdItems.length) {
        e.preventDefault();
        state.cmdIndex = (state.cmdIndex + 1) % state.cmdItems.length;
        highlightCmdIndex();
      } else if (e.key === "ArrowUp" && state.cmdItems.length) {
        e.preventDefault();
        state.cmdIndex = (state.cmdIndex - 1 + state.cmdItems.length) % state.cmdItems.length;
        highlightCmdIndex();
      } else if (e.key === "Enter" && state.cmdItems[state.cmdIndex]) {
        e.preventDefault();
        const item = state.cmdItems[state.cmdIndex];
        closeCommandPalette();
        item.run();
      }
    });

    // Settings Modal
    $("btnCloseSettings").addEventListener("click", () => $("settingsModal").classList.add("hidden"));
    $("settingsModal").addEventListener("click", (e) => {
      if (e.target === $("settingsModal")) $("settingsModal").classList.add("hidden");
    });
    document.querySelectorAll(".ag-modal-tab[data-stab]").forEach((btn) => {
      btn.addEventListener("click", () => switchSettingsTab(btn.dataset.stab));
    });
    $("setRoutingMode").addEventListener("change", (e) => {
      $("routingChatSelectors").classList.toggle("hidden", e.target.value !== "multi_chat");
    });
    $("btnSaveAgentSettings").addEventListener("click", () => {
      sendWs({
        type: "SET_SETTINGS",
        handoffThreshold: Number($("setHandoffThreshold").value) || 20,
        paceDelayMinMs: Number($("setPaceMin").value) || 2500,
        paceDelayMaxMs: Number($("setPaceMax").value) || 3500,
        subAgentRouting: {
          mode: $("setRoutingMode").value,
          chatIds: {
            coder: $("routeCoderChat").value,
            tester: $("routeTesterChat").value,
            fixer: $("routeFixerChat").value,
            perf: $("routePerfChat").value
          }
        }
      });
      showToast("Đã lưu cài đặt Agent & Pipeline.", "success");
    });
    $("btnRefreshTabs").addEventListener("click", () => sendWs({ type: "LIST_GEMINI_TABS" }));
    $("btnResetSelectors").addEventListener("click", () => {
      $("selectorsJsonInput").value = JSON.stringify(state.selectorDefaults, null, 2);
      sendWs({ type: "UPDATE_SELECTORS", selectors: {} });
    });
    $("btnSaveSelectors").addEventListener("click", () => {
      try {
        const parsed = JSON.parse($("selectorsJsonInput").value);
        sendWs({ type: "UPDATE_SELECTORS", selectors: parsed });
      } catch (err) {
        showToast(`JSON Selectors lỗi: ${err.message}`, "error");
      }
    });

    // Global Keyboard Shortcuts (Antigravity IDE Standard)
    window.addEventListener("keydown", (e) => {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && (e.key.toLowerCase() === "k" || e.key.toLowerCase() === "p")) {
        e.preventDefault();
        openCommandPalette();
        return;
      }
      if (mod && e.shiftKey && e.key.toLowerCase() === "f") {
        e.preventDefault();
        switchLeftRail("search");
        return;
      }
      if (mod && e.key.toLowerCase() === "s") {
        if (state.activeCenterView === "code" && state.activeTabPath) {
          e.preventDefault();
          saveActiveFile();
        }
        return;
      }
      if (e.altKey && e.key.toLowerCase() === "b") {
        e.preventDefault();
        toggleLeftSidebar();
        return;
      }
      if (e.altKey && e.key.toLowerCase() === "j") {
        e.preventDefault();
        toggleBottomDrawer();
        return;
      }
      if (e.altKey && e.key.toLowerCase() === "l") {
        e.preventDefault();
        toggleRightSidebar();
        return;
      }
      if (e.key === "Escape") {
        closeAllPopovers();
        closeCommandPalette();
        $("settingsModal")?.classList.add("hidden");
      }
    });
  }

  // =========================================================================
  // BOOTSTRAP
  // =========================================================================

  setupResizers();
  bindEvents();
  renderProblems();
  refreshIcons();
  connectWebSocket();
})();
