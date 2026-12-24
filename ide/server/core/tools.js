import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { auditWorkspaceAssets } from "./assetAuditor.js";
import {
  assertNotProtectedEnv,
  detectLazyTruncation,
  normalizeRelPath,
  safePath,
  validateSyntax
} from "./security.js";

export { normalizeRelPath, safePath };

export const IGNORED_DIRS = new Set([
  "node_modules",
  ".git",
  ".gemini-ide",
  ".gemini_fan_snapshots",
  ".gradle",
  "dist",
  "build",
  ".next",
  ".nuxt",
  ".turbo",
  ".cache",
  "coverage",
  "target",
  "venv",
  "venv2",
  ".venv",
  "__pycache__",
  ".DS_Store",
  "Thumbs.db"
]);

const READ_CHAR_LIMIT = 22_000;
const PREVIEW_CHAR_LIMIT = 6_000;
const DIFF_CHAR_LIMIT = 450_000;
const COMMAND_TIMEOUT_MS = 120_000;
const MAX_COMMAND_OUTPUT_CHARS = 200_000;
const MAX_SEARCH_MATCHES = 100;
const MAX_READ_FILE_BYTES = 10 * 1024 * 1024; // Đọc được tệp văn bản lên tới 10MB

const DANGEROUS_COMMAND_PATTERNS = [
  /\brm\s+-rf\s+\/(\s|$)/i,
  /\bdel\s+\/[sfq]+\s+[a-z]:\\/i,
  /\brmdir\s+\/s\s+\/q\s+[a-z]:\\/i,
  /\bformat\s+[a-z]:/i,
  /\bshutdown\b/i,
  /\bmkfs\b/i,
  /:\(\)\{\s*:\|:&\s*\};:/
];

const SENSITIVE_AUTO_PATTERNS = [
  ...DANGEROUS_COMMAND_PATTERNS,
  /\b(?:rm|del|erase|rmdir|Remove-Item)\b/i,
  /\bgit\s+(?:push|reset|clean|rebase|checkout\s+--)\b/i,
  /\b(?:curl|wget|Invoke-WebRequest|iwr)\b.*(?:\||>|sh|bash|powershell)/i,
  /\bnpm\s+(?:publish|install\s+-g|uninstall\s+-g)\b/i,
  /\b(?:sudo|runas|reg\s+delete|taskkill)\b/i
];

export function isCommandSafeForAuto(command) {
  const trimmed = String(command ?? "").trim();
  if (!trimmed) return false;
  return !SENSITIVE_AUTO_PATTERNS.some((re) => re.test(trimmed));
}

export const ARTIFACT_FILE_MAP = {
  task: "task.md",
  plan: "implementation_plan.md",
  bug_report: "bug_report.md",
  perf_report: "perf_report.md",
  walkthrough: "walkthrough.md"
};

export function readTextFileSafe(absPath) {
  const stat = fs.statSync(absPath);
  if (!stat.isFile()) throw new Error("Đường dẫn không phải là tệp.");
  if (stat.size > MAX_READ_FILE_BYTES) throw new Error("Tệp vượt quá giới hạn 10MB.");
  const buf = fs.readFileSync(absPath);
  if (buf.subarray(0, Math.min(buf.length, 8192)).includes(0)) {
    throw new Error("Tệp nhị phân, không thể đọc dưới dạng văn bản.");
  }
  return buf.toString("utf8");
}

export function truncateText(text, max = PREVIEW_CHAR_LIMIT) {
  const s = String(text ?? "");
  return s.length > max ? `${s.slice(0, max)}\n...[đã cắt bớt]` : s;
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function stripOuterNewlines(text) {
  return String(text ?? "").replace(/^\r?\n/, "").replace(/\r?\n$/, "");
}

function parseAttributes(attrString) {
  const attrs = {};
  const re = /([a-zA-Z0-9_-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  for (const m of String(attrString || "").matchAll(re)) {
    attrs[m[1]] = m[2] !== undefined ? m[2] : m[3];
  }
  return attrs;
}

export function isCommandSafeForAutopilot(command) {
  const trimmed = String(command ?? "").trim();
  if (!trimmed) return false;
  return !DANGEROUS_COMMAND_PATTERNS.some((re) => re.test(trimmed));
}

// ---------------------------------------------------------------------------
// Bộ phân tích 10 thẻ XML công cụ
// ---------------------------------------------------------------------------

const TOOL_REGEXES = [
  {
    name: "list_dir",
    re: /<list_dir\b([^>]*)\/>/g,
    parse: (m) => {
      const a = parseAttributes(m[1]);
      return { path: a.path || ".", depth: Math.min(6, Math.max(1, Number(a.depth) || 2)) };
    }
  },
  {
    name: "search_files",
    re: /<search_files\b([^>]*)\/>/g,
    parse: (m) => {
      const a = parseAttributes(m[1]);
      return {
        query: a.query || "",
        path: a.path || ".",
        regex: String(a.regex || "false").toLowerCase() === "true"
      };
    }
  },
  {
    name: "read_file",
    re: /<(?:read_file|analyze_file)\b([^>]*)\/>/g,
    parse: (m) => {
      const a = parseAttributes(m[1]);
      return {
        path: a.path || "",
        start: a.start ? Number(a.start) : null,
        end: a.end ? Number(a.end) : null
      };
    }
  },
  {
    name: "read_many_files",
    re: /<read_many_files\b([^>]*)\/>/g,
    parse: (m) => {
      const a = parseAttributes(m[1]);
      const rawPaths = String(a.paths || a.files || "");
      const paths = rawPaths
        .split(/[,;\n]/)
        .map((p) => p.trim())
        .filter(Boolean)
        .slice(0, 8);
      return {
        paths,
        maxLines: Math.min(250, Math.max(40, Number(a.max_lines || a.maxLines) || 160))
      };
    }
  },
  {
    name: "write_file",
    re: /<write_file\b([^>]*)>([\s\S]*?)<\/write_file>/g,
    parse: (m) => {
      const a = parseAttributes(m[1]);
      return { path: a.path || "", content: stripOuterNewlines(m[2]) };
    }
  },
  {
    name: "replace_in_file",
    re: /<replace_in_file\b([^>]*)>([\s\S]*?)<\/replace_in_file>/g,
    parse: (m) => {
      const a = parseAttributes(m[1]);
      return { path: a.path || "", body: stripOuterNewlines(m[2]) };
    }
  },
  {
    name: "file_ops",
    re: /<file_ops\b([^>]*)\/>/g,
    parse: (m) => {
      const a = parseAttributes(m[1]);
      return { action: a.action || "", path: a.path || "", dest: a.dest || "" };
    }
  },
  {
    name: "run_command",
    re: /<run_command\b([^>]*)>([\s\S]*?)<\/run_command>/g,
    parse: (m) => {
      const a = parseAttributes(m[1]);
      return {
        command: m[2].trim(),
        background: String(a.background || "false").toLowerCase() === "true"
      };
    }
  },
  {
    name: "update_artifact",
    re: /<update_artifact\b([^>]*)>([\s\S]*?)<\/update_artifact>/g,
    parse: (m) => {
      const a = parseAttributes(m[1]);
      return {
        type: a.type || "task",
        title: a.title || "",
        content: stripOuterNewlines(m[2])
      };
    }
  },
  {
    name: "inspect_runtime",
    re: /<inspect_runtime\b([^>]*)\/>/g,
    parse: (m) => {
      const a = parseAttributes(m[1]);
      const entry = a.entry || "";
      const url = a.url || (entry ? `/preview/${normalizeRelPath(entry)}` : "/preview/index.html");
      return {
        entry: entry || "index.html",
        url,
        durationMs: Math.min(10_000, Math.max(500, Number(a.duration_ms || a.durationMs) || 2500))
      };
    }
  },
  {
    name: "audit_assets",
    re: /<audit_assets\b([^>]*)\/>/g,
    parse: (m) => {
      const a = parseAttributes(m[1]);
      return {
        path: a.path || ".",
        gridSizes: a.grid_sizes || a.gridSizes || "64,128,160"
      };
    }
  },
  {
    name: "update_focus",
    re: /<update_focus\b([^>]*)(?:\/>|>([\s\S]*?)<\/update_focus>)/g,
    parse: (m) => {
      const a = parseAttributes(m[1]);
      const body = stripOuterNewlines(m[2] || "");
      return { focus: String(a.focus || a.text || body || "").trim().slice(0, 120) };
    }
  },
  {
    name: "update_steps",
    re: /<update_steps\b[^>]*>([\s\S]*?)<\/update_steps>/g,
    parse: (m) => {
      const raw = stripOuterNewlines(m[1] || "").trim();
      const validStatuses = new Set(["pending", "in_progress", "done", "skipped", "failed"]);
      // 1. Thử JSON array
      if (raw.startsWith("[")) {
        try {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) {
            const steps = parsed
              .slice(0, 12)
              .map((s) => ({
                title: String(s?.title || "").trim().slice(0, 120),
                status: validStatuses.has(String(s?.status || "").toLowerCase())
                  ? String(s.status).toLowerCase()
                  : "pending"
              }))
              .filter((s) => s.title);
            return { steps };
          }
        } catch {
          // Fallback sang Markdown checklist bên dưới.
        }
      }
      // 2. Fallback: Markdown checklist (- [x], - [/], - [ ], - [!], - [-])
      const steps = [];
      for (const line of raw.split(/\r?\n/)) {
        const match = line.match(/^\s*[-*]\s+\[([ xX/!\-])\]\s+(.+)$/);
        if (!match) continue;
        const mark = match[1].toLowerCase();
        const status =
          mark === "x"
            ? "done"
            : mark === "/"
            ? "in_progress"
            : mark === "!"
            ? "failed"
            : mark === "-"
            ? "skipped"
            : "pending";
        steps.push({ title: match[2].trim().slice(0, 120), status });
        if (steps.length >= 12) break;
      }
      return { steps };
    }
  },
  {
    name: "ask_question",
    re: /<ask_question\b([^>]*)>([\s\S]*?)<\/ask_question>/g,
    parse: (m) => {
      const a = parseAttributes(m[1]);
      const body = stripOuterNewlines(m[2] || "").trim();
      const rawOpts = body.includes("|") ? body.split("|") : body.split(/\r?\n/);
      const options = rawOpts
        .map((o) => o.replace(/^\s*(?:[-*]|\d+[.)])\s*/, "").trim())
        .filter(Boolean)
        .slice(0, 6);
      return {
        question: String(a.question || a.title || "Bạn muốn chọn hướng nào?").trim(),
        options
      };
    }
  },
  {
    name: "learn_lesson",
    re: /<learn_lesson\b([^>]*)>([\s\S]*?)<\/learn_lesson>/g,
    parse: (m) => {
      const a = parseAttributes(m[1]);
      return {
        category: String(a.category || a.type || "pattern").trim().toLowerCase(),
        lesson: stripOuterNewlines(m[2] || "").trim().slice(0, 260)
      };
    }
  },
  {
    name: "spawn_workers",
    re: /<spawn_workers\b[^>]*>([\s\S]*?)<\/spawn_workers>/g,
    parse: (m) => {
      const raw = stripOuterNewlines(m[1] || "").trim();
      let workers = [];
      try {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          workers = parsed
            .slice(0, 5)
            .map((w, idx) => ({
              name: String(w?.name || `sub-${idx + 1}`).trim().slice(0, 32),
              role: String(w?.role || "coder").trim().toLowerCase().slice(0, 20),
              files: Array.isArray(w?.files) ? w.files.map((f) => normalizeRelPath(f)).filter(Boolean) : [],
              task: String(w?.task || "").trim().slice(0, 1200)
            }))
            .filter((w) => w.task);
        }
      } catch {
        // Fallback: mỗi dòng "- name (file1, file2): task"
        for (const line of raw.split(/\r?\n/)) {
          const match = line.match(/^\s*[-*]?\s*([a-zA-Z0-9_-]+)(?:\s*\(([^)]*)\))?\s*:\s*(.+)$/);
          if (!match) continue;
          const files = (match[2] || "")
            .split(",")
            .map((f) => normalizeRelPath(f.trim()))
            .filter(Boolean);
          workers.push({ name: match[1].slice(0, 32), role: "coder", files, task: match[3].trim().slice(0, 1200) });
          if (workers.length >= 5) break;
        }
      }
      return { workers };
    }
  }
];

export function parseToolCalls(rawText) {
  const source = String(rawText ?? "");
  const calls = [];
  for (const spec of TOOL_REGEXES) {
    const re = new RegExp(spec.re.source, "g");
    for (const m of source.matchAll(re)) {
      calls.push({ name: spec.name, args: spec.parse(m), index: m.index });
    }
  }
  return calls.sort((a, b) => a.index - b.index);
}

export function stripToolCallsFromProse(rawText) {
  let out = String(rawText ?? "");
  out = out.replace(/```xml\s*([\s\S]*?)```/gi, (full, inner) => {
    if (parseToolCalls(inner).length === 0) return full;
    let rest = inner;
    for (const spec of TOOL_REGEXES) {
      rest = rest.replace(new RegExp(spec.re.source, "g"), "");
    }
    return rest.trim() ? `\`\`\`xml\n${rest.trim()}\n\`\`\`` : "";
  });
  for (const spec of TOOL_REGEXES) {
    out = out.replace(new RegExp(spec.re.source, "g"), "");
  }
  return out.replace(/\n{3,}/g, "\n\n").trim();
}

export function cleanStreamPreview(rawText) {
  let out = stripToolCallsFromProse(rawText);
  const firstTag = out.search(
    /(?:```xml\s*)?<(?:list_dir|search_files|read_file|analyze_file|read_many_files|write_file|replace_in_file|file_ops|run_command|update_artifact|inspect_runtime|audit_assets|update_focus|update_steps|ask_question|learn_lesson|spawn_workers)\b/i
  );
  if (firstTag >= 0) out = out.slice(0, firstTag);
  return out.replace(/\n{3,}/g, "\n\n").trim();
}

export function summarizeToolArgs(call) {
  const { name, args } = call;
  if (name === "search_files") return { query: args.query, path: args.path, regex: args.regex };
  if (name === "run_command") return { command: args.command, background: args.background };
  if (name === "update_artifact") return { type: args.type, title: args.title };
  if (name === "inspect_runtime") return { entry: args.entry, url: args.url, durationMs: args.durationMs };
  if (name === "audit_assets") return { path: args.path, gridSizes: args.gridSizes };
  if (name === "file_ops") return { action: args.action, path: args.path, dest: args.dest };
  if (name === "read_file") return { path: args.path, start: args.start, end: args.end };
  if (name === "read_many_files") return { paths: args.paths || [], maxLines: args.maxLines || 160 };
  if (name === "update_focus") return { focus: args.focus };
  if (name === "update_steps") return { count: Array.isArray(args.steps) ? args.steps.length : 0 };
  if (name === "ask_question") return { question: args.question, options: args.options || [] };
  if (name === "learn_lesson") return { category: args.category || "pattern", lesson: args.lesson || "" };
  if (name === "spawn_workers") return { count: Array.isArray(args.workers) ? args.workers.length : 0, workers: args.workers || [] };
  return { path: normalizeRelPath(args.path) || "." };
}

// ---------------------------------------------------------------------------
// replace_in_file đa khối: khớp chuẩn -> khớp mềm -> trả về 20 dòng quanh vùng gần nhất
// ---------------------------------------------------------------------------

function findClosest20Lines(fileLines, searchLines) {
  const anchor = searchLines.find((l) => l.trim().length > 0)?.trim().toLowerCase() || "";
  if (!anchor) return "";

  let bestIdx = -1;
  let bestScore = 0;

  for (let i = 0; i < fileLines.length; i++) {
    const line = fileLines[i].trim().toLowerCase();
    if (!line) continue;
    let score = 0;
    if (line === anchor) score = 100;
    else if (line.includes(anchor) || anchor.includes(line)) score = 60;
    else {
      const tokens = anchor.split(/[^a-z0-9_]+/).filter((t) => t.length >= 3);
      for (const tk of tokens) {
        if (line.includes(tk)) score += 12;
      }
    }
    if (score > bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }

  if (bestIdx === -1 || bestScore < 15) return "";
  const start = Math.max(0, bestIdx - 8);
  const end = Math.min(fileLines.length, start + 20);
  return fileLines
    .slice(start, end)
    .map((line, off) => `${start + off + 1} | ${line}`)
    .join("\n");
}

function softReplaceIgnoreTrailingWs(text, searchBlock, replaceBlock) {
  const lines = text.split("\n");
  const targetLines = searchBlock.split("\n").map((l) => l.replace(/[ \t]+$/, ""));
  const len = targetLines.length;
  if (len === 0) return null;

  for (let i = 0; i <= lines.length - len; i++) {
    let ok = true;
    for (let j = 0; j < len; j++) {
      if (lines[i + j].replace(/[ \t]+$/, "") !== targetLines[j]) {
        ok = false;
        break;
      }
    }
    if (ok) {
      return [...lines.slice(0, i), ...replaceBlock.split("\n"), ...lines.slice(i + len)].join("\n");
    }
  }
  return null;
}

/**
 * Khớp mềm bỏ qua chênh lệch thụt lề (2 spaces vs 4 spaces) CHỈ KHI có ĐÚNG 1 vị trí khớp duy nhất
 * trong toàn tệp, đồng thời tự căn lại thụt lề khối REPLACE khớp theo tệp gốc.
 */
function softReplaceIgnoreIndent(text, searchBlock, replaceBlock) {
  const lines = text.split("\n");
  const rawSearch = searchBlock.split("\n");
  const targetTrimmed = rawSearch.map((l) => l.trim());
  const len = targetTrimmed.length;
  if (len === 0 || targetTrimmed.every((l) => !l)) return null;

  const matches = [];
  for (let i = 0; i <= lines.length - len; i++) {
    let ok = true;
    for (let j = 0; j < len; j++) {
      if (lines[i + j].trim() !== targetTrimmed[j]) {
        ok = false;
        break;
      }
    }
    if (ok) {
      matches.push(i);
      if (matches.length > 1) return null; // Mơ hồ (2+ vị trí khớp) -> từ chối an toàn
    }
  }
  if (matches.length !== 1) return null;

  const matchIdx = matches[0];
  const firstNonEmptyOff = rawSearch.findIndex((l) => l.trim().length > 0);
  const fileIndent = firstNonEmptyOff >= 0 ? (lines[matchIdx + firstNonEmptyOff].match(/^[ \t]*/) || [""])[0] : "";
  const searchIndent = firstNonEmptyOff >= 0 ? (rawSearch[firstNonEmptyOff].match(/^[ \t]*/) || [""])[0] : "";

  const adjustedReplace = replaceBlock.split("\n").map((line) => {
    if (!line.trim()) return "";
    if (searchIndent && line.startsWith(searchIndent)) {
      return fileIndent + line.slice(searchIndent.length);
    }
    if (!searchIndent && fileIndent) {
      return fileIndent + line;
    }
    return line;
  });

  return [...lines.slice(0, matchIdx), ...adjustedReplace, ...lines.slice(matchIdx + len)].join("\n");
}

export function applyMultiReplaceBlocks(original, body) {
  const usesCrlf = original.includes("\r\n");
  let working = String(original ?? "").replace(/\r\n/g, "\n");
  const normBody = String(body ?? "").replace(/\r\n/g, "\n");

  const blockRe =
    /<<<<<<<\s*SEARCH\s*\n([\s\S]*?)\n=======\s*\n([\s\S]*?)\n>>>>>>>\s*REPLACE/g;
  const blocks = [...normBody.matchAll(blockRe)];
  if (blocks.length === 0) {
    throw new Error(
      "Sai cú pháp <replace_in_file>. Phải có ít nhất 1 khối <<<<<<< SEARCH ... ======= ... >>>>>>> REPLACE."
    );
  }

  let exactCount = 0;
  let softCount = 0;

  for (let i = 0; i < blocks.length; i++) {
    const searchStr = blocks[i][1];
    const replaceStr = blocks[i][2];

    const exactIdx = working.indexOf(searchStr);
    if (exactIdx !== -1) {
      working = working.slice(0, exactIdx) + replaceStr + working.slice(exactIdx + searchStr.length);
      exactCount++;
      continue;
    }

    const soft = softReplaceIgnoreTrailingWs(working, searchStr, replaceStr);
    if (soft !== null) {
      working = soft;
      softCount++;
      continue;
    }

    const softIndent = softReplaceIgnoreIndent(working, searchStr, replaceStr);
    if (softIndent !== null) {
      working = softIndent;
      softCount++;
      continue;
    }

    const snippet = findClosest20Lines(working.split("\n"), searchStr.split("\n"));
    const hint = snippet
      ? `\n\n20 dòng code thực tế quanh vị trí gần giống nhất:\n${snippet}`
      : "\n\nHãy gọi <read_file> để kiểm tra nội dung chính xác của tệp.";
    throw new Error(`Không tìm thấy khối SEARCH #${i + 1} trong tệp.${hint}`);
  }

  if (usesCrlf) working = working.replace(/\n/g, "\r\n");
  return { updated: working, exactCount, softCount, totalApplied: exactCount + softCount };
}

// ---------------------------------------------------------------------------
// Quản lý Tiến trình chạy nền
// ---------------------------------------------------------------------------

export class BackgroundProcessManager {
  constructor(emitLog, onChange) {
    this.emitLog = emitLog;
    this.onChange = onChange;
    this.processes = new Map();
    this.counter = 0;
  }

  start(command, cwd) {
    const id = `bg-${++this.counter}-${Date.now().toString(36)}`;
    const child = spawn(command, { cwd, shell: true, windowsHide: true });
    const rec = {
      id,
      command,
      pid: child.pid || null,
      status: "running",
      startedAt: Date.now(),
      exitCode: null,
      logs: [],
      child
    };
    this.processes.set(id, rec);

    const pushOut = (level, chunk) => {
      const text = chunk.toString("utf8");
      rec.logs.push({ level, text, ts: Date.now() });
      if (rec.logs.length > 150) rec.logs.splice(0, rec.logs.length - 150);
      this.emitLog("terminal", level, `[${id}] ${text}`, { bgId: id });
    };

    child.stdout?.on("data", (d) => pushOut("stdout", d));
    child.stderr?.on("data", (d) => pushOut("stderr", d));
    child.on("close", (code) => {
      rec.status = "stopped";
      rec.exitCode = typeof code === "number" ? code : 1;
      this.emitLog("terminal", "info", `[${id}] Tiến trình nền kết thúc (exit=${rec.exitCode})`);
      this.onChange();
    });
    child.on("error", (err) => {
      pushOut("stderr", err?.message || String(err));
      rec.status = "error";
      this.onChange();
    });

    this.onChange();
    return rec;
  }

  stop(id) {
    const rec = this.processes.get(id);
    if (!rec) return false;
    if (rec.status === "running" && rec.child) {
      try {
        if (process.platform === "win32" && rec.child.pid) {
          spawn("taskkill", ["/pid", String(rec.child.pid), "/T", "/F"], {
            windowsHide: true,
            stdio: "ignore"
          });
        } else {
          rec.child.kill("SIGTERM");
        }
      } catch {
        // Bỏ qua.
      }
      rec.status = "stopped";
      this.onChange();
    }
    return true;
  }

  stopAll() {
    for (const id of this.processes.keys()) this.stop(id);
  }

  list() {
    return [...this.processes.values()].map((p) => ({
      id: p.id,
      command: p.command,
      pid: p.pid,
      status: p.status,
      startedAt: p.startedAt,
      exitCode: p.exitCode
    }));
  }
}

// ---------------------------------------------------------------------------
// Bộ thực thi 10 công cụ Antigravity + Security Guards
// ---------------------------------------------------------------------------

export class ToolExecutor {
  constructor(deps) {
    this.getWorkspaceDir = deps.getWorkspaceDir;
    this.checkpoints = deps.checkpoints;
    this.bgProcesses = deps.bgProcesses;
    this.getPermissionMode =
      deps.getPermissionMode || (() => (deps.isAutopilot?.() ? "turbo" : "review"));
    this.isAutopilot = deps.isAutopilot || (() => this.getPermissionMode() === "turbo");
    this.hasUiClients = deps.hasUiClients;
    this.waitForDiffDecision = deps.waitForDiffDecision;
    this.waitForCommandDecision = deps.waitForCommandDecision;
    this.requestRuntimeInspect = deps.requestRuntimeInspect;
    this.onFileMutated = deps.onFileMutated;
    this.onArtifactUpdated = deps.onArtifactUpdated;
    this.emitToolUpdate = deps.emitToolUpdate;
    this.emitToolResult = deps.emitToolResult;
    this.emitLog = deps.emitLog;
    this.nextId = deps.nextId;
    this.activeChild = null;
  }

  killActiveCommand() {
    if (!this.activeChild) return;
    const child = this.activeChild;
    this.activeChild = null;
    try {
      if (process.platform === "win32" && child.pid) {
        spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
          windowsHide: true,
          stdio: "ignore"
        });
      } else {
        child.kill("SIGTERM");
      }
    } catch {
      // Bỏ qua.
    }
  }

  buildTreeObject(dir = this.getWorkspaceDir(), rel = "", depth = 0, budget = { count: 0, max: 4000 }) {
    if (depth > 10) return [];
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return [];
    }
    entries = entries
      .filter((e) => !IGNORED_DIRS.has(e.name))
      .sort((a, b) => {
        if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
        return a.name.localeCompare(b.name);
      });

    const maxBudget = Number(budget.max) || 4000;
    const nodes = [];

    if (depth === 0) {
      // Pass 1: luôn đảm bảo toàn bộ thư mục/tệp ở cấp gốc (src/, HANDOFF.md, package.json...) đều hiện đủ
      for (const entry of entries) {
        const entryPath = entry.name;
        if (entry.isDirectory()) {
          nodes.push({ name: entry.name, path: entryPath, type: "dir", children: [] });
        } else if (entry.isFile()) {
          let size = 0;
          try {
            size = fs.statSync(path.join(dir, entry.name)).size;
          } catch {
            // Bỏ qua.
          }
          nodes.push({ name: entry.name, path: entryPath, type: "file", size });
        }
        budget.count++;
      }
      // Pass 2: chia đều ngân sách cho từng thư mục gốc (ưu tiên src/core/server/app trước) để không bị android/raw_assets ăn hết quota
      const priorityDirs = new Set(["src", "app", "server", "client", "core", "lib", "extension", "public", "scripts"]);
      const dirNodes = nodes.filter((n) => n.type === "dir");
      dirNodes.sort((a, b) => {
        const pa = priorityDirs.has(a.name.toLowerCase()) ? 0 : 1;
        const pb = priorityDirs.has(b.name.toLowerCase()) ? 0 : 1;
        return pa - pb;
      });
      for (const node of dirNodes) {
        if (budget.count >= maxBudget) break;
        const perDirCap = priorityDirs.has(node.name.toLowerCase()) ? 1200 : 250;
        const subBudget = { count: 0, max: Math.min(perDirCap, maxBudget - budget.count) };
        node.children = this.buildTreeObject(path.join(dir, node.name), node.path, 1, subBudget);
        budget.count += subBudget.count;
      }
      return nodes;
    }

    for (const entry of entries) {
      if (budget.count >= maxBudget) break;
      budget.count++;
      const entryPath = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        nodes.push({
          name: entry.name,
          path: entryPath,
          type: "dir",
          children: this.buildTreeObject(path.join(dir, entry.name), entryPath, depth + 1, budget)
        });
      } else if (entry.isFile()) {
        let size = 0;
        try {
          size = fs.statSync(path.join(dir, entry.name)).size;
        } catch {
          // Bỏ qua.
        }
        nodes.push({ name: entry.name, path: entryPath, type: "file", size });
      }
    }
    return nodes;
  }

  listArtifacts() {
    const dir = path.join(this.getWorkspaceDir(), ".gemini-ide", "artifacts");
    if (!fs.existsSync(dir)) return [];
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isFile() && e.name.endsWith(".md"))
      .map((e) => {
        const full = path.join(dir, e.name);
        const stat = fs.statSync(full);
        const content = fs.readFileSync(full, "utf8");
        const type =
          Object.entries(ARTIFACT_FILE_MAP).find(([, fn]) => fn === e.name)?.[0] ||
          e.name.replace(/\.md$/i, "");
        const titleMatch = content.match(/^#\s+(.+)$/m);
        return {
          type,
          filename: e.name,
          title: titleMatch ? titleMatch[1].trim() : e.name,
          content,
          updatedAt: stat.mtimeMs
        };
      });
  }

  async execute(call, toolId, { checkpointId, isStillActive }) {
    const startedAt = Date.now();
    const { name, args } = call;
    const workspaceDir = this.getWorkspaceDir();

    const finish = (status, summary, output, returnMessage, extra = {}) => {
      const durationMs = Date.now() - startedAt;
      this.emitToolResult(toolId, name, status, summary, output, { durationMs, ...extra });
      return returnMessage;
    };

    try {
      // 1. list_dir
      if (name === "list_dir") {
        const rel = normalizeRelPath(args.path) || ".";
        const absDir = safePath(workspaceDir, rel);
        const maxDepth = args.depth || 2;
        const lines = [];
        const walk = (curDir, prefix, depth) => {
          if (depth > maxDepth || lines.length >= 400) return;
          const entries = fs
            .readdirSync(curDir, { withFileTypes: true })
            .filter((e) => !IGNORED_DIRS.has(e.name))
            .sort((a, b) => {
              if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
              return a.name.localeCompare(b.name);
            });
          for (const e of entries) {
            if (lines.length >= 400) break;
            const full = path.join(curDir, e.name);
            if (e.isDirectory()) {
              lines.push(`${prefix}${e.name}/`);
              walk(full, `${prefix}  `, depth + 1);
            } else if (e.isFile()) {
              lines.push(`${prefix}${e.name} (${formatBytes(fs.statSync(full).size)})`);
            }
          }
        };
        walk(absDir, "", 1);
        const out = lines.join("\n") || "(thư mục trống)";
        return finish("done", `${lines.length} mục`, out, `[list_dir ${rel}]:\n${out}`);
      }

      // 2. search_files
      if (name === "search_files") {
        const query = String(args.query ?? "").trim();
        if (!query) throw new Error("Tham số query không được rỗng.");
        const rel = normalizeRelPath(args.path) || ".";
        const absStart = safePath(workspaceDir, rel);
        const matcher = args.regex
          ? new RegExp(query, "i")
          : { test: (line) => line.toLowerCase().includes(query.toLowerCase()) };

        const matches = [];
        let scanned = 0;
        const scanFile = (absFile) => {
          if (matches.length >= MAX_SEARCH_MATCHES) return;
          try {
            const st = fs.statSync(absFile);
            if (st.size > 1024 * 1024) return;
            const buf = fs.readFileSync(absFile);
            if (buf.subarray(0, Math.min(buf.length, 4096)).includes(0)) return;
            scanned++;
            const fRel = path.relative(workspaceDir, absFile).split(path.sep).join("/");
            const lines = buf.toString("utf8").split(/\r?\n/);
            for (let i = 0; i < lines.length; i++) {
              if (matcher.test(lines[i])) {
                matches.push(`${fRel}:${i + 1}: ${lines[i].trim().slice(0, 180)}`);
                if (matches.length >= MAX_SEARCH_MATCHES) break;
              }
            }
          } catch {
            // Bỏ qua.
          }
        };
        const walk = (p) => {
          if (matches.length >= MAX_SEARCH_MATCHES) return;
          const st = fs.statSync(p);
          if (st.isFile()) {
            scanFile(p);
            return;
          }
          for (const e of fs.readdirSync(p, { withFileTypes: true })) {
            if (IGNORED_DIRS.has(e.name)) continue;
            const full = path.join(p, e.name);
            if (e.isDirectory()) walk(full);
            else if (e.isFile()) scanFile(full);
          }
        };
        walk(absStart);

        const out = matches.length ? matches.join("\n") : `(Không tìm thấy "${query}" trong ${scanned} tệp)`;
        return finish(
          "done",
          `${matches.length} kết quả / ${scanned} tệp`,
          truncateText(out, PREVIEW_CHAR_LIMIT),
          `[search_files query="${query}" path="${rel}"]:\n${truncateText(out, READ_CHAR_LIMIT)}`
        );
      }

      // 3. read_file / analyze_file (đọc mã thông minh cho tệp lớn: phân trang + bản đồ symbol kèm số dòng toàn tệp)
      if (name === "read_file") {
        const rel = normalizeRelPath(args.path);
        const absFile = safePath(workspaceDir, rel);
        const content = readTextFileSafe(absFile);
        const allLines = content.split(/\r?\n/);
        const total = allLines.length;
        const start = Math.max(1, args.start || 1);
        const defaultEnd = args.end ? args.end : total > 260 ? Math.min(total, start + 249) : total;
        const end = Math.min(total, Math.max(start, defaultEnd));
        const numbered = allLines
          .slice(start - 1, end)
          .map((line, idx) => `${start + idx} | ${line}`)
          .join("\n");

        const ext = path.extname(rel).toLowerCase();
        const outlinedSymbols = [];
        const seenSym = new Set();
        const pushSym = (label, lineNo) => {
          const key = `${label}@${lineNo}`;
          if (seenSym.has(key) || outlinedSymbols.length >= 28) return;
          seenSym.add(key);
          outlinedSymbols.push(lineNo ? `L${lineNo}:${label}` : label);
        };

        if ([".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx"].includes(ext)) {
          for (let i = 0; i < allLines.length; i++) {
            const l = allLines[i];
            let m = l.match(/^\s*(?:export\s+(?:default\s+)?)?(?:async\s+)?(?:function|class)\s+([A-Za-z_$][\w$]*)/);
            if (m) {
              pushSym(m[1], i + 1);
              continue;
            }
            m = l.match(/^\s*export\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)/);
            if (m) {
              pushSym(m[1], i + 1);
              continue;
            }
            m = l.match(/^\s{2,4}(?:async\s+)?([a-zA-Z_$][\w$]*)\s*\([^)]*\)\s*\{/);
            if (m && !["if", "for", "while", "switch", "catch", "function", "constructor"].includes(m[1])) {
              pushSym(`${m[1]}()`, i + 1);
            }
          }
        } else if (ext === ".py") {
          for (let i = 0; i < allLines.length; i++) {
            const m = allLines[i].match(/^\s*(?:async\s+)?(?:def|class)\s+([A-Za-z_][\w]*)/);
            if (m) pushSym(m[1], i + 1);
          }
        } else if (ext === ".json") {
          try {
            const parsed = JSON.parse(content);
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
              for (const k of Object.keys(parsed)) pushSym(k, 0);
            }
          } catch {}
        } else if (ext === ".html" || ext === ".htm") {
          for (let i = 0; i < allLines.length; i++) {
            for (const m of allLines[i].matchAll(/\bid=["']([^"']+)["']/gi)) {
              if (m[1]) pushSym(`#${m[1]}`, i + 1);
            }
          }
        } else if (ext === ".css") {
          for (let i = 0; i < allLines.length; i++) {
            const m = allLines[i].match(/^\s*(\.[a-zA-Z_-][\w-]*|#[a-zA-Z_-][\w-]*|@media\b[^{]+)\s*\{/);
            if (m) pushSym(m[1].trim().slice(0, 32), i + 1);
          }
        }

        const syntax = validateSyntax(rel, content);
        const metaParts = [`L${start}-${end}/${total}`];
        if (outlinedSymbols.length > 0) metaParts.push(`${outlinedSymbols.length} symbols`);
        if (!syntax.valid) metaParts.push("Syntax Error");

        const remainingLines = Math.max(0, total - end);
        const analysisLines = [];
        if (outlinedSymbols.length > 0) {
          analysisLines.push(`Outline toàn tệp: ${outlinedSymbols.join(", ")}`);
        }
        if (remainingLines > 0) {
          analysisLines.push(
            `Tệp lớn (${total} dòng, còn ${remainingLines} dòng phía sau) — dùng <read_file path="${rel}" start="${end + 1}" end="${Math.min(total, end + 250)}" /> hoặc nhảy tới đúng số dòng trong Outline.`
          );
        }
        if (!syntax.valid) {
          analysisLines.push(`Cảnh báo cú pháp: ${syntax.error}`);
        }
        const analysisHeader = analysisLines.join("\n");

        const previewOut = analysisHeader ? `${analysisHeader}\n\n${numbered}` : numbered;
        const returnHeader = analysisHeader ? `\n[Phân tích tệp]\n${analysisHeader}\n` : "\n";
        return finish(
          "done",
          metaParts.join(" · "),
          truncateText(previewOut, PREVIEW_CHAR_LIMIT),
          `[read_file ${rel} (dòng ${start}-${end}/${total})]:${returnHeader}${truncateText(numbered, READ_CHAR_LIMIT)}`
        );
      }

      // 3b. read_many_files — đọc song song tối đa 8 tệp cực nhanh + tổng hợp cấu trúc & symbols cho Bộ Não Gemini Web
      if (name === "read_many_files") {
        const rawList = Array.isArray(args.paths) ? args.paths.slice(0, 8) : [];
        const maxLines = Math.min(250, Math.max(40, Number(args.maxLines) || 160));
        if (rawList.length === 0) {
          return finish("error", "Thiếu danh sách paths", "Thiếu paths", "[read_many_files LỖI]: Cần truyền thuộc tính paths=\"a.js,b.css\".");
        }
        const tStart = performance.now();
        const perFileBudget = Math.max(1800, Math.floor(READ_CHAR_LIMIT / rawList.length));
        const synthRows = [];
        const bodyBlocks = [];

        const settled = await Promise.all(
          rawList.map(async (rawP) => {
            const rel = normalizeRelPath(rawP);
            try {
              const absFile = safePath(workspaceDir, rel);
              const rawContent = await fs.promises.readFile(absFile, "utf8");
              if (rawContent.slice(0, 4096).includes("\0")) {
                return { rel, ok: false, error: "Tệp nhị phân" };
              }
              const allLines = rawContent.split(/\r?\n/);
              const total = allLines.length;
              const sliceEnd = Math.min(total, maxLines);
              const numbered = allLines
                .slice(0, sliceEnd)
                .map((l, i) => `${i + 1} | ${l}`)
                .join("\n");
              const syntax = validateSyntax(rel, rawContent);
              const syms = [];
              for (let i = 0; i < allLines.length && syms.length < 12; i++) {
                const m = allLines[i].match(
                  /^\s*(?:export\s+(?:default\s+)?)?(?:async\s+)?(?:function|class|def)\s+([A-Za-z_$][\w$]*)/
                );
                if (m) syms.push(`L${i + 1}:${m[1]}`);
              }
              return { rel, ok: true, total, sliceEnd, numbered, syntax, syms };
            } catch (err) {
              return { rel, ok: false, error: err?.message || String(err) };
            }
          })
        );

        let okCount = 0;
        for (const item of settled) {
          if (!item.ok) {
            synthRows.push(`- ${item.rel}: LỖI (${item.error})`);
            continue;
          }
          okCount++;
          const symNote = item.syms.length ? ` | Symbols: ${item.syms.join(", ")}` : "";
          const synNote = item.syntax.valid ? "OK" : `LỖI CÚ PHÁP (${item.syntax.error})`;
          synthRows.push(`- ${item.rel} (${item.total} dòng, cú pháp: ${synNote})${symNote}`);
          bodyBlocks.push(
            `=== ${item.rel} (dòng 1-${item.sliceEnd}/${item.total}) ===\n${truncateText(item.numbered, perFileBudget)}`
          );
        }

        const elapsed = (performance.now() - tStart).toFixed(1);
        const synthesis = `[TỔNG HỢP NHANH ${okCount}/${rawList.length} TỆP · ${elapsed}ms]\n${synthRows.join("\n")}\n\n${bodyBlocks.join("\n\n")}`;
        return finish(
          "done",
          `${okCount}/${rawList.length} tệp · ${elapsed}ms`,
          truncateText(synthesis, PREVIEW_CHAR_LIMIT),
          `[read_many_files]:\n${truncateText(synthesis, READ_CHAR_LIMIT)}`
        );
      }

      // 4. write_file (tích hợp assertNotProtectedEnv + Lazy-Write Blocker + Syntax Guard)
      if (name === "write_file") {
        const rel = normalizeRelPath(args.path);
        assertNotProtectedEnv(rel);
        const absFile = safePath(workspaceDir, rel);
        const existed = fs.existsSync(absFile) && fs.statSync(absFile).isFile();
        const oldContent = existed ? readTextFileSafe(absFile) : "";
        const newContent = args.content;

        // Lazy-Write Blocker
        const lazyCheck = detectLazyTruncation(oldContent, newContent, rel);
        if (lazyCheck.blocked) {
          this.emitLog("bridge", "warn", lazyCheck.reason);
          return finish("error", "Lazy-Write Blocked", lazyCheck.reason, `[write_file ${rel} BỊ CHẶN]: ${lazyCheck.reason}`, {
            guardWarning: "Lazy-Write Blocker"
          });
        }

        // Syntax Guard
        const syntaxCheck = validateSyntax(rel, newContent);
        if (!syntaxCheck.valid) {
          this.emitLog("bridge", "error", `[Syntax Guard] ${rel}: ${syntaxCheck.error}`);
          return finish(
            "error",
            "Syntax Guard",
            syntaxCheck.error,
            `[write_file ${rel} LỖI CÚ PHÁP - ĐÃ CHẶN GHI]: ${syntaxCheck.error}. Hãy sửa đúng cú pháp rồi ghi lại.`,
            { guardWarning: "Syntax Guard" }
          );
        }

        const diffId = this.nextId("diff");
        const diffPayload = {
          id: diffId,
          toolId,
          toolName: "write_file",
          path: rel,
          oldContent: truncateText(oldContent, DIFF_CHAR_LIMIT),
          newContent: truncateText(newContent, DIFF_CHAR_LIMIT),
          isNewFile: !existed,
          status: "pending"
        };

        const permMode = this.getPermissionMode();
        const shouldAskDiff = permMode === "review" && this.hasUiClients();
        if (shouldAskDiff) {
          const approved = await this.waitForDiffDecision(diffPayload);
          if (!isStillActive()) {
            return finish("skipped", "Đã dừng", "Agent đã dừng.", `[write_file ${rel}]: Đã dừng.`, {
              diff: { ...diffPayload, status: "rejected" }
            });
          }
          if (!approved) {
            return finish(
              "skipped",
              "Từ chối",
              `Người dùng từ chối ghi ${rel}.`,
              `[write_file ${rel}]: Người dùng từ chối (Reject).`,
              { diff: { ...diffPayload, status: "rejected" } }
            );
          }
        }

        this.checkpoints.snapshotFile(checkpointId, rel);
        fs.mkdirSync(path.dirname(absFile), { recursive: true });
        fs.writeFileSync(absFile, newContent, "utf8");
        this.onFileMutated(absFile);

        const lineCount = newContent ? newContent.split(/\r?\n/).length : 0;
        this.emitLog("bridge", "success", `write_file "${rel}" (${lineCount} dòng)`);
        return finish(
          "done",
          `${lineCount} dòng · ${formatBytes(Buffer.byteLength(newContent, "utf8"))}`,
          `${existed ? "Đã ghi đè" : "Đã tạo mới"} ${rel}`,
          `[write_file ${rel}]: Thành công (${lineCount} dòng).`,
          { diff: { ...diffPayload, status: "applied" } }
        );
      }

      // 5. replace_in_file (tích hợp assertNotProtectedEnv + Syntax Guard)
      if (name === "replace_in_file") {
        const rel = normalizeRelPath(args.path);
        assertNotProtectedEnv(rel);
        const absFile = safePath(workspaceDir, rel);
        const oldContent = readTextFileSafe(absFile);
        const { updated: newContent, exactCount, softCount, totalApplied } = applyMultiReplaceBlocks(
          oldContent,
          args.body
        );

        const syntaxCheck = validateSyntax(rel, newContent);
        if (!syntaxCheck.valid) {
          this.emitLog("bridge", "error", `[Syntax Guard] ${rel}: ${syntaxCheck.error}`);
          return finish(
            "error",
            "Syntax Guard",
            syntaxCheck.error,
            `[replace_in_file ${rel} LỖI CÚ PHÁP - ĐÃ CHẶN GHI]: ${syntaxCheck.error}. Hãy sửa đúng cú pháp.`,
            { guardWarning: "Syntax Guard" }
          );
        }

        const diffId = this.nextId("diff");
        const diffPayload = {
          id: diffId,
          toolId,
          toolName: "replace_in_file",
          path: rel,
          oldContent: truncateText(oldContent, DIFF_CHAR_LIMIT),
          newContent: truncateText(newContent, DIFF_CHAR_LIMIT),
          isNewFile: false,
          status: "pending"
        };

        const permMode = this.getPermissionMode();
        const shouldAskDiff = permMode === "review" && this.hasUiClients();
        if (shouldAskDiff) {
          const approved = await this.waitForDiffDecision(diffPayload);
          if (!isStillActive()) {
            return finish("skipped", "Đã dừng", "Agent đã dừng.", `[replace_in_file ${rel}]: Đã dừng.`, {
              diff: { ...diffPayload, status: "rejected" }
            });
          }
          if (!approved) {
            return finish(
              "skipped",
              "Từ chối",
              `Người dùng từ chối sửa ${rel}.`,
              `[replace_in_file ${rel}]: Người dùng từ chối (Reject).`,
              { diff: { ...diffPayload, status: "rejected" } }
            );
          }
        }

        this.checkpoints.snapshotFile(checkpointId, rel);
        fs.writeFileSync(absFile, newContent, "utf8");
        this.onFileMutated(absFile);

        const note =
          softCount > 0 ? `Đã thay ${totalApplied} khối (${softCount} khớp mềm)` : `Đã thay ${exactCount} khối`;
        this.emitLog("bridge", "success", `replace_in_file "${rel}" (${note})`);
        return finish("done", note, `Đã cập nhật ${rel}`, `[replace_in_file ${rel}]: Thành công (${note}).`, {
          diff: { ...diffPayload, status: "applied" }
        });
      }

      // 6. file_ops
      if (name === "file_ops") {
        const action = String(args.action || "").toLowerCase();
        const rel = normalizeRelPath(args.path);
        if (!rel) throw new Error("file_ops thiếu path.");
        assertNotProtectedEnv(rel);
        const absTarget = safePath(workspaceDir, rel);
        if (absTarget === workspaceDir) throw new Error("Không được xóa/di chuyển thư mục gốc workspace.");

        if (action === "mkdir") {
          fs.mkdirSync(absTarget, { recursive: true });
          this.onFileMutated(null);
          return finish(
            "done",
            "Đã tạo thư mục",
            rel,
            `[file_ops mkdir ${rel}]: Thành công. (BẮT BUỘC ghi tệp mã nguồn thật vào trong "${rel}/..." bằng <write_file> — không để thư mục rỗng rồi ghi ra ngoài root!)`
          );
        }
        if (action === "delete") {
          if (!fs.existsSync(absTarget)) throw new Error(`Không tìm thấy "${rel}".`);
          if (fs.statSync(absTarget).isFile()) this.checkpoints.snapshotFile(checkpointId, rel);
          fs.rmSync(absTarget, { recursive: true, force: true });
          this.onFileMutated(null);
          return finish("done", "Đã xóa", rel, `[file_ops delete ${rel}]: Thành công.`);
        }
        if (action === "move") {
          const destRel = normalizeRelPath(args.dest);
          if (!destRel) throw new Error("file_ops move thiếu dest.");
          assertNotProtectedEnv(destRel);
          const absDest = safePath(workspaceDir, destRel);
          if (!fs.existsSync(absTarget)) throw new Error(`Không tìm thấy "${rel}".`);
          if (fs.statSync(absTarget).isFile()) {
            this.checkpoints.snapshotFile(checkpointId, rel);
            this.checkpoints.snapshotFile(checkpointId, destRel);
          }
          fs.mkdirSync(path.dirname(absDest), { recursive: true });
          fs.renameSync(absTarget, absDest);
          this.onFileMutated(absDest);
          return finish("done", "Đã di chuyển", `${rel} → ${destRel}`, `[file_ops move ${rel} -> ${destRel}]: Thành công.`);
        }
        throw new Error(`Hành động file_ops không hợp lệ: ${action}`);
      }

      // 7. run_command
      if (name === "run_command") {
        const command = String(args.command || "").trim();
        if (!command) throw new Error("Lệnh rỗng.");

        if (!isCommandSafeForAutopilot(command)) {
          const blockedMsg = `Lệnh nguy hiểm bị chặn cứng ở mọi chế độ: "${command}"`;
          this.emitLog("bridge", "error", `🛡️ ${blockedMsg}`);
          return finish("error", "Bị chặn (Nguy hiểm)", blockedMsg, `[run_command "${command}" BỊ CHẶN]: ${blockedMsg}`);
        }

        const permMode = this.getPermissionMode();
        const canRunWithoutAsking =
          permMode === "turbo" || (permMode === "auto" && isCommandSafeForAuto(command));
        if (!canRunWithoutAsking && this.hasUiClients()) {
          const approved = await this.waitForCommandDecision(command, toolId);
          if (!isStillActive()) {
            return finish("skipped", "Đã dừng", "Agent đã dừng.", `[run_command "${command}"]: Đã dừng.`);
          }
          if (!approved) {
            return finish("skipped", "Đã bỏ qua", "Người dùng từ chối.", `[run_command "${command}"]: Người dùng từ chối.`);
          }
        }

        if (args.background) {
          const rec = this.bgProcesses.start(command, workspaceDir);
          await new Promise((r) => setTimeout(r, 900));
          const initialOut = rec.logs.map((l) => l.text).join("").trim() || "(đang chạy nền)";
          return finish(
            "done",
            `Background (${rec.id})`,
            truncateText(initialOut),
            `[run_command background=true "${command}"]: Đã khởi chạy nền (id=${rec.id}, pid=${rec.pid}).`
          );
        }

        const cmdRes = await this._runForegroundCommand(command, toolId, workspaceDir, isStillActive);
        const outText = cmdRes.output || "(không có output)";
        if (cmdRes.cancelled) {
          return finish("skipped", "Đã dừng", truncateText(outText), `[run_command "${command}"]: Đã dừng.`);
        }
        if (cmdRes.code === 0) {
          return finish("done", "Exit 0", truncateText(outText), `[run_command "${command}" THÀNH CÔNG (Exit 0)]:\n${truncateText(outText, READ_CHAR_LIMIT)}`);
        }
        return finish(
          "error",
          cmdRes.timedOut ? "Timeout" : `Exit ${cmdRes.code}`,
          truncateText(outText),
          `[run_command "${command}" THẤT BẠI (Exit ${cmdRes.code})]:\n${truncateText(outText, READ_CHAR_LIMIT)}`
        );
      }

      // 8. update_artifact
      if (name === "update_artifact") {
        const type = String(args.type || "task").toLowerCase();
        const filename = ARTIFACT_FILE_MAP[type] || `${type.replace(/[^a-z0-9_-]/gi, "_")}.md`;
        const dir = path.join(workspaceDir, ".gemini-ide", "artifacts");
        fs.mkdirSync(dir, { recursive: true });
        const content =
          args.title && !args.content.trim().startsWith("#") ? `# ${args.title}\n\n${args.content}` : args.content;
        fs.writeFileSync(path.join(dir, filename), content, "utf8");
        const artifact = { type, filename, title: args.title || filename, content, updatedAt: Date.now() };
        this.onArtifactUpdated(artifact);
        return finish("done", filename, truncateText(content, 2000), `[update_artifact ${filename}]: Đã lưu và đồng bộ lên IDE.`, {
          artifactType: type,
          filename
        });
      }

      // 9. inspect_runtime
      if (name === "inspect_runtime") {
        const report = await this.requestRuntimeInspect({
          entry: args.entry,
          url: args.url,
          durationMs: args.durationMs || 2500,
          toolId
        });
        const summary = report.available
          ? `FPS: ${report.avgFps ?? "N/A"} · Frame: ${report.avgFrameTimeMs ?? "N/A"}ms · Err: ${(report.consoleErrors?.length || 0) + (report.uncaughtErrors?.length || 0)} · 404: ${report.failedRequests?.length || 0}`
          : "Không có Live Preview đang mở";
        const details = JSON.stringify(report, null, 2);
        return finish(
          report.available ? "done" : "error",
          summary,
          details,
          `[inspect_runtime ${args.url}]:\n${details}`,
          { telemetry: report }
        );
      }

      // 10. audit_assets
      if (name === "audit_assets") {
        const rel = normalizeRelPath(args.path) || ".";
        const absDir = safePath(workspaceDir, rel);
        const audit = auditWorkspaceAssets(workspaceDir, absDir, { gridSizes: args.gridSizes });
        const s = audit.summary;
        const label = `${s.jsonCount} JSON, ${s.pngCount} PNG · ${s.totalIssues} vấn đề`;
        this.emitLog("bridge", s.totalIssues > 0 ? "warn" : "success", `audit_assets "${rel}": ${label}`);
        return finish(
          "done",
          label,
          truncateText(audit.reportText, PREVIEW_CHAR_LIMIT),
          `[audit_assets ${rel}]:\n${truncateText(audit.reportText, READ_CHAR_LIMIT)}`,
          { auditSummary: s }
        );
      }

      throw new Error(`Công cụ không được hỗ trợ: ${name}`);
    } catch (err) {
      const msg = err?.message || String(err);
      this.emitLog("bridge", "error", `${name}: ${msg}`);
      return finish("error", "Lỗi", msg, `[${name} LỖI]: ${msg}`);
    }
  }

  _runForegroundCommand(command, toolId, cwd, isStillActive) {
    return new Promise((resolve) => {
      this.emitLog("terminal", "cmd", `$ ${command}`, { toolId });
      this.emitToolUpdate(toolId, { status: "running" });

      let combined = "";
      let outputTruncated = false;
      let timedOut = false;
      let settled = false;
      const child = spawn(command, { cwd, shell: true, windowsHide: true });
      this.activeChild = child;

      const appendOutput = (chunk) => {
        if (combined.length >= MAX_COMMAND_OUTPUT_CHARS) {
          outputTruncated = true;
          return;
        }
        const remaining = MAX_COMMAND_OUTPUT_CHARS - combined.length;
        if (chunk.length > remaining) {
          combined += chunk.slice(0, remaining);
          outputTruncated = true;
        } else {
          combined += chunk;
        }
      };

      const done = (code, extra = "") => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (this.activeChild === child) this.activeChild = null;
        const cancelled = !isStillActive();
        const finalOut = outputTruncated
          ? `${combined.trim()}\n...[output vượt quá ${MAX_COMMAND_OUTPUT_CHARS} ký tự đã được cắt bớt]`
          : combined.trim();
        resolve({
          code: typeof code === "number" ? code : cancelled ? -1 : 1,
          output: [finalOut, extra.trim()].filter(Boolean).join("\n"),
          timedOut,
          cancelled
        });
      };

      const timer = setTimeout(() => {
        timedOut = true;
        this.killActiveCommand();
        this.emitLog("terminal", "stderr", `[Timeout sau ${COMMAND_TIMEOUT_MS / 1000}s]`);
      }, COMMAND_TIMEOUT_MS);

      child.stdout?.on("data", (d) => {
        const t = d.toString("utf8");
        appendOutput(t);
        this.emitLog("terminal", "stdout", t, { toolId });
      });
      child.stderr?.on("data", (d) => {
        const t = d.toString("utf8");
        appendOutput(t);
        this.emitLog("terminal", "stderr", t, { toolId });
      });
      child.on("error", (err) => {
        this.emitLog("terminal", "stderr", err?.message || String(err));
        done(1, err?.message || String(err));
      });
      child.on("close", (code) => {
        const exitCode = typeof code === "number" ? code : 1;
        this.emitLog("terminal", exitCode === 0 ? "success" : "error", `[Exit code: ${exitCode}]`);
        done(exitCode);
      });
    });
  }
}
