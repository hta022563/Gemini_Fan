import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const MAX_DIFF_CHARS = 12_000;
const MAX_AGY_OUTPUT_CHARS = 60_000;

export const HANDOFF_STEP2_PROMPT =
  "Read HANDOFF.md, open only the listed files and line ranges (do not re-scan the repo), apply the edits in parallel, run only the fast single-shot verify/typecheck command in section 4 (skip slow full builds like `npm run build` and never run watch mode), and report the results.";

export const HANDOFF_STEP4_PROMPT =
  "Address section 5 in HANDOFF.md and re-run only the fast single-shot verify/typecheck command in section 4 (skip `npm run build` and watch mode).";

export function detectAgyCli() {
  const names = process.platform === "win32" ? ["agy.cmd", "agy.exe", "agy", "antigravity.cmd", "antigravity"] : ["agy", "antigravity"];
  for (const name of names) {
    try {
      const cmd = process.platform === "win32" ? "where" : "which";
      const res = spawnSync(cmd, [name], { encoding: "utf8", timeout: 2500, windowsHide: true });
      if (res.status === 0 && res.stdout && res.stdout.trim()) {
        return res.stdout.trim().split(/\r?\n/)[0].trim();
      }
    } catch {
      // ignore probe failure
    }
  }
  return null;
}

export function getGitDiffSummary(workspaceDir) {
  try {
    const stat = spawnSync("git", ["diff", "--stat"], {
      cwd: workspaceDir,
      encoding: "utf8",
      timeout: 4000,
      windowsHide: true
    });
    const diff = spawnSync("git", ["diff"], {
      cwd: workspaceDir,
      encoding: "utf8",
      timeout: 6000,
      windowsHide: true
    });
    if (stat.status !== 0 && diff.status !== 0) return "";
    const parts = [];
    if (stat.stdout?.trim()) parts.push("### git diff --stat\n```\n" + stat.stdout.trim().slice(0, 2000) + "\n```");
    if (diff.stdout?.trim()) parts.push("### git diff (truncated)\n```diff\n" + diff.stdout.trim().slice(0, MAX_DIFF_CHARS) + "\n```");
    return parts.join("\n\n");
  } catch {
    return "";
  }
}

export class HandoffCoordinator {
  constructor({ getWorkspaceDir, broadcastUi, startGeminiTask, addLog }) {
    this.getWorkspaceDir = getWorkspaceDir;
    this.broadcastUi = broadcastUi;
    this.startGeminiTask = startGeminiTask;
    this.addLog = addLog || (() => {});
    this.phase = "idle"; // idle | planning | waiting_antigravity | running_antigravity | reviewing | done | error
    this.lastTask = "";
    this.lastError = "";
    this.agyProc = null;
    this.agyOutput = "";
    this.agyStartedAt = 0;
  }

  getHandoffPath(ws = this.getWorkspaceDir()) {
    return path.join(ws, "HANDOFF.md");
  }

  getStatus() {
    const ws = this.getWorkspaceDir();
    const handoffPath = this.getHandoffPath(ws);
    let exists = false;
    let mtime = 0;
    let sizeBytes = 0;
    let preview = "";
    try {
      if (fs.existsSync(handoffPath)) {
        const st = fs.statSync(handoffPath);
        exists = true;
        mtime = st.mtimeMs;
        sizeBytes = st.size;
        preview = fs.readFileSync(handoffPath, "utf8").slice(0, 20000);
      }
    } catch {
      // ignore stat/read errors
    }
    const agyExe = detectAgyCli();
    return {
      phase: this.phase,
      workspaceDir: ws,
      handoffPath,
      handoffExists: exists,
      handoffMtime: mtime,
      handoffSizeBytes: sizeBytes,
      handoffPreview: preview,
      agyInstalled: Boolean(agyExe),
      agyExe,
      agyRunning: Boolean(this.agyProc),
      lastTask: this.lastTask,
      lastError: this.lastError,
      step2Prompt: HANDOFF_STEP2_PROMPT,
      step4Prompt: HANDOFF_STEP4_PROMPT
    };
  }

  emitStatus() {
    this.broadcastUi({ type: "HANDOFF_STATUS", status: this.getStatus() });
  }

  buildStep1Prompt(task, ws) {
    const handoffFile = path.join(ws, "HANDOFF.md");
    return [
      `@Gemini_Fan survey ${ws} for: ${task}.`,
      `Write a detailed English plan to ${handoffFile} via write_file (overwrite=True) with:`,
      `1) Goal`,
      `2) Exact files + line ranges + function/symbol names`,
      `3) Exact code changes & edge cases (enough so the coder does NOT need to re-search the repo)`,
      `4) Exact fast verify command (single-shot typecheck or targeted test only; do NOT include slow full builds like \`npm run build\` or watch-mode commands unless explicitly requested)`,
      `Reply to me in Vietnamese.`
    ].join("\n");
  }

  buildStep3Prompt() {
    const ws = this.getWorkspaceDir();
    const handoffFile = path.join(ws, "HANDOFF.md");
    return [
      `@Gemini_Fan read ${handoffFile} and review the edited files for bugs/edge cases. Append your review notes to section 5 of HANDOFF.md.`,
      `Reply to me in Vietnamese.`
    ].join("\n");
  }

  async startStep1(task) {
    const cleanTask = String(task || "").trim();
    if (!cleanTask) throw new Error("Hãy nhập mô tả task trước khi chạy Handoff Bước 1.");
    const ws = this.getWorkspaceDir();
    this.phase = "planning";
    this.lastTask = cleanTask;
    this.lastError = "";
    this.emitStatus();
    this.addLog("info", `[Handoff] Step 1 (Gemini web plan) started: ${cleanTask.slice(0, 80)}`);

    const promptText = this.buildStep1Prompt(cleanTask, ws);
    await this.startGeminiTask({
      displayText: `[Handoff · Bước 1 — Plan (@Gemini_Fan)]\n${cleanTask}`,
      promptText,
      mode: "plan",
      rawPrompt: true
    });
    return this.getStatus();
  }

  async startStep3Review() {
    this.phase = "reviewing";
    this.lastError = "";
    this.emitStatus();
    this.addLog("info", "[Handoff] Step 3 (Gemini web review) started.");

    const promptText = this.buildStep3Prompt();
    await this.startGeminiTask({
      displayText: "[Handoff · Bước 3 — Review (@Gemini_Fan)]",
      promptText,
      mode: "plan",
      rawPrompt: true
    });
    return this.getStatus();
  }

  onGeminiError(errMsg) {
    if (this.phase === "planning" || this.phase === "reviewing") {
      this.phase = "error";
      this.lastError = String(errMsg || "Gemini web error");
      this.emitStatus();
    }
  }

  onGeminiComplete() {
    if (this.phase === "planning") {
      this.phase = "waiting_antigravity";
      this.emitStatus();
    } else if (this.phase === "reviewing") {
      this.phase = "done";
      this.emitStatus();
    }
  }

  runAntigravity({ autoReview = true, step4 = false } = {}) {
    if (this.agyProc) {
      return { ok: false, error: "Antigravity CLI đang chạy rồi.", status: this.getStatus() };
    }
    const promptToRun = step4 ? HANDOFF_STEP4_PROMPT : HANDOFF_STEP2_PROMPT;
    const stepLabel = step4 ? "Bước 4 — Sửa theo mục 5 HANDOFF.md" : "Bước 2 — Chuyển sang Antigravity IDE";
    const agyExe = detectAgyCli();
    const ws = this.getWorkspaceDir();
    if (!agyExe) {
      this.phase = "waiting_antigravity";
      this.emitStatus();
      this.broadcastUi(
        {
          type: "AGENT_MESSAGE",
          text:
            `### [Handoff · ${stepLabel}]\n` +
            `Máy hiện chưa có \`agy\` CLI trong \`PATH\`, hãy mở **Antigravity** (${step4 ? "chat hiện tại" : "chat mới hoặc `/compact`"}) và dán:\n\n` +
            "```text\n" +
            promptToRun +
            "\n```"
        },
        { store: true }
      );
      return { ok: true, needManual: true, prompt: promptToRun, status: this.getStatus() };
    }

    this.phase = "running_antigravity";
    this.agyOutput = "";
    this.agyStartedAt = Date.now();
    this.lastError = "";
    this.emitStatus();
    this.broadcastUi(
      { type: "USER_MESSAGE", text: `[Handoff · ${stepLabel}]\n${promptToRun}` },
      { store: true }
    );

    const proc = spawn(agyExe, [promptToRun], {
      cwd: ws,
      shell: process.platform === "win32",
      windowsHide: true,
      env: { ...process.env }
    });
    this.agyProc = proc;
    this.emitStatus();

    const appendOut = (chunk) => {
      if (this.agyOutput.length >= MAX_AGY_OUTPUT_CHARS) return;
      this.agyOutput += String(chunk || "");
      if (this.agyOutput.length > MAX_AGY_OUTPUT_CHARS) {
        this.agyOutput = this.agyOutput.slice(0, MAX_AGY_OUTPUT_CHARS) + "\n... [output truncated]";
      }
    };

    proc.stdout?.on("data", appendOut);
    proc.stderr?.on("data", appendOut);

    proc.on("error", (err) => {
      this.agyProc = null;
      this.phase = "error";
      this.lastError = err?.message || String(err);
      this.broadcastUi(
        { type: "AGENT_MESSAGE", text: `### [Handoff · Bước 2 — Lỗi Antigravity CLI]\n\`\`\`\n${this.lastError}\n\`\`\`` },
        { store: true }
      );
      this.emitStatus();
    });

    proc.on("close", (code) => {
      this.agyProc = null;
      const elapsedSec = ((Date.now() - this.agyStartedAt) / 1000).toFixed(1);
      const summary = this.agyOutput.trim() || "(không có output)";
      this.broadcastUi(
        {
          type: "AGENT_MESSAGE",
          text:
            `### [Handoff · Bước 2 — Antigravity CLI hoàn tất (exit ${code}, ${elapsedSec}s)]\n` +
            "```text\n" +
            summary.slice(-6000) +
            "\n```"
        },
        { store: true }
      );
      if (code === 0 && autoReview) {
        this.startStep3Review().catch((err) => {
          this.phase = "error";
          this.lastError = err?.message || String(err);
          this.emitStatus();
        });
      } else {
        this.phase = code === 0 ? "waiting_antigravity" : "error";
        this.emitStatus();
      }
    });

    return { ok: true, needManual: false, status: this.getStatus() };
  }

  stopAntigravity() {
    if (!this.agyProc) return false;
    const pid = this.agyProc.pid;
    try {
      if (process.platform === "win32" && pid) {
        spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true });
      } else {
        this.agyProc.kill("SIGTERM");
      }
    } catch {
      // ignore
    }
    this.agyProc = null;
    this.phase = "waiting_antigravity";
    this.emitStatus();
    return true;
  }
}
