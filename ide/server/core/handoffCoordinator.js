import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const MAX_DIFF_CHARS = 12_000;
const MAX_AGY_OUTPUT_CHARS = 60_000;

export const HANDOFF_STEP2_PROMPT =
  "Đọc HANDOFF.md, chỉ mở đúng các file và khoảng dòng được nêu (không quét lại repo), sửa gộp song song rồi chạy đúng lệnh test trong mục 4. Trả lời kết quả ngắn gọn bằng tiếng Việt (tối đa 5 dòng).";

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
      step2Prompt: HANDOFF_STEP2_PROMPT
    };
  }

  emitStatus() {
    this.broadcastUi({ type: "HANDOFF_STATUS", status: this.getStatus() });
  }

  buildStep1Prompt(task, ws) {
    return [
      `[HANDOFF MODE — STEP 1: READ & PLAN ONLY]`,
      `Task: ${task}`,
      ``,
      `Rules:`,
      `- DO NOT modify any source code files. Only create/update \`HANDOFF.md\` in the workspace root (${ws}).`,
      `- Survey the relevant files/symbols first, then write a concise, high-signal English plan to \`HANDOFF.md\` with:`,
      `  1. ## 1. Goal (1-2 bullets)`,
      `  2. ## 2. Target Files, Line Ranges & Symbols (exact file + lines + function/variable)`,
      `  3. ## 3. Exact Changes & Edge Cases (enough so Antigravity does NOT need to re-scan the repo)`,
      `  4. ## 4. Test / Verify Command (exact command)`,
      `  5. ## 5. Review & Notes (leave placeholder for Step 3)`,
      `- After writing \`HANDOFF.md\`, reply briefly in Vietnamese (<=5 lines) summarizing the plan so the user can hand it off to Antigravity.`
    ].join("\n");
  }

  buildStep3Prompt() {
    const ws = this.getWorkspaceDir();
    const diffSection = getGitDiffSummary(ws);
    return [
      `[HANDOFF MODE — STEP 3: CROSS-REVIEW ONLY]`,
      `Rules:`,
      `- DO NOT modify source code files.`,
      `- Read \`HANDOFF.md\` and inspect the modified files (plus git diff below if present) for bugs, edge cases, security issues, or missed steps.`,
      `- Append concise English review bullets to section \`## 5. Review & Notes\` of \`HANDOFF.md\`.`,
      `- Reply briefly in Vietnamese (<=6 lines) with your verdict (OK or list of issues to fix).`,
      diffSection ? `\n${diffSection}` : ""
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

    await this.startGeminiTask({
      displayText: `[Handoff · Bước 1 — Lập kế hoạch HANDOFF.md]\n${cleanTask}`,
      promptText: this.buildStep1Prompt(cleanTask, ws),
      mode: "plan"
    });
    return this.getStatus();
  }

  async startStep3Review() {
    this.phase = "reviewing";
    this.lastError = "";
    this.emitStatus();
    this.addLog("info", "[Handoff] Step 3 (Gemini web review) started.");

    await this.startGeminiTask({
      displayText: "[Handoff · Bước 3 — Review chéo & cập nhật mục 5 HANDOFF.md]",
      promptText: this.buildStep3Prompt(),
      mode: "plan"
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

  runAntigravity({ autoReview = true } = {}) {
    if (this.agyProc) {
      return { ok: false, error: "Antigravity CLI đang chạy rồi.", status: this.getStatus() };
    }
    const agyExe = detectAgyCli();
    const ws = this.getWorkspaceDir();
    if (!agyExe) {
      this.phase = "waiting_antigravity";
      this.emitStatus();
      this.broadcastUi(
        {
          type: "AGENT_MESSAGE",
          text:
            `### [Handoff · Bước 2 — Chuyển sang Antigravity IDE]\n` +
            `Máy hiện chưa có \`agy\` CLI trong \`PATH\`, nên hãy mở **Antigravity IDE** (chat mới) và dán đúng câu này:\n\n` +
            "```text\n" +
            HANDOFF_STEP2_PROMPT +
            "\n```\n\n" +
            `Sửa xong bấm nút **Bước 3: Review (Gemini web)** ngay trên thanh Handoff để tự động review và trả kết quả về khung chat này.`
        },
        { store: true }
      );
      return { ok: true, needManual: true, prompt: HANDOFF_STEP2_PROMPT, status: this.getStatus() };
    }

    this.phase = "running_antigravity";
    this.agyOutput = "";
    this.agyStartedAt = Date.now();
    this.lastError = "";
    this.emitStatus();
    this.broadcastUi(
      { type: "USER_MESSAGE", text: `[Handoff · Bước 2 — Chạy Antigravity CLI]\n${HANDOFF_STEP2_PROMPT}` },
      { store: true }
    );

    const proc = spawn(agyExe, [HANDOFF_STEP2_PROMPT], {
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
