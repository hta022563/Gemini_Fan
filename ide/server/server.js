import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { WebSocketServer, WebSocket } from "ws";

import { CheckpointManager } from "./core/checkpoints.js";
import { inspectPngFile } from "./core/assetAuditor.js";
import { generateRepoMap } from "./core/repoMap.js";
import { assertNotProtectedEnv, normalizeRelPath, safePath, validateSyntax } from "./core/security.js";
import {
  BackgroundProcessManager,
  IGNORED_DIRS,
  ToolExecutor,
  cleanStreamPreview,
  readTextFileSafe
} from "./core/tools.js";
import { AgentOrchestrator, ProjectMemoryStore } from "./core/orchestrator.js";
import { HandoffCoordinator } from "./core/handoffCoordinator.js";
import { SessionStore } from "./core/sessionStore.js";
import { fetchUrlContext, summarizeDataFile } from "./core/contextExtractors.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, "public");

const UI_PORT = Number(process.env.UI_PORT) || 3000;
const EXT_PORT = Number(process.env.EXT_PORT || process.env.PORT) || 3456;
const APPROVAL_TIMEOUT_MS = 10 * 60 * 1000;
const MAX_HISTORY = 1000;
const MAX_LOGS = 500;

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8"
};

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
    'button[aria-label*="Gửi" i]'
  ],
  stopButton: [
    'button[aria-label*="Stop" i]',
    'button[aria-label*="Dừng" i]',
    "button.stop-button",
    ".stop-icon",
    'mat-icon[fonticon="stop"]'
  ],
  responseNodes: ["model-response", "message-content.model-response-text", "message-content"],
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

// ---------------------------------------------------------------------------
// Trạng thái hệ thống (có lưu lại workspace đã mở qua .ide-state.json)
// ---------------------------------------------------------------------------

const IDE_STATE_PATH = path.join(__dirname, ".ide-state.json");
const HAS_CLI_WORKSPACE = Boolean(process.argv[2]);

function loadIdeState() {
  try {
    if (!fs.existsSync(IDE_STATE_PATH)) return { workspaceDir: "", recentWorkspaces: [] };
    const parsed = JSON.parse(fs.readFileSync(IDE_STATE_PATH, "utf8"));
    return {
      workspaceDir: typeof parsed?.workspaceDir === "string" ? parsed.workspaceDir : "",
      recentWorkspaces: Array.isArray(parsed?.recentWorkspaces)
        ? parsed.recentWorkspaces.filter((p) => typeof p === "string" && p.trim())
        : []
    };
  } catch {
    return { workspaceDir: "", recentWorkspaces: [] };
  }
}

function saveIdeState(nextDir) {
  if (HAS_CLI_WORKSPACE) return; // Không ghi đè cấu hình người dùng khi chạy test-suite với argv[2]
  try {
    const prev = loadIdeState();
    const resolved = path.resolve(nextDir);
    const recent = [resolved, ...prev.recentWorkspaces.filter((p) => path.resolve(p) !== resolved)].slice(0, 8);
    fs.writeFileSync(
      IDE_STATE_PATH,
      JSON.stringify({ workspaceDir: resolved, recentWorkspaces: recent, updatedAt: Date.now() }, null, 2),
      "utf8"
    );
  } catch {
    // Bỏ qua nếu không ghi được.
  }
}

function resolveInitialWorkspace() {
  if (HAS_CLI_WORKSPACE) return path.resolve(process.argv[2]);
  if (process.env.WORKSPACE_DIR && process.env.WORKSPACE_DIR.trim()) {
    try {
      const fromEnv = path.resolve(process.env.WORKSPACE_DIR.trim());
      if (fs.existsSync(fromEnv) && fs.statSync(fromEnv).isDirectory()) return fromEnv;
    } catch {
      // ignore
    }
  }
  const saved = loadIdeState();
  if (saved.workspaceDir) {
    try {
      const resolved = path.resolve(saved.workspaceDir);
      if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
        return resolved;
      }
    } catch {
      // Fallback sang gemini_fan.json hoặc thư mục mặc định.
    }
  }
  try {
    const fanCfgPath = path.resolve(__dirname, "..", "..", "gemini_fan.json");
    if (fs.existsSync(fanCfgPath)) {
      const fanCfg = JSON.parse(fs.readFileSync(fanCfgPath, "utf8"));
      const firstWs = Array.isArray(fanCfg?.workspaces) ? fanCfg.workspaces[0] : "";
      if (typeof firstWs === "string" && firstWs.trim()) {
        const resolved = path.resolve(firstWs.trim());
        if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) return resolved;
      }
    }
  } catch {
    // ignore
  }
  return path.join(__dirname, "workspace");
}

let workspaceDir = resolveInitialWorkspace();
fs.mkdirSync(workspaceDir, { recursive: true });

let extSocket = null;
const uiClients = new Set();

let idCounter = 0;
let currentStream = "";
let streamCleanedLast = "";
let currentThoughts = "";
let thoughtsStreamLast = "";
let currentThoughtDurationMs = 0;

let cachedChats = [];
let activeChatId = null;
let activeChatTitle = "";
let cachedModels = [];
let modelsScanned = false;
let currentModel = "";
let thinkingLevelState = { available: false, current: "", locked: false };
let geminiTabs = [];
let primaryTabId = null;
let roleTabMap = { coder: null, tester: null, fixer: null, perf: null };
let selectorOverrides = {};

const history = [];
const logs = [];
const pendingDiffs = new Map();
const pendingCommands = new Map();
const pendingQuestions = new Map();
const pendingInspections = new Map();

const sessionStore = new SessionStore(() => workspaceDir);
if (!HAS_CLI_WORKSPACE) {
  history.push(...sessionStore.loadInitialHistory());
}

const nextId = (prefix) => `${prefix}-${++idCounter}-${Date.now().toString(36)}`;

function sendWsJson(ws, payload) {
  if (!ws || ws.readyState !== WebSocket.OPEN) return false;
  try {
    ws.send(JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

function broadcastUi(event, { store = false } = {}) {
  if (store) {
    history.push(event);
    if (history.length > MAX_HISTORY) history.splice(0, history.length - MAX_HISTORY);
    if (!HAS_CLI_WORKSPACE) sessionStore.scheduleSave(history);
  }
  for (const client of uiClients) sendWsJson(client, event);
}

function emitLog(channel, level, text, extra = {}) {
  const entry = {
    id: nextId("log"),
    channel,
    level,
    text: String(text ?? ""),
    ts: Date.now(),
    ...extra
  };
  logs.push(entry);
  if (logs.length > MAX_LOGS) logs.splice(0, logs.length - MAX_LOGS);
  broadcastUi({ type: "LOG", entry });
  return entry;
}

const checkpoints = new CheckpointManager(() => workspaceDir);
const memoryStore = new ProjectMemoryStore(() => workspaceDir);
memoryStore.ensureInitialized();

const bgProcesses = new BackgroundProcessManager(emitLog, () => {
  broadcastUi({ type: "BG_PROCESSES", processes: bgProcesses.list() });
});

function rejectAllPending(reason = "stopped") {
  for (const [id, p] of [...pendingDiffs]) {
    pendingDiffs.delete(id);
    clearTimeout(p.timer);
    broadcastUi({ type: "DIFF_RESOLVED", id, toolId: p.toolId, path: p.path, approved: false, reason });
    p.resolve(false);
  }
  for (const [id, p] of [...pendingCommands]) {
    pendingCommands.delete(id);
    clearTimeout(p.timer);
    broadcastUi({ type: "COMMAND_RESOLVED", id, toolId: p.toolId, approved: false, reason });
    p.resolve(false);
  }
  for (const [id, p] of [...pendingQuestions]) {
    pendingQuestions.delete(id);
    clearTimeout(p.timer);
    broadcastUi({ type: "QUESTION_RESOLVED", id, answer: null, reason }, { store: true });
    p.resolve(null);
  }
  for (const [id, p] of [...pendingInspections]) {
    pendingInspections.delete(id);
    clearTimeout(p.timer);
    p.resolve({ available: false, url: p.url, note: `Inspection bị hủy (${reason}).` });
  }
}

function waitForDiffDecision(diffPayload) {
  orchestrator.setState("approval");
  emitLog("bridge", "warn", `Chờ duyệt Diff: ${diffPayload.path}`);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (!pendingDiffs.has(diffPayload.id)) return;
      pendingDiffs.delete(diffPayload.id);
      broadcastUi({
        type: "DIFF_RESOLVED",
        id: diffPayload.id,
        toolId: diffPayload.toolId,
        path: diffPayload.path,
        approved: false,
        reason: "timeout"
      });
      resolve(false);
    }, APPROVAL_TIMEOUT_MS);

    pendingDiffs.set(diffPayload.id, { ...diffPayload, resolve, timer });
    broadcastUi({ type: "TOOL_UPDATE", id: diffPayload.toolId, status: "pending", diff: diffPayload }, { store: true });
    broadcastUi({ type: "PENDING_DIFF", diff: diffPayload, ts: Date.now() });
  }).then((res) => {
    if (orchestrator.state === "approval") orchestrator.setState("tools");
    return res;
  });
}

function waitForCommandDecision(command, toolId) {
  orchestrator.setState("approval");
  const id = nextId("cmd");
  emitLog("bridge", "warn", `Chờ duyệt lệnh terminal: ${command}`);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (!pendingCommands.has(id)) return;
      pendingCommands.delete(id);
      broadcastUi({ type: "COMMAND_RESOLVED", id, toolId, approved: false, reason: "timeout" });
      resolve(false);
    }, APPROVAL_TIMEOUT_MS);

    pendingCommands.set(id, { id, toolId, command, resolve, timer });
    broadcastUi({ type: "TOOL_UPDATE", id: toolId, status: "pending", approvalId: id }, { store: true });
    broadcastUi({ type: "PENDING_COMMAND", id, toolId, command, ts: Date.now() });
  }).then((res) => {
    if (orchestrator.state === "approval") orchestrator.setState("tools");
    return res;
  });
}

function waitForQuestionAnswer({ question, options = [] }) {
  if (uiClients.size === 0) return Promise.resolve(null);
  orchestrator.setState("approval");
  const id = nextId("q");
  emitLog("bridge", "info", `Agent hỏi người dùng: ${question}`);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (!pendingQuestions.has(id)) return;
      pendingQuestions.delete(id);
      broadcastUi({ type: "QUESTION_RESOLVED", id, answer: null, reason: "timeout" }, { store: true });
      resolve(null);
    }, APPROVAL_TIMEOUT_MS);

    pendingQuestions.set(id, { id, question, options, resolve, timer });
    broadcastUi(
      { type: "AGENT_QUESTION", id, question, options, status: "pending", ts: Date.now() },
      { store: true }
    );
  }).then((ans) => {
    if (orchestrator.state === "approval") orchestrator.setState("tools");
    return ans;
  });
}

function requestRuntimeInspect({ entry, url, durationMs, toolId }) {
  if (uiClients.size === 0) {
    return Promise.resolve({ available: false, url, note: "Chưa có cửa sổ Local IDE mở Live Preview." });
  }
  const inspectId = nextId("insp");
  emitLog("bridge", "info", `Inspect Runtime (${url}) trong ${durationMs}ms...`);

  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (!pendingInspections.has(inspectId)) return;
      pendingInspections.delete(inspectId);
      resolve({ available: false, url, note: "Timeout chờ Telemetry từ Live Preview." });
    }, Math.max(durationMs + 4500, 7000));

    pendingInspections.set(inspectId, { id: inspectId, url, toolId, resolve, timer });
    broadcastUi({
      type: "INSPECT_RUNTIME_REQUEST",
      id: inspectId,
      toolId,
      entry,
      url,
      durationMs,
      ts: Date.now()
    });
  });
}

let fileTreeBroadcastTimer = null;
function scheduleFileTreeBroadcast() {
  if (fileTreeBroadcastTimer) clearTimeout(fileTreeBroadcastTimer);
  fileTreeBroadcastTimer = setTimeout(() => {
    fileTreeBroadcastTimer = null;
    broadcastUi({
      type: "FILE_TREE",
      tree: tools.buildTreeObject(),
      workspace: workspaceDir,
      repoMap: generateRepoMap(workspaceDir).text
    });
  }, 250);
}

const tools = new ToolExecutor({
  getWorkspaceDir: () => workspaceDir,
  checkpoints,
  bgProcesses,
  getPermissionMode: () => orchestrator.permissionMode,
  isAutopilot: () => orchestrator.permissionMode === "turbo",
  hasUiClients: () => uiClients.size > 0,
  waitForDiffDecision,
  waitForCommandDecision,
  requestRuntimeInspect,
  onFileMutated: (absFile) => {
    if (absFile) {
      const rel = path.relative(workspaceDir, absFile).split(path.sep).join("/");
      broadcastUi({ type: "FILE_CHANGED", path: rel, ts: Date.now() });
    }
    scheduleFileTreeBroadcast();
  },
  onArtifactUpdated: (artifact) => {
    broadcastUi({ type: "ARTIFACT_UPDATED", artifact, artifacts: tools.listArtifacts() });
  },
  emitToolUpdate: (toolId, patch) => {
    broadcastUi({ type: "TOOL_UPDATE", id: toolId, ts: Date.now(), ...patch }, { store: true });
  },
  emitToolResult: (toolId, name, status, summary, output, extra = {}) => {
    broadcastUi(
      { type: "TOOL_RESULT", id: toolId, name, status, summary, output, ts: Date.now(), ...extra },
      { store: true }
    );
  },
  emitLog,
  nextId
});

const pendingChildTabs = new Map();     // workerId -> { resolve, timer }
const pendingChildRequests = new Map(); // requestId -> { workerId, tabId, resolve, timer }

function spawnChildTab(workerId) {
  if (!extSocket || extSocket.readyState !== WebSocket.OPEN) {
    return Promise.resolve({ ok: false, error: "Extension chưa kết nối." });
  }
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pendingChildTabs.delete(workerId);
      resolve({ ok: false, error: `Timeout mở khung chat con (${workerId}).` });
    }, 22_000);
    pendingChildTabs.set(workerId, { resolve, timer });
    sendWsJson(extSocket, { type: "SPAWN_CHILD_TAB", workerId, reuse: true });
  });
}

function dispatchChildPrompt({ workerId, tabId, prompt }) {
  if (!extSocket || extSocket.readyState !== WebSocket.OPEN) {
    return Promise.resolve({ ok: false, error: "Extension chưa kết nối." });
  }
  const requestId = nextId(`child_${workerId}`);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pendingChildRequests.delete(requestId);
      resolve({ ok: false, error: `Timeout chờ phản hồi từ khung chat con (${workerId}).` });
    }, 10 * 60_000);
    pendingChildRequests.set(requestId, { workerId, tabId, resolve, timer });
    sendWsJson(extSocket, {
      type: "SEND_PROMPT",
      requestId,
      workerId,
      tabId,
      prompt
    });
  });
}

const orchestrator = new AgentOrchestrator({
  getWorkspaceDir: () => workspaceDir,
  tools,
  checkpoints,
  memory: memoryStore,
  sendToExtension: (payload) => sendWsJson(extSocket, payload),
  isExtensionConnected: () => Boolean(extSocket && extSocket.readyState === WebSocket.OPEN),
  broadcastUi,
  emitLog,
  nextId,
  waitForQuestionAnswer,
  spawnChildTab,
  dispatchChildPrompt,
  getCurrentModelName: () => currentModel || "Gemini"
});

const handoffCoordinator = new HandoffCoordinator({
  getWorkspaceDir: () => workspaceDir,
  broadcastUi,
  addLog: (level, text) => emitLog("handoff", level, text),
  startGeminiTask: async ({ displayText, promptText, mode, rawPrompt = false }) => {
    orchestrator.setSettings({ mode: mode || "plan" });
    await orchestrator.startUserPrompt({
      text: promptText,
      displayText,
      forceWorkflow: mode || "plan",
      rawPrompt
    });
  }
});

function emergencyStopAll(reason) {
  handoffCoordinator.stopAntigravity();
  rejectAllPending("stopped");
  orchestrator.stop({ notify: true, reason });
}

// ---------------------------------------------------------------------------
// Extension Bridge WebSocket (Port 3456)
// ---------------------------------------------------------------------------

let extDisconnectGraceTimer = null;
const EXT_DISCONNECT_GRACE_MS = 12_000;

function setupExtensionWs(ws) {
  if (extDisconnectGraceTimer) {
    clearTimeout(extDisconnectGraceTimer);
    extDisconnectGraceTimer = null;
    emitLog("bridge", "success", "🔄 Chrome Extension đã tự kết nối lại trong thời gian chờ — giữ nguyên phiên đang chạy!");
  }
  if (extSocket && extSocket !== ws) {
    try {
      extSocket.close(4000, "Replaced by newer extension connection");
    } catch {
      // Bỏ qua.
    }
  }
  extSocket = ws;
  broadcastUi({ type: "EXTENSION_STATUS", connected: true });
  emitLog("bridge", "success", "Chrome Extension đã kết nối (Gemini Web Online).");

  if (orchestrator.state === "paused" && orchestrator.pausedState?.autoResumeOnReconnect) {
    emitLog("bridge", "info", "▶ Extension vừa kết nối lại — tự động chạy tiếp phiên bị gián đoạn sau 1.5 giây...");
    setTimeout(() => {
      if (
        extSocket &&
        extSocket.readyState === WebSocket.OPEN &&
        orchestrator.state === "paused" &&
        orchestrator.pausedState?.autoResumeOnReconnect
      ) {
        orchestrator.resume().catch(() => {});
      }
    }, 1500);
  }

  if (Object.keys(selectorOverrides).length > 0) {
    sendWsJson(ws, { type: "UPDATE_SELECTORS", selectors: selectorOverrides });
  }

  ws.on("message", (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }
    if (!msg || typeof msg !== "object") return;

    if (msg.type === "PING" || msg.type === "ping") {
      sendWsJson(ws, { type: "PONG", ts: Date.now() });
      return;
    }

    if (msg.type === "EXTENSION_HELLO") {
      emitLog("bridge", "info", `Extension Bridge v${msg.version || "4.0"} đã sẵn sàng.`);
      return;
    }

    if (msg.type === "GEMINI_TABS") {
      geminiTabs = Array.isArray(msg.tabs) ? msg.tabs : [];
      primaryTabId = msg.primaryTabId ?? null;
      if (msg.roleTabMap) roleTabMap = { ...roleTabMap, ...msg.roleTabMap };
      broadcastUi({ type: "GEMINI_TABS", tabs: geminiTabs, primaryTabId, roleTabMap });
      return;
    }

    if (msg.type === "GEMINI_STATUS") {
      if (ws !== extSocket) return;
      orchestrator.touchActivity();
      if (msg.status === "generating" && orchestrator.awaitingGemini) {
        orchestrator.setState("generating", { detail: msg.detail || "" });
      }
      return;
    }

    if (msg.type === "CHILD_TAB_READY") {
      const entry = pendingChildTabs.get(msg.workerId);
      if (entry) {
        clearTimeout(entry.timer);
        pendingChildTabs.delete(msg.workerId);
        entry.resolve({
          ok: Boolean(msg.ok),
          tabId: msg.tabId || null,
          reused: Boolean(msg.reused),
          error: msg.error || ""
        });
      }
      return;
    }

    if (msg.type === "GEMINI_STREAM") {
      if (ws !== extSocket) return;
      if (msg.requestId && pendingChildRequests.has(msg.requestId)) {
        const child = pendingChildRequests.get(msg.requestId);
        broadcastUi({
          type: "CHILD_WORKER_STREAM",
          workerId: child.workerId,
          preview: cleanStreamPreview(String(msg.text ?? "")).slice(-140),
          ts: Date.now()
        });
        return;
      }
      if (!orchestrator.awaitingGemini) return;
      orchestrator.touchActivity();
      currentStream = String(msg.text ?? "");
      currentThoughts = String(msg.thoughts ?? "");
      currentThoughtDurationMs = Number(msg.thoughtDurationMs || 0);
      const cleaned = cleanStreamPreview(currentStream);
      if (orchestrator.state === "waiting") orchestrator.setState("generating");
      if (cleaned !== streamCleanedLast || currentThoughts !== thoughtsStreamLast) {
        streamCleanedLast = cleaned;
        thoughtsStreamLast = currentThoughts;
        broadcastUi({
          type: "AGENT_STREAM",
          text: cleaned,
          thoughts: currentThoughts,
          thoughtDurationMs: currentThoughtDurationMs,
          stage: orchestrator.activeStage,
          ts: Date.now()
        });
      }
      return;
    }

    if (msg.type === "WEB_ERROR") {
      if (ws !== extSocket) return;
      const errMsg = String(msg.message || "Watchdog phát hiện sự cố trên Gemini Web.");
      if (msg.requestId && pendingChildRequests.has(msg.requestId)) {
        const child = pendingChildRequests.get(msg.requestId);
        clearTimeout(child.timer);
        pendingChildRequests.delete(msg.requestId);
        emitLog("bridge", "warn", `[Child ${child.workerId} WEB_ERROR] ${errMsg}`);
        child.resolve({ ok: false, error: errMsg });
        return;
      }
      emitLog("bridge", "error", `[Watchdog WEB_ERROR] ${errMsg}`);
      handoffCoordinator.onGeminiError(errMsg);
      orchestrator.handleWebError(errMsg, { retryable: Boolean(msg.retryable) });
      return;
    }

    if (msg.type === "GEMINI_RESPONSE") {
      if (ws !== extSocket) return;
      if (msg.requestId && pendingChildRequests.has(msg.requestId)) {
        const child = pendingChildRequests.get(msg.requestId);
        clearTimeout(child.timer);
        pendingChildRequests.delete(msg.requestId);
        child.resolve({ ok: true, text: String(msg.text ?? ""), thoughts: String(msg.thoughts ?? "") });
        return;
      }
      currentStream = "";
      streamCleanedLast = "";
      const fallbackThoughts = currentThoughts;
      const fallbackThoughtMs = currentThoughtDurationMs;
      currentThoughts = "";
      thoughtsStreamLast = "";
      currentThoughtDurationMs = 0;
      const thoughts = String(msg.thoughts || fallbackThoughts || "").trim();
      const thoughtDurationMs = Number(msg.thoughtDurationMs || fallbackThoughtMs || 0);
      orchestrator.handleGeminiResponse(msg.text, msg.requestId || null, { thoughts, thoughtDurationMs }).then(() => {
        if (!orchestrator.awaitingGemini && orchestrator.state === "idle") {
          handoffCoordinator.onGeminiComplete();
        }
      }).catch((err) => {
        console.error("[Server] Lỗi xử lý phản hồi:", err);
        orchestrator.pause(`Lỗi server: ${err?.message || err}`);
      });
      return;
    }

    if (msg.type === "CHATS_LIST") {
      cachedChats = Array.isArray(msg.chats) ? msg.chats.slice(0, 10) : [];
      activeChatId = msg.activeChatId || null;
      activeChatTitle = msg.activeTitle || "";
      broadcastUi({ type: "CHATS_LIST", chats: cachedChats, activeChatId, activeTitle: activeChatTitle });
      emitLog("bridge", "info", `Đã đồng bộ Top ${cachedChats.length} đoạn chat từ Gemini Web.`);
      return;
    }

    if (msg.type === "CHAT_SELECTED") {
      if (msg.ok) {
        activeChatId = msg.chatId || null;
        activeChatTitle = msg.title || "";
        orchestrator.onChatSwitched({ isNew: Boolean(msg.isNew) });
        emitLog("bridge", "success", `Đã chuyển chat: "${activeChatTitle}".`);
      } else if (msg.error) {
        emitLog("bridge", "error", msg.error);
      }
      broadcastUi(msg);
      return;
    }

    if (msg.type === "CURRENT_MODEL") {
      if (msg.currentModel) {
        currentModel = msg.currentModel;
        broadcastUi({
          type: "CURRENT_MODEL",
          currentModel
        });
      }
      return;
    }

    if (msg.type === "MODELS_LIST") {
      const badModelRe = /\b(upload\s*files?|add\s*from\s*drive|import\s*code|google\s*drive|photos|camera|record|microphone|tải\s*tệp|thêm\s*từ\s*drive|nhập\s*mã)\b/i;
      const isValidModel = (m) => m && !badModelRe.test(`${m.name || ""} ${m.description || ""}`);
      if (Array.isArray(msg.models)) {
        const cleanModels = msg.models.filter(isValidModel);
        if (cleanModels.length > 0) cachedModels = cleanModels;
        else cachedModels = cachedModels.filter(isValidModel);
      } else {
        cachedModels = cachedModels.filter(isValidModel);
      }
      if (typeof msg.scanned === "boolean") modelsScanned = msg.scanned;
      if (msg.currentModel) currentModel = msg.currentModel;
      if (msg.thinkingLevel && typeof msg.thinkingLevel === "object") {
        thinkingLevelState = { ...thinkingLevelState, ...msg.thinkingLevel };
      }
      broadcastUi({
        type: "MODELS_LIST",
        models: cachedModels,
        scanned: modelsScanned,
        currentModel,
        thinkingLevel: thinkingLevelState,
        error: msg.error || null
      });
      return;
    }

    if (msg.type === "MODEL_SELECTED") {
      if (msg.ok && msg.currentModel) {
        currentModel = msg.currentModel;
        cachedModels = cachedModels.map((m) => ({
          ...m,
          selected:
            m.name.toLowerCase() === String(msg.modelName || currentModel).toLowerCase() ||
            (m.description && currentModel.toLowerCase().includes(m.description.toLowerCase()))
        }));
      }
      if (msg.thinkingLevel) {
        thinkingLevelState = { ...thinkingLevelState, current: msg.thinkingLevel };
      }
      broadcastUi({
        ...msg,
        models: cachedModels,
        scanned: modelsScanned,
        currentModel,
        thinkingLevel: thinkingLevelState
      });
      return;
    }

    if (msg.type === "SELECTORS_DATA") {
      if (msg.overrides && typeof msg.overrides === "object") selectorOverrides = msg.overrides;
      broadcastUi({
        type: "SELECTORS_DATA",
        selectors: msg.selectors || DEFAULT_SELECTORS,
        overrides: selectorOverrides,
        defaults: msg.defaults || DEFAULT_SELECTORS
      });
      return;
    }

    if (msg.type === "SELECTORS_SAVED") {
      broadcastUi(msg);
      return;
    }

    if (msg.type === "BRIDGE_LOG") {
      emitLog("bridge", msg.level || "info", String(msg.message || ""));
      return;
    }

    if (msg.type === "BRIDGE_ERROR") {
      const errText = String(msg.message || "Lỗi cầu nối Extension.");
      const ctx = String(msg.context || "");
      const isPassiveScan =
        ctx === "SCAN_CHATS" ||
        ctx === "SCAN_MODELS" ||
        ctx === "GET_CURRENT_MODEL" ||
        ctx === "GET_ACTIVE_MODEL" ||
        ctx === "GET_SELECTORS" ||
        ctx === "SYNC_INITIAL_STATE";
      emitLog("bridge", isPassiveScan ? "warn" : "error", errText);
      if (!isPassiveScan) {
        broadcastUi({ type: "ERROR", ephemeral: true, message: errText, ts: Date.now() });
      }
    }
  });

  ws.on("close", () => {
    if (extSocket !== ws) return;
    extSocket = null;
    broadcastUi({ type: "EXTENSION_STATUS", connected: false });
    emitLog("bridge", "warn", "Chrome Extension vừa ngắt kết nối (chờ tự kết nối lại 12 giây trước khi tạm dừng)...");
    if (orchestrator.state !== "idle" && orchestrator.state !== "paused") {
      if (extDisconnectGraceTimer) clearTimeout(extDisconnectGraceTimer);
      extDisconnectGraceTimer = setTimeout(() => {
        extDisconnectGraceTimer = null;
        if (!extSocket && orchestrator.state !== "idle" && orchestrator.state !== "paused") {
          orchestrator.pause(
            "Chrome Extension mất kết nối quá 12 giây — sẽ tự động chạy tiếp ngay khi kết nối lại.",
            { autoResumeOnReconnect: true }
          );
        }
      }, EXT_DISCONNECT_GRACE_MS);
    }
  });
  ws.on("error", () => {});
}

// ---------------------------------------------------------------------------
// Local IDE Web UI WebSocket (Port 3000)
// ---------------------------------------------------------------------------

function handleUiMessage(ws, msg) {
  switch (msg.type) {
    case "SEND_PROMPT":
      orchestrator
        .startUserPrompt({
          text: msg.text,
          attachments: msg.attachments || [],
          images: msg.images || [],
          extraContexts: Array.isArray(msg.extraContexts) ? msg.extraContexts.slice(0, 5) : [],
          forceWorkflow: msg.forceWorkflow || null,
          activeFile: msg.activeFile || null,
          activeProblems: Array.isArray(msg.activeProblems) ? msg.activeProblems.slice(0, 8) : []
        })
        .catch((err) => broadcastUi({ type: "ERROR", ephemeral: true, message: err?.message || String(err) }));
      break;

    case "APPROVE_PLAN":
      orchestrator.setSettings({ mode: "pipeline" });
      orchestrator
        .startUserPrompt({
          text: "Kế hoạch trong implementation_plan.md đã được duyệt. Hãy triển khai mã nguồn đầy đủ, kiểm thử và tối ưu hiệu năng.",
          forceWorkflow: "pipeline"
        })
        .catch(() => {});
      break;

    case "SEND_PREVIEW_TO_TESTER": {
      const telemetryText = JSON.stringify(msg.telemetry || {}, null, 2);
      const images = msg.screenshotDataUrl
        ? [{ name: "canvas-snapshot.png", dataUrl: msg.screenshotDataUrl }]
        : [];
      orchestrator
        .startUserPrompt({
          text: `Kiểm tra lỗi và hiệu năng từ Live Preview.\nTelemetry:\n\`\`\`json\n${telemetryText}\n\`\`\`\nHãy phân tích lỗi Console/404/FPS và xuất bug_report.md.`,
          images,
          forceWorkflow: "test"
        })
        .catch(() => {});
      break;
    }

    case "PAUSE_AGENT":
      orchestrator.pause("Người dùng bấm Tạm dừng (Pause).");
      break;

    case "RESUME_AGENT":
      orchestrator.resume().catch(() => {});
      break;

    case "TRIGGER_HANDOFF":
      orchestrator.performContextHandoff("Người dùng kích hoạt Handoff thủ công").catch(() => {});
      break;

    case "CLOSE_ALL_CHILD_TABS":
      sendWsJson(extSocket, { type: "CLOSE_ALL_CHILD_TABS" });
      orchestrator.activeWorkers = [];
      broadcastUi({ type: "CHILD_WORKERS_STATE", workers: [], tokenStats: { ...orchestrator.tokenStats } });
      emitLog("bridge", "info", "Đã đóng toàn bộ khung chat con Gemini Web.");
      break;

    case "STOP_AGENT":
      emergencyStopAll("Đã dừng hẳn Agent theo yêu cầu người dùng.");
      break;

    case "SET_SETTINGS":
      orchestrator.setSettings(msg);
      break;

    case "DIFF_DECISION": {
      const p = pendingDiffs.get(msg.id);
      if (p) {
        pendingDiffs.delete(msg.id);
        clearTimeout(p.timer);
        broadcastUi({ type: "DIFF_RESOLVED", id: msg.id, toolId: p.toolId, path: p.path, approved: Boolean(msg.approved) });
        p.resolve(Boolean(msg.approved));
      }
      break;
    }

    case "COMMAND_DECISION": {
      const p = pendingCommands.get(msg.id);
      if (p) {
        pendingCommands.delete(msg.id);
        clearTimeout(p.timer);
        broadcastUi({ type: "COMMAND_RESOLVED", id: msg.id, toolId: p.toolId, approved: Boolean(msg.approved) });
        p.resolve(Boolean(msg.approved));
      }
      break;
    }

    case "QUESTION_ANSWER": {
      const p = pendingQuestions.get(msg.id);
      if (p) {
        pendingQuestions.delete(msg.id);
        clearTimeout(p.timer);
        const answer = String(msg.answer || "").trim() || null;
        broadcastUi({ type: "QUESTION_RESOLVED", id: msg.id, answer }, { store: true });
        p.resolve(answer);
      }
      break;
    }

    case "INSPECT_RUNTIME_RESULT": {
      const p = pendingInspections.get(msg.id);
      if (p) {
        pendingInspections.delete(msg.id);
        clearTimeout(p.timer);
        p.resolve({ available: true, ...(msg.report || {}) });
      }
      break;
    }

    case "CLEAR_CHAT_LOCAL":
      emergencyStopAll("Đã xóa luồng chat cục bộ.");
      history.length = 0;
      orchestrator.setSettings({ includeRulesNext: true });
      broadcastUi({ type: "CHAT_CLEARED", ts: Date.now() });
      break;

    case "CLEAR_LOGS":
      logs.length = 0;
      broadcastUi({ type: "LOGS_CLEARED", ts: Date.now() });
      break;

    case "REFRESH_TREE":
      sendWsJson(ws, {
        type: "FILE_TREE",
        tree: tools.buildTreeObject(),
        workspace: workspaceDir,
        repoMap: generateRepoMap(workspaceDir).text
      });
      break;

    case "SCAN_CHATS":
    case "SELECT_CHAT":
    case "NEW_CHAT":
    case "GET_CURRENT_MODEL":
    case "SCAN_MODELS":
    case "SELECT_MODEL":
    case "SELECT_THINKING_LEVEL":
    case "LIST_GEMINI_TABS":
    case "PIN_TAB":
    case "GET_SELECTORS": {
      if (!extSocket || extSocket.readyState !== WebSocket.OPEN) {
        if (msg.type === "GET_SELECTORS") {
          sendWsJson(ws, {
            type: "SELECTORS_DATA",
            selectors: { ...DEFAULT_SELECTORS, ...selectorOverrides },
            overrides: selectorOverrides,
            defaults: DEFAULT_SELECTORS
          });
          return;
        }
        sendWsJson(ws, {
          type: "ERROR",
          ephemeral: true,
          message: "Chưa kết nối Chrome Extension trên tab gemini.google.com."
        });
        return;
      }
      if (msg.type === "NEW_CHAT") {
        rejectAllPending("new-chat");
        orchestrator.stop({ notify: false });
        history.length = 0;
        orchestrator.turnCount = 0;
        orchestrator.setSettings({ includeRulesNext: true });
        broadcastUi({ type: "CHAT_CLEARED", ts: Date.now() });
      }
      sendWsJson(extSocket, msg);
      break;
    }

    case "UPDATE_SELECTORS":
      selectorOverrides = msg.selectors && typeof msg.selectors === "object" ? msg.selectors : {};
      if (extSocket && extSocket.readyState === WebSocket.OPEN) {
        sendWsJson(extSocket, { type: "UPDATE_SELECTORS", selectors: selectorOverrides });
      } else {
        sendWsJson(ws, {
          type: "SELECTORS_SAVED",
          ok: true,
          selectors: selectorOverrides,
          note: "Đã lưu tạm, sẽ đồng bộ khi Extension kết nối."
        });
      }
      break;

    default:
      break;
  }
}

function setupUiWs(ws) {
  uiClients.add(ws);
  const initialRepoMapText = generateRepoMap(workspaceDir).text;

  sendWsJson(ws, {
    type: "HELLO",
    workspace: workspaceDir,
    workspaceName: path.basename(workspaceDir) || workspaceDir,
    uiPort: UI_PORT,
    extPort: EXT_PORT,
    extensionConnected: Boolean(extSocket && extSocket.readyState === WebSocket.OPEN),
    agent: orchestrator.getStatusSnapshot(),
    chats: cachedChats,
    activeChatId,
    activeChatTitle,
    models: cachedModels,
    modelsScanned,
    currentModel,
    thinkingLevel: thinkingLevelState,
    geminiTabs,
    primaryTabId,
    roleTabMap,
    defaults: DEFAULT_SELECTORS,
    selectorOverrides,
    rules: memoryStore.getRules(),
    memory: memoryStore.getMemory(),
    repoMap: initialRepoMapText,
    checkpoints: checkpoints.listCheckpoints(),
    artifacts: tools.listArtifacts(),
    bgProcesses: bgProcesses.list(),
    history,
    sessions: HAS_CLI_WORKSPACE ? [] : sessionStore.listSessions().sessions,
    activeSessionId: HAS_CLI_WORKSPACE ? null : sessionStore.listSessions().activeSessionId,
    logs,
    pendingDiffs: [...pendingDiffs.values()].map((d) => ({
      id: d.id,
      toolId: d.toolId,
      toolName: d.toolName,
      path: d.path,
      oldContent: d.oldContent,
      newContent: d.newContent,
      isNewFile: d.isNewFile,
      status: "pending"
    })),
    pendingCommands: [...pendingCommands.values()].map((c) => ({
      id: c.id,
      toolId: c.toolId,
      command: c.command
    })),
    activeStream: orchestrator.awaitingGemini ? cleanStreamPreview(currentStream) : "",
    activeThoughts: orchestrator.awaitingGemini ? currentThoughts : "",
    activeThoughtMs: orchestrator.awaitingGemini ? currentThoughtDurationMs : 0
  });

  sendWsJson(ws, {
    type: "FILE_TREE",
    tree: tools.buildTreeObject(),
    workspace: workspaceDir,
    repoMap: initialRepoMapText
  });

  ws.on("message", (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }
    if (msg && typeof msg === "object") handleUiMessage(ws, msg);
  });
  ws.on("close", () => uiClients.delete(ws));
  ws.on("error", () => {});
}

// ---------------------------------------------------------------------------
// HTTP Server: REST API + Live Preview (/preview/*) + Raw Assets + Static UI
// ---------------------------------------------------------------------------

function sendJsonHttp(res, status, payload) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  });
  res.end(JSON.stringify(payload));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > 15 * 1024 * 1024) {
        reject(new Error("Payload vượt quá 15MB."));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        const text = Buffer.concat(chunks).toString("utf8").trim();
        resolve(text ? JSON.parse(text) : {});
      } catch {
        reject(new Error("JSON body không hợp lệ."));
      }
    });
    req.on("error", reject);
  });
}

function serveWorkspaceFile(req, res, subPath, { injectTelemetry = false } = {}) {
  let rel = normalizeRelPath(subPath);
  if (!rel) rel = "index.html";

  let absTarget;
  try {
    absTarget = safePath(workspaceDir, rel);
  } catch (err) {
    res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
    res.end(err.message);
    return;
  }

  if (fs.existsSync(absTarget) && fs.statSync(absTarget).isDirectory()) {
    absTarget = path.join(absTarget, "index.html");
  }
  if (!fs.existsSync(absTarget) || !fs.statSync(absTarget).isFile()) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end(`404: Không tìm thấy ${rel}`);
    return;
  }

  const ext = path.extname(absTarget).toLowerCase();
  const mime = MIME_TYPES[ext] || "application/octet-stream";

  if (injectTelemetry && (ext === ".html" || ext === ".htm")) {
    let html = fs.readFileSync(absTarget, "utf8");
    const tag = '<script src="/telemetry.js"></script>';
    if (!html.includes("/telemetry.js")) {
      if (/<head[^>]*>/i.test(html)) html = html.replace(/<head([^>]*)>/i, `<head$1>\n  ${tag}`);
      else if (/<\/body>/i.test(html)) html = html.replace(/<\/body>/i, `  ${tag}\n</body>`);
      else html = `${tag}\n${html}`;
    }
    res.writeHead(200, { "Content-Type": mime, "Cache-Control": "no-store" });
    res.end(html);
    return;
  }

  res.writeHead(200, { "Content-Type": mime, "Cache-Control": "no-store" });
  fs.createReadStream(absTarget).pipe(res);
}

function serveStaticPublic(req, res, pathname) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Method Not Allowed");
    return;
  }
  const rel = pathname === "/" ? "/index.html" : pathname;
  const target = path.resolve(PUBLIC_DIR, `.${rel}`);
  const root = PUBLIC_DIR.endsWith(path.sep) ? PUBLIC_DIR : PUBLIC_DIR + path.sep;
  if (target !== PUBLIC_DIR && !target.startsWith(root)) {
    res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Forbidden");
    return;
  }
  fs.stat(target, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not Found");
      return;
    }
    res.writeHead(200, {
      "Content-Type": MIME_TYPES[path.extname(target).toLowerCase()] || "application/octet-stream",
      "Cache-Control": "no-store"
    });
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    fs.createReadStream(target).pipe(res);
  });
}

async function handleHttpRequest(req, res) {
  let url;
  try {
    url = new URL(req.url, "http://localhost");
  } catch {
    sendJsonHttp(res, 400, { ok: false, error: "URL không hợp lệ." });
    return;
  }

  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    sendJsonHttp(res, 400, { ok: false, error: "Đường dẫn lỗi." });
    return;
  }

  try {
    if (pathname === "/preview" || pathname.startsWith("/preview/")) {
      serveWorkspaceFile(req, res, pathname.replace(/^\/preview\/?/, ""), { injectTelemetry: true });
      return;
    }

    if (pathname.startsWith("/raw-asset/")) {
      serveWorkspaceFile(req, res, pathname.replace(/^\/raw-asset\//, ""), { injectTelemetry: false });
      return;
    }

    if (pathname === "/api/health" && req.method === "GET") {
      sendJsonHttp(res, 200, {
        ok: true,
        version: "4.0.0",
        workspace: workspaceDir,
        workspaceName: path.basename(workspaceDir) || workspaceDir,
        uiPort: UI_PORT,
        extPort: EXT_PORT,
        extensionConnected: Boolean(extSocket && extSocket.readyState === WebSocket.OPEN),
        agent: orchestrator.getStatusSnapshot()
      });
      return;
    }

    if (pathname === "/api/tree" && req.method === "GET") {
      sendJsonHttp(res, 200, {
        ok: true,
        workspace: workspaceDir,
        workspaceName: path.basename(workspaceDir) || workspaceDir,
        tree: tools.buildTreeObject()
      });
      return;
    }

    if (pathname === "/api/repo-map" && req.method === "GET") {
      sendJsonHttp(res, 200, { ok: true, ...generateRepoMap(workspaceDir) });
      return;
    }

    // Global Project Search API cho thanh Search bên trái giống Antigravity IDE
    if (pathname === "/api/search" && req.method === "GET") {
      const q = String(url.searchParams.get("q") || "").trim();
      const useRegex = url.searchParams.get("regex") === "true";
      if (!q) {
        sendJsonHttp(res, 200, { ok: true, matches: [], scannedFiles: 0 });
        return;
      }
      let matcher;
      try {
        matcher = useRegex
          ? new RegExp(q, "i")
          : { test: (line) => line.toLowerCase().includes(q.toLowerCase()) };
      } catch (err) {
        sendJsonHttp(res, 400, { ok: false, error: `Regex lỗi: ${err.message}` });
        return;
      }

      const matches = [];
      let scannedFiles = 0;
      const walkSearch = (dir) => {
        if (matches.length >= 120) return;
        let entries;
        try {
          entries = fs.readdirSync(dir, { withFileTypes: true });
        } catch {
          return;
        }
        for (const e of entries) {
          if (matches.length >= 120) break;
          if (IGNORED_DIRS.has(e.name)) continue;
          const full = path.join(dir, e.name);
          if (e.isDirectory()) {
            walkSearch(full);
          } else if (e.isFile()) {
            try {
              const st = fs.statSync(full);
              if (st.size > 512 * 1024) continue;
              const buf = fs.readFileSync(full);
              if (buf.includes(0)) continue;
              scannedFiles++;
              const rel = path.relative(workspaceDir, full).split(path.sep).join("/");
              const lines = buf.toString("utf8").split(/\r?\n/);
              for (let i = 0; i < lines.length; i++) {
                if (matcher.test(lines[i])) {
                  matches.push({ path: rel, line: i + 1, text: lines[i].trim().slice(0, 200) });
                  if (matches.length >= 120) break;
                }
              }
            } catch {
              // Bỏ qua tệp không đọc được.
            }
          }
        }
      };
      walkSearch(workspaceDir);
      sendJsonHttp(res, 200, { ok: true, matches, scannedFiles });
      return;
    }

    // Interactive Terminal exec từ ngăn kéo dưới cùng
    if (pathname === "/api/terminal/exec" && req.method === "POST") {
      const body = await readJsonBody(req);
      const command = String(body.command || "").trim();
      if (!command) {
        sendJsonHttp(res, 400, { ok: false, error: "Lệnh rỗng." });
        return;
      }
      emitLog("terminal", "cmd", `$ ${command}`);
      const MAX_EXEC_OUT_CHARS = 100_000;
      const child = spawn(command, { cwd: workspaceDir, shell: true, windowsHide: true });
      let out = "";
      let outTruncated = false;
      let settled = false;

      const appendExecOut = (chunk) => {
        if (out.length >= MAX_EXEC_OUT_CHARS) {
          outTruncated = true;
          return;
        }
        const rem = MAX_EXEC_OUT_CHARS - out.length;
        if (chunk.length > rem) {
          out += chunk.slice(0, rem);
          outTruncated = true;
        } else {
          out += chunk;
        }
      };

      const finishHttp = (statusCode, payload) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        sendJsonHttp(res, statusCode, payload);
      };

      child.stdout?.on("data", (d) => {
        const t = d.toString("utf8");
        appendExecOut(t);
        emitLog("terminal", "stdout", t);
      });
      child.stderr?.on("data", (d) => {
        const t = d.toString("utf8");
        appendExecOut(t);
        emitLog("terminal", "stderr", t);
      });
      const timer = setTimeout(() => {
        try {
          if (process.platform === "win32" && child.pid) {
            spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true });
          } else {
            child.kill("SIGTERM");
          }
        } catch {
          // Bỏ qua.
        }
      }, 60_000);
      child.on("close", (code) => {
        const exitCode = typeof code === "number" ? code : 1;
        emitLog("terminal", exitCode === 0 ? "success" : "error", `[Exit code: ${exitCode}]`);
        const clipped = out.slice(0, 12000) + (outTruncated ? "\n...[output truncated]" : "");
        finishHttp(200, { ok: exitCode === 0, exitCode, output: clipped });
      });
      child.on("error", (err) => {
        emitLog("terminal", "stderr", err?.message || String(err));
        finishHttp(500, { ok: false, error: err?.message || String(err) });
      });
      return;
    }

    if (pathname === "/api/asset-info" && req.method === "GET") {
      const rel = normalizeRelPath(url.searchParams.get("path") || "");
      if (!rel) {
        sendJsonHttp(res, 400, { ok: false, error: "Thiếu path." });
        return;
      }
      const abs = safePath(workspaceDir, rel);
      const stat = fs.statSync(abs);
      const ext = path.extname(abs).toLowerCase();
      const pngInfo = ext === ".png" ? inspectPngFile(abs, [64, 128, 160]) : null;
      sendJsonHttp(res, 200, {
        ok: true,
        path: rel,
        ext,
        bytes: stat.size,
        rawUrl: `/raw-asset/${encodeURI(rel)}`,
        png: pngInfo
      });
      return;
    }

    if (pathname === "/api/file" && req.method === "GET") {
      const rel = normalizeRelPath(url.searchParams.get("path") || "");
      if (!rel) {
        sendJsonHttp(res, 400, { ok: false, error: "Thiếu path." });
        return;
      }
      try {
        const abs = safePath(workspaceDir, rel);
        const content = readTextFileSafe(abs);
        const syntax = validateSyntax(rel, content);
        sendJsonHttp(res, 200, {
          ok: true,
          path: rel,
          content,
          lines: content ? content.split(/\r?\n/).length : 0,
          bytes: Buffer.byteLength(content, "utf8"),
          syntax
        });
      } catch (err) {
        const msg = err?.message || String(err);
        const code = msg.includes("chặn") ? 403 : err?.code === "ENOENT" ? 404 : 400;
        sendJsonHttp(res, code, { ok: false, path: rel, error: msg });
      }
      return;
    }

    if (pathname === "/api/save" && req.method === "POST") {
      const body = await readJsonBody(req);
      const rel = normalizeRelPath(body.path);
      if (!rel) {
        sendJsonHttp(res, 400, { ok: false, error: "Thiếu path." });
        return;
      }
      const abs = safePath(workspaceDir, rel);
      if (body.fromAgent) assertNotProtectedEnv(rel);
      const content = String(body.content ?? "");
      const syntax = validateSyntax(rel, content);

      const cp = checkpoints.createCheckpoint({ role: "user", label: `Lưu thủ công: ${rel}` });
      checkpoints.snapshotFile(cp.id, rel);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, content, "utf8");
      checkpoints.pruneIfEmpty(cp.id);

      broadcastUi({ type: "FILE_CHANGED", path: rel, ts: Date.now() });
      broadcastUi({
        type: "FILE_TREE",
        tree: tools.buildTreeObject(),
        workspace: workspaceDir,
        repoMap: generateRepoMap(workspaceDir).text
      });
      broadcastUi({ type: "CHECKPOINTS_LIST", checkpoints: checkpoints.listCheckpoints() });
      sendJsonHttp(res, 200, { ok: true, path: rel, syntax });
      return;
    }

    if (pathname === "/api/file-action" && req.method === "POST") {
      const body = await readJsonBody(req);
      const action = String(body.action || "");
      const rel = normalizeRelPath(body.path);
      if (!rel) {
        sendJsonHttp(res, 400, { ok: false, error: "Thiếu path." });
        return;
      }
      const abs = safePath(workspaceDir, rel);
      if (abs === workspaceDir) {
        sendJsonHttp(res, 403, { ok: false, error: "Không được thao tác trên thư mục gốc workspace." });
        return;
      }

      if (action === "create_file") {
        if (fs.existsSync(abs)) {
          sendJsonHttp(res, 409, { ok: false, error: `Tệp "${rel}" đã tồn tại.` });
          return;
        }
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, String(body.content ?? ""), "utf8");
      } else if (action === "create_dir") {
        fs.mkdirSync(abs, { recursive: true });
      } else if (action === "rename") {
        const nextRel = normalizeRelPath(body.newPath);
        if (!nextRel) {
          sendJsonHttp(res, 400, { ok: false, error: "Thiếu newPath." });
          return;
        }
        const nextAbs = safePath(workspaceDir, nextRel);
        fs.mkdirSync(path.dirname(nextAbs), { recursive: true });
        fs.renameSync(abs, nextAbs);
      } else if (action === "delete") {
        if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
          const cp = checkpoints.createCheckpoint({ role: "user", label: `Xóa thủ công: ${rel}` });
          checkpoints.snapshotFile(cp.id, rel);
        }
        fs.rmSync(abs, { recursive: true, force: true });
      } else {
        sendJsonHttp(res, 400, { ok: false, error: `Hành động không hợp lệ: ${action}` });
        return;
      }

      broadcastUi({
        type: "FILE_TREE",
        tree: tools.buildTreeObject(),
        workspace: workspaceDir,
        repoMap: generateRepoMap(workspaceDir).text
      });
      broadcastUi({ type: "CHECKPOINTS_LIST", checkpoints: checkpoints.listCheckpoints() });
      sendJsonHttp(res, 200, { ok: true, action, path: rel });
      return;
    }

    if (pathname === "/api/browse-dirs" && req.method === "GET") {
      const raw = String(url.searchParams.get("path") || "").trim();
      const targetDir = raw ? path.resolve(raw) : workspaceDir;
      if (!fs.existsSync(targetDir) || !fs.statSync(targetDir).isDirectory()) {
        sendJsonHttp(res, 404, { ok: false, error: `Thư mục không tồn tại: ${targetDir}` });
        return;
      }

      const drives = [];
      if (process.platform === "win32") {
        for (let code = 65; code <= 90; code++) {
          const drv = `${String.fromCharCode(code)}:\\`;
          try {
            if (fs.existsSync(drv)) drives.push(drv);
          } catch {
            // Bỏ qua ổ đĩa không truy cập được.
          }
        }
      }

      const dirs = [];
      try {
        const entries = fs.readdirSync(targetDir, { withFileTypes: true });
        for (const e of entries) {
          if (!e.isDirectory()) continue;
          if (e.name.startsWith("$") || e.name === "System Volume Information") continue;
          dirs.push({ name: e.name, path: path.join(targetDir, e.name) });
        }
        dirs.sort((a, b) => a.name.localeCompare(b.name));
      } catch (err) {
        sendJsonHttp(res, 403, { ok: false, error: `Không đọc được thư mục: ${err?.message || err}` });
        return;
      }

      const parentDir = path.dirname(targetDir);
      sendJsonHttp(res, 200, {
        ok: true,
        currentPath: targetDir,
        parentPath: parentDir !== targetDir ? parentDir : null,
        drives,
        dirs: dirs.slice(0, 200)
      });
      return;
    }

    if (pathname === "/api/workspace" && req.method === "POST") {
      const body = await readJsonBody(req);
      const rawDir = String(body.path || "").trim();
      if (!rawDir) {
        sendJsonHttp(res, 400, { ok: false, error: "Thiếu đường dẫn thư mục." });
        return;
      }
      const nextDir = path.resolve(rawDir);
      if (fs.existsSync(nextDir)) {
        if (!fs.statSync(nextDir).isDirectory()) {
          sendJsonHttp(res, 400, { ok: false, error: "Đường dẫn này là tệp, không phải thư mục." });
          return;
        }
      } else if (body.createIfMissing) {
        fs.mkdirSync(nextDir, { recursive: true });
      } else {
        sendJsonHttp(res, 404, { ok: false, error: `Thư mục không tồn tại: ${nextDir}` });
        return;
      }

      rejectAllPending("workspace-changed");
      orchestrator.stop({ notify: false });
      bgProcesses.stopAll();
      workspaceDir = nextDir;
      saveIdeState(workspaceDir);
      memoryStore.ensureInitialized();
      history.length = 0;
      if (!HAS_CLI_WORKSPACE) {
        history.push(...sessionStore.loadInitialHistory());
      }
      const sessList = HAS_CLI_WORKSPACE ? { sessions: [], activeSessionId: null } : sessionStore.listSessions();

      const payload = {
        workspace: workspaceDir,
        workspaceName: path.basename(workspaceDir) || workspaceDir,
        tree: tools.buildTreeObject(),
        rules: memoryStore.getRules(),
        memory: memoryStore.getMemory(),
        repoMap: generateRepoMap(workspaceDir).text,
        checkpoints: checkpoints.listCheckpoints(),
        artifacts: tools.listArtifacts(),
        history,
        sessions: sessList.sessions,
        activeSessionId: sessList.activeSessionId
      };
      broadcastUi({ type: "WORKSPACE_CHANGED", ...payload });
      sendJsonHttp(res, 200, { ok: true, ...payload });
      return;
    }

    if (pathname === "/api/checkpoints" && req.method === "GET") {
      sendJsonHttp(res, 200, { ok: true, checkpoints: checkpoints.listCheckpoints() });
      return;
    }

    if (pathname === "/api/checkpoints/rollback" && req.method === "POST") {
      const body = await readJsonBody(req);
      const cpId = String(body.id || "").trim();
      if (!cpId) {
        sendJsonHttp(res, 400, { ok: false, error: "Thiếu checkpoint id." });
        return;
      }
      const result = checkpoints.rollbackTo(cpId);
      broadcastUi({
        type: "FILE_TREE",
        tree: tools.buildTreeObject(),
        workspace: workspaceDir,
        repoMap: generateRepoMap(workspaceDir).text
      });
      for (const rel of result.restored) broadcastUi({ type: "FILE_CHANGED", path: rel, ts: Date.now() });
      broadcastUi({ type: "CHECKPOINTS_LIST", checkpoints: checkpoints.listCheckpoints() });
      sendJsonHttp(res, 200, { ok: true, ...result });
      return;
    }

    if (pathname === "/api/artifacts" && req.method === "GET") {
      sendJsonHttp(res, 200, { ok: true, artifacts: tools.listArtifacts() });
      return;
    }

    if (pathname === "/api/sessions" && req.method === "GET") {
      sendJsonHttp(res, 200, { ok: true, ...sessionStore.listSessions() });
      return;
    }

    if (pathname === "/api/sessions/new" && req.method === "POST") {
      const created = sessionStore.createSession();
      history.length = 0;
      const list = sessionStore.listSessions();
      broadcastUi({
        type: "SESSION_SWITCHED",
        activeSessionId: created.id,
        sessions: list.sessions,
        history
      });
      sendJsonHttp(res, 200, { ok: true, session: created, ...list });
      return;
    }

    if (pathname === "/api/sessions/load" && req.method === "POST") {
      const body = await readJsonBody(req);
      const loaded = sessionStore.loadSession(String(body.id || "").trim());
      if (!loaded) {
        sendJsonHttp(res, 404, { ok: false, error: "Không tìm thấy phiên chat đã lưu." });
        return;
      }
      history.length = 0;
      history.push(...loaded.history);
      const list = sessionStore.listSessions();
      broadcastUi({
        type: "SESSION_SWITCHED",
        activeSessionId: loaded.id,
        sessions: list.sessions,
        history
      });
      sendJsonHttp(res, 200, { ok: true, session: loaded, ...list });
      return;
    }

    if (pathname === "/api/sessions" && req.method === "DELETE") {
      const body = await readJsonBody(req);
      const id = String(body.id || "").trim();
      const list = sessionStore.deleteSession(id);
      if (list.activeSessionId) {
        const nextLoaded = sessionStore.loadSession(list.activeSessionId);
        history.length = 0;
        if (nextLoaded) history.push(...nextLoaded.history);
      } else {
        history.length = 0;
      }
      broadcastUi({
        type: "SESSION_SWITCHED",
        activeSessionId: list.activeSessionId,
        sessions: list.sessions,
        history
      });
      sendJsonHttp(res, 200, { ok: true, ...list });
      return;
    }

    if (pathname === "/api/rules-memory" && req.method === "GET") {
      sendJsonHttp(res, 200, {
        ok: true,
        rules: memoryStore.getRules(),
        memory: memoryStore.getMemory(),
        repoMap: generateRepoMap(workspaceDir).text
      });
      return;
    }

    if (pathname === "/api/rules" && req.method === "POST") {
      const body = await readJsonBody(req);
      const saved = memoryStore.saveRules(body.content ?? "");
      broadcastUi({ type: "RULES_UPDATED", rules: saved });
      sendJsonHttp(res, 200, { ok: true, rules: saved });
      return;
    }

    if (pathname === "/api/fetch-url" && req.method === "POST") {
      const body = await readJsonBody(req);
      const result = await fetchUrlContext(String(body.url || "").trim(), { maxChars: 7000 });
      sendJsonHttp(res, result.ok ? 200 : 400, result);
      return;
    }

    if (pathname === "/api/analyze-drop" && req.method === "POST") {
      const body = await readJsonBody(req);
      const name = String(body.name || "data.txt").trim();
      const content = String(body.content ?? "");
      if (!content) {
        sendJsonHttp(res, 400, { ok: false, error: "Tệp trống." });
        return;
      }
      const resData = summarizeDataFile(name, content, { maxChars: 6500 });
      sendJsonHttp(res, 200, { ok: true, name, ...resData });
      return;
    }

    if (pathname === "/api/analytics/reset" && req.method === "POST") {
      const mem = memoryStore.resetAnalytics();
      broadcastUi({ type: "MEMORY_UPDATED", memory: mem });
      sendJsonHttp(res, 200, { ok: true, memory: mem });
      return;
    }

    if (pathname === "/api/memory/train" && req.method === "POST") {
      const result = memoryStore.trainProject();
      broadcastUi({ type: "MEMORY_UPDATED", memory: result.memory });
      emitLog("bridge", "success", `⚡ Tự train dự án: ${result.profile.summary}`);
      sendJsonHttp(res, 200, { ok: true, ...result });
      return;
    }

    if (pathname === "/api/memory/lesson" && req.method === "POST") {
      const body = await readJsonBody(req);
      const lessonText = String(body.lesson || "").trim();
      const category = String(body.category || "pattern").trim();
      const saved = memoryStore.learnLesson({ category, lesson: lessonText, source: "user", boost: 4 });
      if (!saved) {
        sendJsonHttp(res, 400, { ok: false, error: "Bài học phải có ít nhất 8 ký tự." });
        return;
      }
      const mem = memoryStore.getMemory();
      broadcastUi({ type: "MEMORY_UPDATED", memory: mem });
      sendJsonHttp(res, 200, { ok: true, lesson: saved, memory: mem });
      return;
    }

    if (pathname === "/api/memory/lesson" && req.method === "DELETE") {
      const body = await readJsonBody(req);
      const id = String(body.id || "").trim();
      if (!id) {
        sendJsonHttp(res, 400, { ok: false, error: "Thiếu id bài học." });
        return;
      }
      const removed = memoryStore.removeLesson(id);
      const mem = memoryStore.getMemory();
      if (removed) broadcastUi({ type: "MEMORY_UPDATED", memory: mem });
      sendJsonHttp(res, 200, { ok: true, removed, memory: mem });
      return;
    }

    if (pathname === "/api/bg-processes" && req.method === "GET") {
      sendJsonHttp(res, 200, { ok: true, processes: bgProcesses.list() });
      return;
    }

    if (pathname === "/api/bg-processes/stop" && req.method === "POST") {
      const body = await readJsonBody(req);
      const ok = bgProcesses.stop(String(body.id || ""));
      sendJsonHttp(res, 200, { ok, processes: bgProcesses.list() });
      return;
    }

    if (pathname === "/api/handoff/status" && req.method === "GET") {
      sendJsonHttp(res, 200, { ok: true, status: handoffCoordinator.getStatus() });
      return;
    }

    if (pathname === "/api/handoff/step1" && req.method === "POST") {
      const body = await readJsonBody(req);
      const status = await handoffCoordinator.startStep1(String(body.task || ""));
      sendJsonHttp(res, 200, { ok: true, status });
      return;
    }

    if (pathname === "/api/handoff/step2" && req.method === "POST") {
      const body = await readJsonBody(req);
      const result = handoffCoordinator.runAntigravity({
        autoReview: body.autoReview !== false,
        step4: Boolean(body.step4)
      });
      sendJsonHttp(res, 200, result);
      return;
    }

    if (pathname === "/api/handoff/step2/stop" && req.method === "POST") {
      const stopped = handoffCoordinator.stopAntigravity();
      sendJsonHttp(res, 200, { ok: true, stopped, status: handoffCoordinator.getStatus() });
      return;
    }

    if (pathname === "/api/handoff/step3" && req.method === "POST") {
      const status = await handoffCoordinator.startStep3Review();
      sendJsonHttp(res, 200, { ok: true, status });
      return;
    }

    if (pathname.startsWith("/api/")) {
      sendJsonHttp(res, 404, { ok: false, error: `API không tồn tại: ${req.method} ${pathname}` });
      return;
    }

    serveStaticPublic(req, res, pathname);
  } catch (err) {
    const msg = err?.message || String(err);
    const code = msg.includes("chặn") || msg.includes("Bảo mật") ? 403 : 500;
    sendJsonHttp(res, code, { ok: false, error: msg });
  }
}

const uiHttpServer = http.createServer((req, res) => {
  handleHttpRequest(req, res).catch((err) => sendJsonHttp(res, 500, { ok: false, error: err?.message || String(err) }));
});
const uiWss = new WebSocketServer({ server: uiHttpServer, perMessageDeflate: false });
uiWss.on("connection", (ws) => setupUiWs(ws));
uiWss.on("error", () => {});

const extHttpServer = http.createServer((req, res) => {
  sendJsonHttp(res, 200, {
    ok: true,
    service: "Gemini Web Antigravity IDE Ultimate — Extension Bridge",
    wsUrl: `ws://localhost:${EXT_PORT}`,
    uiUrl: `http://localhost:${UI_PORT}`
  });
});
const extWss = new WebSocketServer({ server: extHttpServer, perMessageDeflate: false });
extWss.on("connection", (ws) => setupExtensionWs(ws));
extWss.on("error", () => {});

uiHttpServer.on("error", (err) => {
  console.error(`❌ Lỗi HTTP/UI Server (cổng ${UI_PORT}):`, err.message);
  process.exit(1);
});
extHttpServer.on("error", (err) => {
  console.error(`❌ Lỗi Extension Bridge (cổng ${EXT_PORT}):`, err.message);
  process.exit(1);
});

extHttpServer.listen(EXT_PORT, () => {
  console.log(`🔌 Extension Bridge WebSocket: ws://localhost:${EXT_PORT}`);
  uiHttpServer.listen(UI_PORT, () => {
    console.log(`🚀 Gemini Web Antigravity IDE (Ultimate): http://localhost:${UI_PORT}`);
    console.log(`👁️ Live Preview + Telemetry: http://localhost:${UI_PORT}/preview/`);
    console.log(`📁 Workspace: ${workspaceDir}`);
  });
});

process.on("SIGINT", () => {
  try {
    sessionStore?.flushNow?.();
  } catch {
    // Bỏ qua.
  }
  handoffCoordinator.stopAntigravity();
  bgProcesses.stopAll();
  process.exit(0);
});
process.on("SIGTERM", () => {
  try {
    sessionStore?.flushNow?.();
  } catch {
    // Bỏ qua.
  }
  handoffCoordinator.stopAntigravity();
  bgProcesses.stopAll();
  process.exit(0);
});
