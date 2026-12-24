import fs from "node:fs";
import path from "node:path";
import {
  ARTIFACT_FILE_MAP,
  IGNORED_DIRS,
  parseToolCalls,
  stripToolCallsFromProse,
  summarizeToolArgs,
  readTextFileSafe,
  truncateText
} from "./tools.js";
import { isProtectedEnvFile, normalizeRelPath, safePath, scrubSecrets } from "./security.js";
import { generateRepoMap } from "./repoMap.js";
import { extractUserFeedbackLesson, trainWorkspaceProfile } from "./selfLearning.js";
import {
  ANTIGRAVITY_KNOWLEDGE_BASE,
  formatRetrievedKnowledge,
  retrieveKnowledgeCards
} from "./knowledgeBase.js";
import {
  extractUrlsFromPrompt,
  fetchUrlContext,
  summarizeDataFile
} from "./contextExtractors.js";
import {
  ANTIGRAVITY_SURFACE_PROTOCOL,
  runDeepWorkspaceAudit,
  selectActivePlaybooks,
  selectGoldenAgentExemplar,
  verifyTouchedFilesLocally
} from "./agentPlaybooks.js";
import {
  buildParentContextDigest,
  compactToolOutput,
  estimateTokens,
  normalizePromptWhitespace
} from "./tokenOptimizer.js";

const MAX_STEPS_PER_STAGE = 40;
const MAX_FIX_CYCLES = 3;
const MAX_AUTO_CONTINUE = 10;
const MAX_AUTO_RETRIES = 2;
const SERVER_SILENCE_WATCHDOG_MS = 6 * 60_000; // 6 phút im lặng hoàn toàn -> tự phục hồi
const MAX_LEARNED_LESSONS = 25;
const MAX_PARALLEL_WORKERS = 5;
const MAX_CHILD_STEPS = 6;
const ATTACHMENT_CHAR_LIMIT = 10_000;

const DEFAULT_RULES_MD = `# Quy tắc Dự án (Project Rules)

- Viết mã nguồn đầy đủ, sạch sẽ; KHÔNG dùng comment cắt bớt kiểu \`// ... existing code\`.
- Ưu tiên \`<replace_in_file>\` để sửa từng đoạn chính xác trên tệp dài.
- Không để đường dẫn tài nguyên bị thiếu trong JSON/HTML/JS; ảnh sprite PNG phải có kênh Alpha trong suốt.
- Luôn kiểm tra cú pháp và kiểm chứng kết quả bằng công cụ trước khi kết luận.
`;

const ENV_SHELL_HINT =
  process.platform === "win32"
    ? "Môi trường máy cục bộ: **Windows (`cmd.exe`)** — KHÔNG dùng lệnh Linux/POSIX (`ls`, `cat`, `grep`, `head`, `tail`, `rm -rf`, `touch`, `cp`); dùng `dir`, `type`, `findstr`, `node`, `npm` hoặc ưu tiên công cụ tích hợp `<list_dir>`, `<read_file>`, `<search_files>`, `<file_ops>`."
    : `Môi trường máy cục bộ: **${process.platform} (sh)** — ưu tiên công cụ tích hợp \`<list_dir>\`, \`<read_file>\`, \`<search_files>\`, \`<file_ops>\` cho thao tác tệp.`;

export const BASE_TOOLS_SPEC = `Bạn là **Antigravity Coding Agent** vận hành theo kiến trúc **BỘ NÃO CHÍNH (Gemini Web) + CÁNH TAY CỤC BỘ SIÊU TỐC (Local IDE Engine)**:
- **Vai trò của bạn (Gemini Web = Bộ Não Suy Luận Chính)**: suy luận sâu, phân tích nguyên nhân gốc, tổng hợp liên tệp chính xác, lập kiến trúc rõ ràng và đưa ra lệnh công cụ tối ưu.
- **Cánh tay cục bộ**: thực thi song song siêu nhanh các lệnh đọc tệp/tìm kiếm/tổng hợp cấu trúc/ghi đĩa & kiểm chứng cú pháp rồi trả dữ liệu tinh gọn về cho bạn suy luận tiếp.
${ENV_SHELL_HINT}

Xuất các thẻ XML bên trong khối \`\`\`xml ... \`\`\` theo ĐÚNG 16 công cụ:
1. \`<list_dir path="." depth="2" />\`
2. \`<search_files query="..." path="." regex="false" />\`
3. \`<read_file path="..." start="1" end="250" />\` (hoặc \`<analyze_file path="..." start="1" end="250" />\` — đọc mã kèm bản đồ Outline toàn tệp & kiểm tra cú pháp)
4. \`<read_many_files paths="a.js,b.css,c.html" max_lines="160" />\` (đọc song song tối đa 8 tệp cực nhanh trong ~5ms kèm bảng tổng hợp cấu trúc & symbols để bạn tổng hợp ngay trong 1 lượt!)
5. \`<write_file path="...">...</write_file>\`
6. \`<replace_in_file path="..."><<<<<<< SEARCH\\n...\\n=======\\n...\\n>>>>>>> REPLACE</replace_in_file>\`
7. \`<file_ops action="delete|move|mkdir" path="..." dest="..." />\`
8. \`<run_command background="false">...</run_command>\`
9. \`<update_artifact type="task|plan|bug_report|perf_report|walkthrough" title="...">...</update_artifact>\`
10. \`<inspect_runtime entry="index.html" duration_ms="2500" />\`
11. \`<audit_assets grid_sizes="64,128,160" path="." />\`
12. \`<update_focus>Đang kiểm tra luồng gửi prompt</update_focus>\` (cập nhật trạng thái ngắn 3-8 từ trên thanh tiến độ — luôn gộp chung trong khối XML với công cụ khác, không tốn thêm lượt!)
13. \`<update_steps>[{"title":"Đọc cấu trúc dự án","status":"done"},{"title":"Sửa mã nguồn","status":"in_progress"},{"title":"Kiểm chứng","status":"pending"}]</update_steps>\` (checklist trực tiếp 3-8 bước: \`pending|in_progress|done|failed|skipped\`, dùng cho tác vụ nhiều bước)
14. \`<ask_question question="Bạn muốn chọn hướng nào?">(Đề xuất) Phương án A | Phương án B</ask_question>\` (chỉ dùng khi yêu cầu thật sự mơ hồ cần người dùng chọn; không hỏi cho việc hiển nhiên)
15. \`<learn_lesson category="bug|pattern|env|style">Bài học ngắn gọn rút ra cho dự án này...</learn_lesson>\` (tự ghi nhớ 1 quy tắc/kinh nghiệm quan trọng sau khi xử lý lỗi khó hoặc phát hiện quy ước dự án — chỉ gọi khi thật sự giá trị)
16. \`<spawn_workers>[{"name":"ui","role":"ui","files":["style.css"],"task":"Viết hoàn chỉnh style.css"},{"name":"engine","role":"coder","files":["src/core/engine.js"],"task":"Viết engine 60FPS"}]</spawn_workers>\` (tạo tối đa **5 Sub-Agent chuyên trách chạy song song** — \`role: researcher|ui|backend|coder|tester|fixer\` — trên các tab Gemini Web độc lập; **ƯU TIÊN DÙNG NGAY** khi cần tạo/sửa từ 2 tệp độc lập trở lên hoặc khảo sát nhiều khu vực để tăng tốc gấp 2-4 lần!)

PHONG CÁCH & KỶ LUẬT LÀM VIỆC NHƯ ANTIGRAVITY:
1. **Minh bạch tiến độ trực tiếp**: Khi tác vụ cần 3+ bước, gộp \`<update_focus>\` và \`<update_steps>\` ngay cùng lệnh đầu tiên của mỗi giai đoạn; đánh dấu mọi bước \`done\` trước khi trả lời cuối.
2. **Đọc thực tế trước khi sửa**: Luôn dùng \`<list_dir>\` / \`<search_files>\` / \`<read_file>\` xem code thật trước khi chỉnh sửa; gộp nhiều lệnh đọc độc lập trong 1 khối \`\`\`xml ... \`\`\` để tiết kiệm lượt.
3. **Ghi thật xuống máy tính**: Khi tạo hoặc sửa code, BẮT BUỘC dùng \`<write_file>\` hoặc \`<replace_in_file>\` (không bao giờ chỉ in code ra Markdown rồi bảo người dùng tự copy). Không dùng comment rút gọn \`// ... existing code\`.
4. **Tự kiểm chứng & tự sửa**: Sau khi sửa/tạo mã nguồn, kiểm chứng bằng \`<run_command>\` / \`<inspect_runtime />\` / \`<audit_assets />\`. Nếu công cụ báo lỗi, đọc kỹ nguyên nhân và tự sửa ngay ở bước kế tiếp.
5. **Dừng chờ công cụ & báo cáo trung thực**: Khi xuất khối \`\`\`xml ... \`\`\`, dừng lại chờ kết quả trả về — không tự bịa kết quả chạy lệnh. Câu trả lời cuối ngắn gọn, cùng ngôn ngữ với người dùng, nêu rõ tệp đã đổi và phạm vi đã kiểm chứng.
6. **An toàn**: Chỉ thao tác đường dẫn tương đối trong workspace; không đọc/sửa bí mật trong \`.env\`.

${ANTIGRAVITY_SURFACE_PROTOCOL}`;

const ROLE_PERSONAS = {
  direct: {
    label: "Direct Agent",
    instruction:
      "Vai trò: FULL-STACK CODING AGENT. Tự lập kế hoạch, đọc/sửa code, kiểm tra và chạy lệnh cho tới khi hoàn thành yêu cầu."
  },
  planner: {
    label: "Planner",
    instruction:
      "Vai trò: ARCHITECT & PLANNER. Phân tích dự án và tạo `implementation_plan.md` + `task.md` bằng `<update_artifact>`. Chưa sửa code sản phẩm cho tới khi người dùng duyệt."
  },
  coder: {
    label: "Coder Sub-Agent",
    instruction:
      "Vai trò: CODER SUB-AGENT (1/4). Lập `task.md`, `implementation_plan.md` và triển khai mã nguồn/dữ liệu. Khi xong, kết luận ngắn gọn (không gọi thêm công cụ) để bàn giao sang Tester."
  },
  tester: {
    label: "Tester Sub-Agent",
    instruction:
      "Vai trò: TESTER SUB-AGENT (2/4). Chạy `<inspect_runtime />`, `<audit_assets />` hoặc `<run_command />`, đối chiếu yêu cầu và BẮT BUỘC xuất `<update_artifact type=\"bug_report\">` ghi rõ `STATUS: PASS` hoặc `STATUS: FAIL`."
  },
  fixer: {
    label: "Bug-Fixer Sub-Agent",
    instruction:
      "Vai trò: BUG-FIXER SUB-AGENT (3/4). Đọc kỹ `bug_report.md`, sửa dứt điểm lỗi bằng `<replace_in_file>` hoặc `<write_file>` rồi kết luận để bàn giao lại cho Tester kiểm chứng."
  },
  perf: {
    label: "Performance Sub-Agent",
    instruction:
      "Vai trò: PERFORMANCE SUB-AGENT (4/4). Kiểm tra FPS, rò rỉ bộ nhớ vòng lặp render/update, dung lượng JSON/PNG/JS, tối ưu nếu cần và BẮT BUỘC xuất `<update_artifact type=\"perf_report\">`."
  }
};

export class ProjectMemoryStore {
  constructor(getWorkspaceDir) {
    this.getWorkspaceDir = getWorkspaceDir;
  }

  _metaDir() {
    const dir = path.join(this.getWorkspaceDir(), ".gemini-ide");
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  ensureInitialized() {
    const dir = this._metaDir();
    const rulesPath = path.join(dir, "rules.md");
    const memPath = path.join(dir, "memory.json");
    if (!fs.existsSync(rulesPath)) fs.writeFileSync(rulesPath, DEFAULT_RULES_MD, "utf8");
    if (!fs.existsSync(memPath)) {
      fs.writeFileSync(
        memPath,
        JSON.stringify(
          {
            projectName: path.basename(this.getWorkspaceDir()),
            architectureSummary: "",
            recentTasks: [],
            touchedFiles: [],
            lessons: [],
            stats: {
              totalRuns: 0,
              successRuns: 0,
              autoFixedErrors: 0,
              lessonsLearned: 0
            },
            updatedAt: Date.now()
          },
          null,
          2
        ),
        "utf8"
      );
    }
  }

  getRules() {
    this.ensureInitialized();
    return fs.readFileSync(path.join(this._metaDir(), "rules.md"), "utf8");
  }

  saveRules(content) {
    this.ensureInitialized();
    const next = String(content ?? "");
    fs.writeFileSync(path.join(this._metaDir(), "rules.md"), next, "utf8");
    return next;
  }

  getMemory() {
    this.ensureInitialized();
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(this._metaDir(), "memory.json"), "utf8"));
      return {
        projectName: path.basename(this.getWorkspaceDir()),
        architectureSummary: "",
        recentTasks: [],
        touchedFiles: [],
        lessons: [],
        stats: { totalRuns: 0, successRuns: 0, autoFixedErrors: 0, lessonsLearned: 0 },
        ...parsed,
        lessons: Array.isArray(parsed?.lessons) ? parsed.lessons : [],
        stats: {
          totalRuns: 0,
          successRuns: 0,
          autoFixedErrors: 0,
          lessonsLearned: 0,
          totalPromptTokens: 0,
          totalSavedTokens: 0,
          totalSteps: 0,
          ...(parsed?.stats || {})
        },
        analytics: {
          byModel: {},
          recentRuns: [],
          ...(parsed?.analytics || {})
        }
      };
    } catch {
      return {
        projectName: path.basename(this.getWorkspaceDir()),
        architectureSummary: "",
        recentTasks: [],
        touchedFiles: [],
        lessons: [],
        stats: { totalRuns: 0, successRuns: 0, autoFixedErrors: 0, lessonsLearned: 0 },
        updatedAt: Date.now()
      };
    }
  }

  saveMemory(patch) {
    this.ensureInitialized();
    const merged = { ...this.getMemory(), ...patch, updatedAt: Date.now() };
    fs.writeFileSync(path.join(this._metaDir(), "memory.json"), JSON.stringify(merged, null, 2), "utf8");
    return merged;
  }

  _tokenizeLesson(text) {
    return new Set(
      String(text || "")
        .toLowerCase()
        .normalize("NFC")
        .split(/[^a-z0-9_\u00c0-\u1ef9]+/i)
        .filter((w) => w.length >= 2)
    );
  }

  _jaccard(setA, setB) {
    if (!setA.size || !setB.size) return 0;
    let inter = 0;
    for (const w of setA) {
      if (setB.has(w)) inter++;
    }
    return inter / (setA.size + setB.size - inter);
  }

  learnLesson({ category = "pattern", lesson, source = "auto", boost = 1 } = {}) {
    const clean = String(lesson || "").replace(/\s+/g, " ").trim().slice(0, 260);
    if (clean.length < 8) return null;
    const validCat = ["bug", "pattern", "env", "style", "tool"].includes(String(category).toLowerCase())
      ? String(category).toLowerCase()
      : "pattern";

    const mem = this.getMemory();
    const lessons = [...(mem.lessons || [])];
    const cleanTokens = this._tokenizeLesson(clean);
    const now = Date.now();

    const existing = lessons.find((item) => {
      if (String(item.lesson || "").toLowerCase() === clean.toLowerCase()) return true;
      return this._jaccard(this._tokenizeLesson(item.lesson), cleanTokens) >= 0.72;
    });

    let resultItem;
    if (existing) {
      existing.hits = (existing.hits || 1) + 1;
      existing.confidence = Math.min(10, (existing.confidence || 1) + boost);
      if (source === "user") {
        existing.source = "user";
        existing.lesson = clean;
        existing.category = validCat;
      }
      existing.updatedAt = now;
      resultItem = existing;
    } else {
      resultItem = {
        id: `lsn_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        category: validCat,
        lesson: clean,
        source: ["auto", "agent", "user"].includes(source) ? source : "auto",
        confidence: source === "user" ? 5 : Math.max(1, boost),
        hits: 1,
        createdAt: now,
        updatedAt: now
      };
      lessons.unshift(resultItem);
      mem.stats.lessonsLearned = (mem.stats.lessonsLearned || 0) + 1;
    }

    // Xếp hạng và giới hạn tối đa MAX_LEARNED_LESSONS bài học giá trị nhất
    lessons.sort((a, b) => {
      const score = (x) =>
        (x.source === "user" ? 20 : x.source === "agent" ? 4 : 0) +
        (x.confidence || 1) * 2 +
        (x.hits || 1);
      return score(b) - score(a) || (b.updatedAt || 0) - (a.updatedAt || 0);
    });

    mem.lessons = lessons.slice(0, MAX_LEARNED_LESSONS);
    this.saveMemory(mem);
    return resultItem;
  }

  removeLesson(id) {
    const mem = this.getMemory();
    const before = mem.lessons.length;
    mem.lessons = mem.lessons.filter((l) => l.id !== id);
    if (mem.lessons.length !== before) {
      this.saveMemory(mem);
      return true;
    }
    return false;
  }

  recordLessonFromToolError(call, output) {
    const out = String(output || "");
    const name = call?.name || "";
    const relPath = call?.args?.path ? normalizeRelPath(call.args.path) : "";

    // 1. Lỗi lệnh POSIX trên Windows cmd.exe
    const winCmdMatch = out.match(/'([a-z0-9_.-]+)'\s+is not recognized as an internal or external command/i);
    if (name === "run_command" && winCmdMatch) {
      const badCmd = winCmdMatch[1].toLowerCase();
      return this.learnLesson({
        category: "env",
        source: "auto",
        lesson: `Môi trường Windows cmd.exe không có lệnh \`${badCmd}\`; hãy dùng công cụ XML (<list_dir>/<read_file>/<search_files>) hoặc lệnh Windows tương đương (dir/type/findstr).`
      });
    }

    // 2. Không tìm thấy khối SEARCH trong replace_in_file
    if (name === "replace_in_file" && /Không tìm thấy khối SEARCH/i.test(out)) {
      return this.learnLesson({
        category: "tool",
        source: "auto",
        lesson: relPath
          ? `Trước khi <replace_in_file path="${relPath}">, luôn đọc chính xác các dòng mục tiêu bằng <read_file> để khớp 100% khoảng trắng/thụt lề.`
          : "Luôn gọi <read_file> xem đúng nội dung trước khi dùng <replace_in_file>."
      });
    }

    // 3. Lỗi cú pháp khi ghi file
    if (["write_file", "replace_in_file"].includes(name) && /LỖI CÚ PHÁP/i.test(out)) {
      return this.learnLesson({
        category: "bug",
        source: "auto",
        lesson: relPath
          ? `Kiểm tra kỹ dấu ngoặc, dấu phẩy và cú pháp trong \`${relPath}\` trước khi lưu để tránh Syntax Guard chặn.`
          : "Kiểm tra kỹ cú pháp JS/JSON trước khi ghi tệp."
      });
    }

    // 4. Bị chặn viết lười (lazy truncation)
    if (name === "write_file" && /BỊ CHẶN.*rút gọn|lazy|existing code/i.test(out)) {
      return this.learnLesson({
        category: "style",
        source: "auto",
        lesson: "KHÔNG dùng comment cắt bớt kiểu `// ... existing code` trong <write_file>; dùng <replace_in_file> khi chỉ sửa một phần tệp dài."
      });
    }

    // 5. Thiếu module / package
    const modMatch = out.match(/Cannot find (?:module|package)\s+['"]([^'"]+)['"]/i);
    if (modMatch) {
      return this.learnLesson({
        category: "env",
        source: "auto",
        lesson: `Module/package \`${modMatch[1]}\` chưa tồn tại hoặc sai đường dẫn import — kiểm tra package.json và đường dẫn tương đối.`
      });
    }

    // 6. Lỗi runtime 404 hoặc console error từ inspect_runtime
    if (name === "inspect_runtime" && /(404|ReferenceError|TypeError|SyntaxError|Uncaught)/i.test(out)) {
      return this.learnLesson({
        category: "bug",
        source: "auto",
        lesson: "Kiểm tra lại đường dẫn tài nguyên và biến khởi tạo trong HTML/JS trước khi chạy Live Preview để tránh lỗi 404/Runtime."
      });
    }

    // 7. Lỗi tài nguyên ảnh từ audit_assets
    if (name === "audit_assets" && /(thiếu alpha|missing|không tồn tại|chưa có kênh alpha)/i.test(out)) {
      return this.learnLesson({
        category: "pattern",
        source: "auto",
        lesson: "Ảnh sprite PNG phải có kênh Alpha trong suốt và mọi đường dẫn ảnh trong JSON/HTML phải trỏ tới tệp tồn tại."
      });
    }

    return null;
  }

  trainProject() {
    const profile = trainWorkspaceProfile(this.getWorkspaceDir());
    const audit = runDeepWorkspaceAudit(this.getWorkspaceDir());
    const mem = this.getMemory();
    mem.profile = {
      stack: profile.stack,
      verifyCommands: profile.verifyCommands,
      conventions: profile.conventions,
      scannedFiles: profile.scannedFiles,
      totalFiles: profile.totalFiles,
      largeFiles: profile.largeFiles || [],
      dependencyEdges: profile.dependencyEdges || [],
      summary: profile.summary,
      readinessScore: audit.readinessScore,
      knowledgeBaseSize: ANTIGRAVITY_KNOWLEDGE_BASE.length,
      auditIssues: audit.issues,
      hotspots: audit.hotspots,
      trainedAt: profile.trainedAt
    };
    if (!mem.architectureSummary || mem.architectureSummary.startsWith("Stack:")) {
      mem.architectureSummary = profile.summary;
    }
    mem.stats.lastTrainedAt = profile.trainedAt;
    this.saveMemory(mem);

    let seededCount = 0;
    for (const seed of [...(profile.seedLessons || []), ...(audit.trainingLessons || [])]) {
      const saved = this.learnLesson({
        category: seed.category,
        lesson: seed.lesson,
        source: "auto",
        boost: 2
      });
      if (saved) seededCount++;
    }
    return { profile: mem.profile, audit, seededCount, memory: this.getMemory() };
  }

  reinforceLessons(lessonIds = [], delta = 0.5) {
    if (!Array.isArray(lessonIds) || lessonIds.length === 0) return;
    const idSet = new Set(lessonIds);
    const mem = this.getMemory();
    let changed = false;
    for (const l of mem.lessons || []) {
      if (idSet.has(l.id)) {
        l.confidence = Math.min(10, Number(((l.confidence || 1) + delta).toFixed(2)));
        l.updatedAt = Date.now();
        changed = true;
      }
    }
    if (changed) this.saveMemory(mem);
  }

  recordRunOutcome({ ok = true, hadErrors = false, task = "", intent = "general", steps = 0, durationMs = 0, model = "", promptTokens = 0, savedTokens = 0 } = {}) {
    const mem = this.getMemory();
    mem.stats.totalRuns = (mem.stats.totalRuns || 0) + 1;
    if (ok) mem.stats.successRuns = (mem.stats.successRuns || 0) + 1;
    if (ok && hadErrors) mem.stats.autoFixedErrors = (mem.stats.autoFixedErrors || 0) + 1;
    mem.stats.totalPromptTokens = (mem.stats.totalPromptTokens || 0) + Math.max(0, Math.round(promptTokens));
    mem.stats.totalSavedTokens = (mem.stats.totalSavedTokens || 0) + Math.max(0, Math.round(savedTokens));
    mem.stats.totalSteps = (mem.stats.totalSteps || 0) + Math.max(0, Math.round(steps));

    if (!mem.analytics) mem.analytics = { byModel: {}, recentRuns: [] };
    mem.analytics.recentRuns = [
      {
        ts: Date.now(),
        task: String(task || "").slice(0, 90),
        intent,
        steps,
        durationMs: Math.max(0, Math.round(durationMs)),
        model: String(model || "Gemini").slice(0, 40),
        ok: Boolean(ok),
        tokens: Math.max(0, Math.round(promptTokens))
      },
      ...(Array.isArray(mem.analytics.recentRuns) ? mem.analytics.recentRuns : [])
    ].slice(0, 12);

    return this.saveMemory(mem);
  }

  recordModelLatency(modelName, durationMs) {
    const ms = Math.max(0, Math.round(Number(durationMs) || 0));
    if (ms <= 0 || ms > 30 * 60_000) return;
    const key = String(modelName || "Gemini").trim().slice(0, 40) || "Gemini";
    const mem = this.getMemory();
    if (!mem.analytics) mem.analytics = { byModel: {}, recentRuns: [] };
    if (!mem.analytics.byModel) mem.analytics.byModel = {};
    const cur = mem.analytics.byModel[key] || { calls: 0, totalMs: 0, avgMs: 0 };
    cur.calls += 1;
    cur.totalMs += ms;
    cur.avgMs = Math.round(cur.totalMs / cur.calls);
    mem.analytics.byModel[key] = cur;
    this.saveMemory(mem);
  }

  resetAnalytics() {
    const mem = this.getMemory();
    mem.stats = {
      ...mem.stats,
      totalRuns: 0,
      successRuns: 0,
      autoFixedErrors: 0,
      totalPromptTokens: 0,
      totalSavedTokens: 0,
      totalSteps: 0
    };
    mem.analytics = { byModel: {}, recentRuns: [] };
    return this.saveMemory(mem);
  }

  selectRelevantLessons({ query = "", activeFile = "", limit = 6 } = {}) {
    const mem = this.getMemory();
    const lessons = mem.lessons || [];
    if (lessons.length === 0) return [];
    const queryTokens = this._tokenizeLesson(`${query} ${activeFile}`);
    const scored = lessons.map((l) => {
      const lTokens = this._tokenizeLesson(l.lesson);
      let overlap = 0;
      for (const w of queryTokens) {
        if (lTokens.has(w)) overlap += 2;
      }
      const base =
        (l.source === "user" ? 8 : l.source === "agent" ? 3 : 1) +
        Math.min(5, l.confidence || 1) +
        Math.min(4, l.hits || 1) * 0.5;
      return { item: l, score: base + overlap };
    });
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, limit).map((s) => s.item);
  }

  recordActivity({ taskSummary, touchedFiles = [] }) {
    const mem = this.getMemory();
    if (taskSummary) {
      mem.recentTasks = [
        { summary: String(taskSummary).slice(0, 220), ts: Date.now() },
        ...(mem.recentTasks || [])
      ].slice(0, 12);
    }
    if (touchedFiles.length > 0) {
      mem.touchedFiles = [...new Set([...touchedFiles, ...(mem.touchedFiles || [])])].slice(0, 30);
    }
    return this.saveMemory(mem);
  }

  formatBriefContext({ query = "", activeFile = "" } = {}) {
    const mem = this.getMemory();
    const lines = [`[Trí nhớ dự án: ${mem.projectName || path.basename(this.getWorkspaceDir())}]`];
    if (mem.profile?.summary) {
      lines.push(`- Hồ sơ đã tự train: ${mem.profile.summary}`);
      if (mem.profile.verifyCommands?.length) {
        lines.push(`- Lệnh kiểm chứng chuẩn: ${mem.profile.verifyCommands.join(" | ")}`);
      }
      if (mem.profile.largeFiles?.length) {
        lines.push(
          `- Tệp lớn cần đọc theo Outline: ${mem.profile.largeFiles
            .slice(0, 5)
            .map((f) => `${f.path}(${f.lines}L)`)
            .join(", ")}`
        );
      }
      if (mem.profile.dependencyEdges?.length) {
        lines.push(`- Sơ đồ phụ thuộc chính:\n  ${mem.profile.dependencyEdges.slice(0, 6).join("\n  ")}`);
      }
    } else if (mem.architectureSummary) {
      lines.push(`- Kiến trúc: ${mem.architectureSummary}`);
    }
    if (mem.touchedFiles?.length) lines.push(`- Tệp gần đây: ${mem.touchedFiles.slice(0, 12).join(", ")}`);
    if (mem.recentTasks?.length) {
      lines.push(
        `- Việc vừa hoàn tất:\n${mem.recentTasks
          .slice(0, 4)
          .map((t) => `  * ${t.summary}`)
          .join("\n")}`
      );
    }
    const relevantLessons = this.selectRelevantLessons({ query, activeFile, limit: 6 });
    if (relevantLessons.length > 0) {
      lines.push(
        `[BÀI HỌC ĐÃ TỰ HỌC CỦA DỰ ÁN — TUÂN THỦ ĐỂ TRÁNH LẶP LỖI]\n${relevantLessons
          .map((l) => `- [${l.category}] ${l.lesson}`)
          .join("\n")}`
      );
    }
    return lines.join("\n");
  }
}

export class AgentOrchestrator {
  constructor(deps) {
    this.getWorkspaceDir = deps.getWorkspaceDir;
    this.tools = deps.tools;
    this.checkpoints = deps.checkpoints;
    this.memory = deps.memory;
    this.sendToExtension = deps.sendToExtension;
    this.isExtensionConnected = deps.isExtensionConnected;
    this.broadcastUi = deps.broadcastUi;
    this.emitLog = deps.emitLog;
    this.nextId = deps.nextId;
    this.waitForQuestionAnswer = deps.waitForQuestionAnswer || null;
    this.spawnChildTab = deps.spawnChildTab || null;
    this.dispatchChildPrompt = deps.dispatchChildPrompt || null;
    this.getCurrentModelName = deps.getCurrentModelName || (() => "Gemini");

    this.mode = "direct"; // direct | pipeline
    this.permissionMode = "review"; // review | auto | turbo
    this.autopilot = false;
    this.smartModelRouting = false;
    this._lastRoutedModel = "";
    this.goalMode = false;
    this._goalVerifyNudged = false;
    this.includeRulesNext = true;
    this.injectMemoryNext = false;
    this._pendingInitialContext = null;

    this.turnCount = 0;
    this.handoffThreshold = 20;
    this.paceDelayMinMs = 80;
    this.paceDelayMaxMs = 180;
    this._repoMapCache = { dir: "", text: "", ts: 0 };
    this._repoMapDirty = true;

    this.subAgentRouting = {
      mode: "same_chat",
      chatIds: { coder: "", tester: "", fixer: "", perf: "" }
    };

    this.state = "idle"; // idle | waiting | generating | tools | approval | paused
    this.activeStage = "idle";
    this.goalMode = false;
    this.currentFocus = "";
    if (Array.isArray(this.liveSteps) && this.liveSteps.length > 0) {
      this.liveSteps = this.liveSteps.map((s) =>
        s.status === "in_progress" ? { ...s, status: "skipped" } : s
      );
    }
    this.step = 0;
    this.fixCycles = 0;
    this.runCounter = 0;
    this.activeRunId = 0;
    this.awaitingGemini = false;
    this.currentRequestId = null;
    this.originalUserTask = "";
    this.currentIntent = "general";
    this.currentFocus = "";
    this.liveSteps = [];
    this.touchedFilesInRun = new Set();
    this.createdDirsInRun = new Set();
    this._verifiedInRun = false;
    this._autoVerifiedLocalInRun = false;
    this._nudgedWriteInRun = false;
    this._nudgedToolAmnesiaInStage = false;
    this._taskUpdatedInRun = false;
    this._autoContinueCount = 0;
    this._lastUnfinishedCount = Infinity;
    this._autoRetryCount = 0;
    this._hadToolErrorsInRun = false;
    this._lastErrorSig = "";
    this._repeatErrorCount = 0;
    this._injectedLessonIds = [];
    this.activeWorkers = [];
    this.tokenStats = {
      lastPromptTokens: 0,
      totalPromptTokens: 0,
      savedTokens: 0
    };
    this._runStartedAt = 0;
    this._turnDispatchedAt = 0;
    this._runTokensStart = 0;
    this._runSavedStart = 0;

    this.paceTimer = null;
    this.retryTimer = null;
    this._activityWatchdogTimer = null;
    this._lastActivityAt = Date.now();
    this.chatSwitchResolver = null;
    this.pausedState = null; // Lưu nguyên trạng bước đang chạy để Resume
    this.lastDispatchedPrompt = null;
  }

  touchActivity() {
    this._lastActivityAt = Date.now();
  }

  _startActivityWatchdog(runId) {
    this._stopActivityWatchdog();
    this._lastActivityAt = Date.now();
    this._activityWatchdogTimer = setInterval(() => {
      if (!this.awaitingGemini || runId !== this.activeRunId || this.state === "paused" || this.state === "idle") {
        this._stopActivityWatchdog();
        return;
      }
      if (Date.now() - this._lastActivityAt >= SERVER_SILENCE_WATCHDOG_MS) {
        this._stopActivityWatchdog();
        this.handleWebError(
          "Server Watchdog: Không nhận được tín hiệu nào từ tab Gemini Web quá 6 phút (tab có thể bị ngủ hoặc treo).",
          { retryable: true }
        );
      }
    }, 15_000);
  }

  _stopActivityWatchdog() {
    if (this._activityWatchdogTimer) {
      clearInterval(this._activityWatchdogTimer);
      this._activityWatchdogTimer = null;
    }
  }

  getPaceDelayMs() {
    if (process.env.PACE_DELAY_MS !== undefined) {
      return Math.max(0, Number(process.env.PACE_DELAY_MS));
    }
    const min = Math.max(0, this.paceDelayMinMs);
    const max = Math.max(min, this.paceDelayMaxMs);
    return min + Math.floor(Math.random() * (max - min + 1));
  }

  getStatusSnapshot() {
    return {
      state: this.state,
      mode: this.mode,
      activeStage: this.activeStage,
      currentFocus: this.currentFocus,
      liveSteps: this.liveSteps,
      step: this.step,
      maxSteps: MAX_STEPS_PER_STAGE,
      fixCycles: this.fixCycles,
      maxFixCycles: MAX_FIX_CYCLES,
      turnCount: this.turnCount,
      handoffThreshold: this.handoffThreshold,
      paceDelayMinMs: this.paceDelayMinMs,
      paceDelayMaxMs: this.paceDelayMaxMs,
      busy: this.state !== "idle" && this.state !== "paused",
      paused: this.state === "paused",
      pauseReason: this.pausedState?.reason || "",
      permissionMode: this.permissionMode,
      autopilot: this.permissionMode === "turbo",
      smartModelRouting: this.smartModelRouting,
      goalMode: this.goalMode,
      includeRulesNext: this.includeRulesNext,
      subAgentRouting: this.subAgentRouting,
      tokenStats: { ...this.tokenStats },
      activeWorkers: this.activeWorkers.map((w) => ({ ...w }))
    };
  }

  broadcastState(extra = {}) {
    this.broadcastUi({ type: "AGENT_STATE", ...this.getStatusSnapshot(), ...extra });
  }

  setState(nextState, extra = {}) {
    this.state = nextState;
    this.broadcastState(extra);
  }

  setSettings(patch = {}) {
    if (typeof patch.permissionMode === "string" && ["review", "auto", "turbo"].includes(patch.permissionMode)) {
      this.permissionMode = patch.permissionMode;
      this.autopilot = this.permissionMode === "turbo";
    } else if (typeof patch.autopilot === "boolean") {
      this.autopilot = patch.autopilot;
      this.permissionMode = patch.autopilot ? "turbo" : "review";
    }
    if (typeof patch.mode === "string" && ["direct", "planning", "pipeline"].includes(patch.mode)) {
      this.mode = patch.mode;
    }
    if (typeof patch.includeRulesNext === "boolean") this.includeRulesNext = patch.includeRulesNext;
    if (typeof patch.smartModelRouting === "boolean") {
      this.smartModelRouting = patch.smartModelRouting;
      if (!this.smartModelRouting) this._lastRoutedModel = "";
    }
    if (Number.isFinite(Number(patch.handoffThreshold)) && Number(patch.handoffThreshold) >= 2) {
      this.handoffThreshold = Math.min(100, Math.round(Number(patch.handoffThreshold)));
    }
    if (Number.isFinite(Number(patch.paceDelayMinMs)) && Number(patch.paceDelayMinMs) >= 0) {
      this.paceDelayMinMs = Number(patch.paceDelayMinMs);
    }
    if (Number.isFinite(Number(patch.paceDelayMaxMs)) && Number(patch.paceDelayMaxMs) >= 0) {
      this.paceDelayMaxMs = Math.max(this.paceDelayMinMs, Number(patch.paceDelayMaxMs));
    }
    if (patch.subAgentRouting && typeof patch.subAgentRouting === "object") {
      if (["same_chat", "multi_chat"].includes(patch.subAgentRouting.mode)) {
        this.subAgentRouting.mode = patch.subAgentRouting.mode;
      }
      if (patch.subAgentRouting.chatIds && typeof patch.subAgentRouting.chatIds === "object") {
        this.subAgentRouting.chatIds = {
          ...this.subAgentRouting.chatIds,
          ...patch.subAgentRouting.chatIds
        };
      }
    }
    this.broadcastState();
  }

  onChatSwitched({ isNew }) {
    if (isNew) this.turnCount = 0;
    this.includeRulesNext = true;
    this.injectMemoryNext = true;
    this._repoMapDirty = true;
    this.broadcastState();
    if (this.chatSwitchResolver) {
      const resolve = this.chatSwitchResolver;
      this.chatSwitchResolver = null;
      resolve(true);
    }
  }

  parseSlashWorkflow(rawText) {
    const trimmed = String(rawText ?? "").trim();
    const m = trimmed.match(/^\/(pipeline|plan|test|fix|perf|audit|handoff|compact|learn|train|parallel|goal|prewarm)(?:\s+([\s\S]*))?$/i);
    if (!m) return { workflow: null, task: trimmed };
    return { workflow: m[1].toLowerCase(), task: (m[2] || "").trim() };
  }

  async performContextHandoff(reason = "Đạt ngưỡng số lượt chat") {
    if (!this.isExtensionConnected()) return false;

    this.memory.recordActivity({
      taskSummary: `[Auto-Handoff] ${this.originalUserTask || "Chuyển ngữ cảnh sang chat mới"}`,
      touchedFiles: [...this.touchedFilesInRun]
    });
    this.broadcastUi({ type: "MEMORY_UPDATED", memory: this.memory.getMemory() });

    this.emitLog("bridge", "warn", `🔄 Auto-Context Handoff (${reason}) — đang mở Chat mới trên Gemini Web...`);
    this.broadcastUi(
      {
        type: "NOTE",
        text: `🔄 Auto-Context Handoff (${reason}): Đang nén memory.json + task.md và mở Chat mới...`,
        ts: Date.now()
      },
      { store: true }
    );

    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (this.chatSwitchResolver === resolve) this.chatSwitchResolver = null;
        resolve(false);
      }, 3000);
      this.chatSwitchResolver = (ok) => {
        clearTimeout(timer);
        resolve(ok);
      };
      this.sendToExtension({ type: "NEW_CHAT" });
    });

    this.turnCount = 0;
    this.includeRulesNext = true;
    this.injectMemoryNext = true;
    this.broadcastState();
    return true;
  }

  _readTaskArtifactBrief() {
    const taskPath = path.join(this.getWorkspaceDir(), ".gemini-ide", "artifacts", ARTIFACT_FILE_MAP.task);
    if (!fs.existsSync(taskPath)) return "";
    try {
      return truncateText(fs.readFileSync(taskPath, "utf8"), 2500);
    } catch {
      return "";
    }
  }

  _getUnfinishedPlanItems() {
    // 1. Ưu tiên liveSteps từ <update_steps> trong phiên hiện tại
    if (Array.isArray(this.liveSteps) && this.liveSteps.length > 0) {
      const done = this.liveSteps.filter((s) => s.status === "done" || s.status === "skipped").length;
      const remaining = this.liveSteps
        .filter((s) => s.status === "pending" || s.status === "in_progress")
        .map((s) => s.title);
      return { source: "liveSteps", total: this.liveSteps.length, done, remaining };
    }
    // 2. Fallback: đọc task.md CHỈ KHI task.md đã được cập nhật trong phiên hiện tại
    if (!this._taskUpdatedInRun) {
      return { source: "none", total: 0, done: 0, remaining: [] };
    }
    const taskPath = path.join(this.getWorkspaceDir(), ".gemini-ide", "artifacts", ARTIFACT_FILE_MAP.task);
    if (!fs.existsSync(taskPath)) return { source: "none", total: 0, done: 0, remaining: [] };
    try {
      const raw = fs.readFileSync(taskPath, "utf8");
      let total = 0;
      let done = 0;
      const remaining = [];
      for (const line of raw.split(/\r?\n/)) {
        const m = line.match(/^\s*[-*]\s+\[([ xX/])\]\s+(.+)$/);
        if (!m) continue;
        total++;
        if (m[1].toLowerCase() === "x") {
          done++;
        } else {
          remaining.push(m[2].trim().slice(0, 140));
        }
      }
      return { source: "task.md", total, done, remaining };
    } catch {
      return { source: "none", total: 0, done: 0, remaining: [] };
    }
  }

  _classifyUserIntent(rawText) {
    const t = String(rawText || "").toLowerCase();
    if (/\b(fix|sửa|lỗi|bug|crash|hỏng|treo|không\s*chạy|không\s*mở|không\s*đóng|sai|404|405|500)\b/i.test(t)) {
      return "bugfix";
    }
    if (/\b(làm|tạo|thêm|xây|viết|build|create|add|nâng\s*cấp|cải\s*tiến|thiết\s*kế|đổi|chuyển)\b/i.test(t)) {
      return "feature";
    }
    if (/\b(quét|kiểm\s*tra|review|phân\s*tích|giải\s*thích|tìm\s*hiểu|explain|audit|check)\b/i.test(t)) {
      return "review";
    }
    return "general";
  }

  _recommendModelForTask(rawText, intent, attachments = []) {
    const text = String(rawText || "").trim();
    const isComplex =
      text.length >= 220 ||
      attachments.length >= 2 ||
      /(kiến trúc|architecture|refactor|song song|pipeline|memory leak|race condition|toàn bộ dự án|tối ưu|hiệu năng|canvas|engine|websocket|debug sâu)/i.test(
        text
      );
    if (isComplex || (intent === "bugfix" && text.length >= 90)) {
      return {
        modelName: "4 Carbon",
        subtitle: "Code & complex work",
        aliases: ["Carbon", "Code & complex work", "Pro"],
        thinkingLevel: "High",
        reason: "tác vụ phức tạp / sửa lỗi sâu"
      };
    }
    if (intent === "feature" || intent === "review" || text.length >= 85) {
      return {
        modelName: "4 Neon",
        subtitle: "Deeper analysis",
        aliases: ["Neon", "Deeper analysis", "Thinking"],
        thinkingLevel: "Medium",
        reason: "triển khai tính năng / phân tích mã"
      };
    }
    return {
      modelName: "4 Hydrogen",
      subtitle: "Everyday help",
      aliases: ["Hydrogen", "Everyday help", "Flash", "Fast"],
      thinkingLevel: "Low",
      reason: "câu hỏi / sửa nhanh gọn"
    };
  }

  _intentCoachingNote(intent) {
    if (intent === "bugfix") {
      return "[CHIẾN LƯỢC SỬA LỖI]\n1) Đọc tệp liên quan để tìm đúng nguyên nhân gốc. 2) Sửa gọn và chính xác bằng <replace_in_file> hoặc <write_file>. 3) Kiểm chứng lại cú pháp/chạy thử trước khi kết luận.";
    }
    if (intent === "feature") {
      return "[CHIẾN LƯỢC TRIỂN KHAI]\n1) Đọc cấu trúc/tệp hiện có trước khi sửa (nếu dự án chưa trống). 2) Ghi mã nguồn hoàn chỉnh, chất lượng cao vào đĩa bằng <write_file>/<replace_in_file> (không để code chỉ nằm trong Markdown). 3) Kiểm chứng kết quả rồi báo cáo ngắn gọn.";
    }
    if (intent === "review") {
      return "[CHIẾN LƯỢC KIỂM TRA]\nĐọc mã nguồn thực tế bằng <read_file>/<search_files>, chỉ ra chính xác tên tệp/vị trí lỗi và sửa luôn nếu người dùng yêu cầu.";
    }
    return "";
  }

  async startUserPrompt({
    text,
    attachments = [],
    images = [],
    extraContexts = [],
    forceWorkflow = null,
    activeFile = null,
    activeProblems = []
  }) {
    const raw = String(text ?? "").trim();
    if (!raw) return false;

    if (this.state !== "idle" && this.state !== "paused") {
      this.broadcastUi({
        type: "ERROR",
        ephemeral: true,
        message: "Agent đang chạy. Hãy đợi xong, bấm Tạm dừng hoặc Dừng hẳn."
      });
      return false;
    }

    const parsed = this.parseSlashWorkflow(raw);
    const workflow = forceWorkflow || parsed.workflow;
    const taskBody = parsed.task || raw;
    const cleanAttachments = [...new Set((attachments || []).map(normalizeRelPath).filter(Boolean))];

    // /prewarm [2..5] — mở sẵn các tab Sub-Agent chạy ngầm trên Gemini Web để lúc chia việc phản hồi gần như tức thì
    if (workflow === "prewarm") {
      if (!this.isExtensionConnected()) {
        this.broadcastUi({ type: "ERROR", ephemeral: true, message: "Chưa kết nối Chrome Extension." });
        return false;
      }
      const count = Math.min(MAX_PARALLEL_WORKERS, Math.max(1, Number(parsed.task) || 3));
      this.sendToExtension({ type: "PREWARM_CHILD_TABS", count });
      this.broadcastUi(
        {
          type: "NOTE",
          text: `⚡ Đang mở sẵn ${count} tab Sub-Agent chạy ngầm trên Gemini Web để tăng tốc khi chạy song song...`,
          ts: Date.now()
        },
        { store: true }
      );
      return true;
    }

    // /parallel <việc 1> | <việc 2> | ... — mở nhiều khung chat con chạy song song trên Gemini Web
    if (workflow === "parallel") {
      if (!this.isExtensionConnected()) {
        this.broadcastUi({
          type: "ERROR",
          ephemeral: true,
          message: "Chưa kết nối Chrome Extension. Hãy mở tab gemini.google.com."
        });
        return false;
      }
      const chunks = parsed.task
        .split(/\s*\|\s*/)
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, MAX_PARALLEL_WORKERS);
      if (chunks.length < 2) {
        this.broadcastUi({
          type: "NOTE",
          text: "💡 Dùng `/parallel <việc 1> | <việc 2>` (tối đa 3 việc) để mở khung chat con chạy song song. VD: `/parallel Viết style.css | Viết script.js`",
          ts: Date.now()
        });
        return true;
      }
      this.activeRunId = ++this.runCounter;
      this.originalUserTask = parsed.task;
      this.activeStage = "direct";
      this.setState("tools");
      this.broadcastUi({ type: "USER_MESSAGE", text: raw, workflow: "parallel", ts: Date.now() }, { store: true });

      const specs = chunks.map((t, i) => {
        const fileHints = [...t.matchAll(/\b([a-zA-Z0-9_./-]+\.(?:html|css|js|mjs|ts|tsx|jsx|json|py|md))\b/g)].map(
          (m) => normalizeRelPath(m[1])
        );
        return {
          name: `child-${i + 1}`,
          files: [...new Set(fileHints)],
          task: t
        };
      });

      const report = await this.runParallelWorkers(specs, { runId: this.activeRunId });
      this.broadcastUi(
        {
          type: "AGENT_MESSAGE",
          text: report,
          stage: "direct",
          stageLabel: "Parallel Workers",
          kind: "stage_done",
          ts: Date.now()
        },
        { store: true }
      );
      this.activeStage = "idle";
      this.goalMode = false;
      this.currentFocus = "";
      this.setState("idle");
      return true;
    }

    // /train — quét nhẹ dự án để tự học stack, quy ước code & bài học nền tảng
    if (workflow === "train") {
      const res = this.memory.trainProject();
      this.broadcastUi({ type: "MEMORY_UPDATED", memory: res.memory });
      this.broadcastUi(
        {
          type: "NOTE",
          text: `⚡ Đã tự train xong dự án! ${res.profile.summary} (đã ghi nhớ ${res.memory.lessons.length} bài học).`,
          ts: Date.now()
        },
        { store: true }
      );
      return true;
    }

    // /learn <bài học> — người dùng tự dạy (train nhẹ) cho Agent nhớ vĩnh viễn trong dự án
    if (workflow === "learn") {
      const lessonText = parsed.task.trim();
      if (!lessonText) {
        this.broadcastUi({
          type: "NOTE",
          text: "💡 Dùng `/learn <quy tắc/kinh nghiệm>` để dạy Agent nhớ cho dự án này (VD: `/learn Luôn dùng CSS variables trong style.css`).",
          ts: Date.now()
        });
        return true;
      }
      const saved = this.memory.learnLesson({ category: "pattern", lesson: lessonText, source: "user", boost: 4 });
      this.broadcastUi({ type: "MEMORY_UPDATED", memory: this.memory.getMemory() });
      this.broadcastUi(
        {
          type: "NOTE",
          text: saved
            ? `🧠 Đã ghi nhớ bài học mới cho dự án: "${saved.lesson}"`
            : "⚠️ Bài học quá ngắn (cần ít nhất 8 ký tự).",
          ts: Date.now()
        },
        { store: true }
      );
      return true;
    }

    // /audit chạy trực tiếp trên máy cục bộ
    if (workflow === "audit") {
      await this._runQuickAudit(parsed.task || ".");
      return true;
    }

    // /handoff hoặc /compact nén ngữ cảnh sang Chat mới ngay lập tức
    if (workflow === "handoff" || workflow === "compact") {
      await this.performContextHandoff(
        workflow === "compact" ? "Lệnh /compact nén ngữ cảnh" : "Lệnh /handoff từ người dùng"
      );
      if (!parsed.task) return true;
    }

    if (!this.isExtensionConnected()) {
      this.broadcastUi({
        type: "ERROR",
        ephemeral: true,
        message: "Chưa kết nối Chrome Extension. Hãy mở tab gemini.google.com."
      });
      return false;
    }

    this.pausedState = null;
    this.activeRunId = ++this.runCounter;
    this.fixCycles = 0;
    this.step = 1;
    this.touchedFilesInRun.clear();
    this.createdDirsInRun.clear();
    this._verifiedInRun = false;
    this._autoVerifiedLocalInRun = false;
    this._nudgedWriteInRun = false;
    this._nudgedToolAmnesiaInStage = false;
    this._taskUpdatedInRun = false;
    this._autoContinueCount = 0;
    this._lastUnfinishedCount = Infinity;
    this._autoRetryCount = 0;
    this._hadToolErrorsInRun = false;
    this._lastErrorSig = "";
    this._repeatErrorCount = 0;
    this._injectedLessonIds = [];
    this._runStartedAt = Date.now();
    this._runTokensStart = this.tokenStats.totalPromptTokens;
    this._runSavedStart = this.tokenStats.savedTokens;
    this.goalMode = workflow === "goal";
    this._goalVerifyNudged = false;
    this.currentFocus = this.goalMode ? "Chế độ /goal: Đang lập kế hoạch & tự chạy tới đích..." : "";

    // Tự train nhẹ 1 lần đầu cho workspace nếu chưa có hồ sơ
    const curMem = this.memory.getMemory();
    if (!curMem.profile?.trainedAt) {
      const trained = this.memory.trainProject();
      this.broadcastUi({ type: "MEMORY_UPDATED", memory: trained.memory });
    }

    // Tự học từ câu nhắc nhở/sửa sai trực tiếp của người dùng (VD: "nhớ là...", "đừng dùng...")
    const feedbackLesson = extractUserFeedbackLesson(taskBody);
    if (feedbackLesson) {
      const savedFb = this.memory.learnLesson({
        category: feedbackLesson.category,
        lesson: feedbackLesson.lesson,
        source: "user",
        boost: 3
      });
      if (savedFb) {
        this.broadcastUi({ type: "MEMORY_UPDATED", memory: this.memory.getMemory() });
        this.emitLog("bridge", "info", `🧠 Tự học từ nhắc nhở người dùng: ${savedFb.lesson}`);
      }
    }
    this.liveSteps = [];
    this.originalUserTask = taskBody;
    this.currentIntent = this._classifyUserIntent(taskBody);

    let initialStage =
      this.mode === "pipeline" ? "coder" : this.mode === "planning" ? "planner" : "direct";
    if (workflow === "pipeline") {
      this.mode = "pipeline";
      initialStage = "coder";
    } else if (workflow === "plan") {
      this.mode = "planning";
      initialStage = "planner";
    } else if (workflow === "test") {
      this.mode = "direct";
      initialStage = "tester";
    } else if (workflow === "fix") {
      this.mode = "direct";
      initialStage = "fixer";
    } else if (workflow === "perf") {
      this.mode = "direct";
      initialStage = "perf";
    } else if (workflow === "goal") {
      this.mode = "direct";
      initialStage = "direct";
    }

    this.activeStage = initialStage;

    this.broadcastUi(
      {
        type: "USER_MESSAGE",
        text: raw,
        workflow,
        attachments: cleanAttachments,
        imageCount: (images || []).length,
        ts: Date.now()
      },
      { store: true }
    );

    // Smart Auto-Model Routing: tự chọn model phù hợp độ khó trước khi gửi (khi người dùng bật)
    if (this.smartModelRouting && this.isExtensionConnected()) {
      const rec = this._recommendModelForTask(taskBody, this.currentIntent, cleanAttachments);
      if (rec && rec.modelName !== this._lastRoutedModel) {
        this._lastRoutedModel = rec.modelName;
        this.emitLog("bridge", "info", `🧠 Smart Model Router: chọn ${rec.modelName} (${rec.reason})`);
        this.broadcastUi(
          {
            type: "NOTE",
            text: `🧠 Smart Model Router tự chọn **${rec.modelName}** (${rec.reason}).`,
            ts: Date.now()
          },
          { store: true }
        );
        this.sendToExtension({
          type: "SELECT_MODEL",
          modelName: rec.modelName,
          subtitle: rec.subtitle,
          aliases: rec.aliases
        });
        await new Promise((r) => setTimeout(r, 450));
      }
    }

    // Kiểm tra Auto-Context Handoff trước khi gửi nếu đã vượt ngưỡng
    if (this.turnCount >= this.handoffThreshold) {
      await this.performContextHandoff(`Đạt ${this.turnCount}/${this.handoffThreshold} lượt`);
    }

    this._pendingInitialContext = {
      includeRules: this.includeRulesNext,
      includeMemory: this.injectMemoryNext
    };

    // Tự động tải tài liệu Web nếu prompt chứa @url https://... hoặc @https://...
    const detectedUrls = extractUrlsFromPrompt(taskBody);
    const webContexts = [];
    if (detectedUrls.length > 0) {
      this.emitLog("bridge", "info", `🌐 Đang tải ${detectedUrls.length} tài liệu Web (@url)...`);
      const fetched = await Promise.all(detectedUrls.map((u) => fetchUrlContext(u, { maxChars: 7000 })));
      for (const item of fetched) {
        if (item.ok) {
          webContexts.push(`[TÀI LIỆU WEB @url: ${item.title} (${item.url})]\n${item.text}`);
          this.emitLog("bridge", "success", `🌐 Đã nạp tài liệu Web: ${item.title} (${item.chars} ký tự)`);
        } else {
          webContexts.push(`[TÀI LIỆU WEB @url LỖI (${item.url})]: ${item.error}`);
          this.emitLog("bridge", "warn", `🌐 Không tải được ${item.url}: ${item.error}`);
        }
      }
    }

    const combinedExtraContexts = [
      ...webContexts,
      ...(Array.isArray(extraContexts) ? extraContexts.slice(0, 5) : [])
    ];

    const promptText = this._composeStagePrompt({
      stage: initialStage,
      userInstruction: this.goalMode
        ? `[CHẾ ĐỘ TỰ CHẠY THEO MỤC TIÊU (/goal)]\nMục tiêu cần đạt 100%: ${taskBody}\nYêu cầu bắt buộc: 1) Tạo checklist bước rõ ràng (<update_steps> hoặc task.md). 2) Tự triển khai đầy đủ xuống máy tính. 3) Tự kiểm chứng cú pháp/chạy thử & tự sửa sạch mọi lỗi trước khi kết luận. Không dừng giữa chừng.`
        : taskBody,
      attachments: cleanAttachments,
      extraContexts: combinedExtraContexts,
      activeFile: activeFile ? normalizeRelPath(activeFile) : null,
      activeProblems: Array.isArray(activeProblems) ? activeProblems.slice(0, 6) : [],
      intent: this.currentIntent,
      includeSystemSpec: this.includeRulesNext || this.mode === "pipeline" || this.goalMode,
      includeMemory: this.injectMemoryNext || this.includeRulesNext || this.goalMode,
      includeRepoMap: this.includeRulesNext || this.turnCount === 0 || this._repoMapDirty
    });
    this._repoMapDirty = false;

    this.includeRulesNext = false;
    this.injectMemoryNext = false;

    await this._dispatchPromptToGemini(promptText, {
      stage: initialStage,
      images,
      runId: this.activeRunId
    });
    return true;
  }

  async _runQuickAudit(relPath) {
    this.broadcastUi({ type: "USER_MESSAGE", text: `/audit ${relPath}`, workflow: "audit", ts: Date.now() }, { store: true });
    const toolId = this.nextId("tool");
    this.broadcastUi({ type: "TOOL_START", id: toolId, name: "audit_assets", args: { path: relPath, gridSizes: "64,128,160" }, stage: "tester", ts: Date.now() }, { store: true });
    const out = await this.tools.execute(
      { name: "audit_assets", args: { path: relPath, gridSizes: "64,128,160" } },
      toolId,
      { checkpointId: null, isStillActive: () => true }
    );
    this.broadcastUi({ type: "AGENT_MESSAGE", text: `\`\`\`text\n${out}\n\`\`\``, stage: "tester", stageLabel: "Asset Auditor", ts: Date.now() }, { store: true });
  }

  _composeStagePrompt({
    stage,
    userInstruction,
    attachments = [],
    extraContexts = [],
    activeFile = null,
    activeProblems = [],
    intent = "general",
    includeSystemSpec = false,
    includeMemory = false,
    includeRepoMap = false
  }) {
    const parts = [];
    const persona = ROLE_PERSONAS[stage] || ROLE_PERSONAS.direct;

    if (includeSystemSpec) {
      parts.push(BASE_TOOLS_SPEC);
      const rules = this.memory.getRules().trim();
      if (rules) parts.push(`[QUY TẮC DỰ ÁN (.gemini-ide/rules.md)]\n${rules}`);
    }

    if (includeRepoMap) {
      const wsDir = this.getWorkspaceDir();
      const maxBytes = includeSystemSpec ? 2400 : 1400;
      const now = Date.now();
      let mapText = "";
      if (
        !this._repoMapDirty &&
        this._repoMapCache.dir === wsDir &&
        this._repoMapCache.text &&
        now - this._repoMapCache.ts < 15_000
      ) {
        mapText = this._repoMapCache.text.slice(0, maxBytes);
      } else {
        mapText = generateRepoMap(wsDir, { maxBytes }).text;
        this._repoMapCache = { dir: wsDir, text: mapText, ts: now };
      }
      parts.push(mapText);
    }

    if (includeMemory) {
      const picked = this.memory.selectRelevantLessons({ query: userInstruction, activeFile, limit: 6 });
      this._injectedLessonIds = picked.map((l) => l.id);
      parts.push(this.memory.formatBriefContext({ query: userInstruction, activeFile }));
      const taskMd = this._readTaskArtifactBrief();
      if (taskMd) parts.push(`[TIẾN ĐỘ HIỆN TẠI (task.md)]\n${taskMd}`);
    }

    parts.push(`[VAI TRÒ: ${persona.label}]\n${persona.instruction}`);

    const coaching = this._intentCoachingNote(intent);
    if (coaching && stage === "direct") {
      parts.push(coaching);
    }

    // Tự động nạp tối đa 2 Antigravity Skill Playbooks + top 3 thẻ từ Kho Kinh Nghiệm Antigravity (local RAG)
    if (["direct", "coder", "fixer", "tester"].includes(stage)) {
      const memProfile = this.memory.getMemory().profile;
      if (includeSystemSpec && ["direct", "coder", "fixer"].includes(stage)) {
        const playbooks = selectActivePlaybooks({
          query: userInstruction,
          intent,
          profile: memProfile,
          limit: 2
        });
        if (playbooks.length > 0) {
          parts.push(playbooks.map((p) => p.guidance).join("\n\n"));
        }
        const exemplar = selectGoldenAgentExemplar(intent);
        if (exemplar) parts.push(exemplar);
      }
      const kbCards = retrieveKnowledgeCards({
        query: userInstruction,
        intent,
        stack: memProfile?.stack || [],
        activeFile: activeFile || "",
        limit: 3
      });
      if (kbCards.length > 0) {
        parts.push(formatRetrievedKnowledge(kbCards));
      }
    }

    if (activeFile) {
      parts.push(`[TỆP ĐANG MỞ TRONG EDITOR]\n${activeFile}`);
    }

    if (activeProblems.length > 0) {
      const probLines = activeProblems
        .map((p) => `- [${p.severity || "warn"}] ${p.file || ""}${p.line ? `:${p.line}` : ""}: ${p.message || ""}`)
        .join("\n");
      parts.push(`[VẤN ĐỀ HIỆN TẠI TRONG PROBLEMS]\n${probLines}`);
    }

    if (attachments.length > 0) {
      const ctxBlocks = [];
      const wsDir = this.getWorkspaceDir();
      let remainingBudget = 45_000;
      const MAX_FOLDER_FILES = 30;
      let folderFileCount = 0;

      const collectDirFiles = (absDir) => {
        if (remainingBudget <= 0 || folderFileCount >= MAX_FOLDER_FILES) return;
        let entries;
        try {
          entries = fs.readdirSync(absDir, { withFileTypes: true });
        } catch {
          return;
        }
        entries = entries
          .filter((e) => !IGNORED_DIRS.has(e.name))
          .sort((a, b) => {
            if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
            return a.name.localeCompare(b.name);
          });

        for (const e of entries) {
          if (remainingBudget <= 0 || folderFileCount >= MAX_FOLDER_FILES) break;
          const full = path.join(absDir, e.name);
          if (e.isDirectory()) {
            collectDirFiles(full);
          } else if (e.isFile()) {
            const fRel = path.relative(wsDir, full).split(path.sep).join("/");
            if (isProtectedEnvFile(fRel)) continue;
            try {
              const st = fs.statSync(full);
              if (st.size > 256 * 1024) continue;
              const raw = readTextFileSafe(full);
              const cap = Math.min(ATTACHMENT_CHAR_LIMIT, remainingBudget);
              const snippet = truncateText(raw, cap);
              ctxBlocks.push(`--- Tệp @${fRel} ---\n${snippet}`);
              remainingBudget -= snippet.length;
              folderFileCount++;
            } catch {
              // Bỏ qua tệp nhị phân / không đọc được.
            }
          }
        }
      };

      for (const rel of attachments) {
        try {
          const absTarget = safePath(wsDir, rel);
          const stat = fs.statSync(absTarget);
          if (stat.isDirectory()) {
            const before = folderFileCount;
            collectDirFiles(absTarget);
            if (folderFileCount === before) {
              ctxBlocks.push(`--- Thư mục @${rel} (Không có tệp mã nguồn văn bản nào hoặc đã đạt giới hạn) ---`);
            } else if (remainingBudget <= 0 || folderFileCount >= MAX_FOLDER_FILES) {
              ctxBlocks.push(`--- [Đã giới hạn tối đa ${MAX_FOLDER_FILES} tệp / 45.000 ký tự khi đọc thư mục @${rel}] ---`);
            }
          } else {
            if (isProtectedEnvFile(rel)) {
              ctxBlocks.push(`--- Tệp @${rel} (Bị bỏ qua để bảo vệ khóa bí mật .env) ---`);
              continue;
            }
            const content = readTextFileSafe(absTarget);
            if (content.length > 12_000 && /\.(?:csv|tsv|log|json)$/i.test(rel)) {
              ctxBlocks.push(summarizeDataFile(rel, content, { maxChars: 6500 }).summary);
            } else {
              ctxBlocks.push(`--- Tệp @${rel} ---\n${truncateText(content, ATTACHMENT_CHAR_LIMIT)}`);
            }
          }
        } catch (err) {
          ctxBlocks.push(`--- Tệp/Thư mục @${rel} (Lỗi đọc: ${err?.message || err}) ---`);
        }
      }
      parts.push(`[NGỮ CẢNH TỆP / THƯ MỤC ĐÍNH KÈM]\n${ctxBlocks.join("\n\n")}`);
    }

    if (Array.isArray(extraContexts) && extraContexts.length > 0) {
      parts.push(`[NGỮ CẢNH BỔ SUNG (WEB / DỮ LIỆU KÉO THẢ)]\n${extraContexts.join("\n\n")}`);
    }

    parts.push(`[NHIỆM VỤ]\n${userInstruction}`);
    const opt = normalizePromptWhitespace(parts.join("\n\n"));
    this.tokenStats.lastPromptTokens = opt.tokens;
    this.tokenStats.totalPromptTokens += opt.tokens;
    this.tokenStats.savedTokens += estimateTokens(opt.savedChars > 0 ? "x".repeat(opt.savedChars) : "");
    return opt.text;
  }

  /**
   * Chạy song song tối đa 3 Khung Chat Con (Child Workers) trên các tab Gemini Web độc lập:
   * - Giữ chung ngữ cảnh nén từ Khung Chat Mẹ (Context Digest)
   * - Khóa sở hữu tệp độc lập (File Ownership Lock) để không đụng chạm lẫn nhau
   * - Gom kết quả ngắn gọn trả về cho Khung Chat Mẹ
   */
  async runParallelWorkers(workerSpecs = [], { runId } = {}) {
    const specs = (Array.isArray(workerSpecs) ? workerSpecs : []).filter((w) => w && w.task).slice(0, MAX_PARALLEL_WORKERS);
    if (specs.length === 0) return "[spawn_workers]: Không có tác vụ hợp lệ cho worker con.";
    if (!this.spawnChildTab || !this.dispatchChildPrompt) {
      return "[spawn_workers]: Server chưa kích hoạt cầu nối tạo tab con.";
    }

    // 1. Phân quyền sở hữu tệp độc lập (File Ownership Lock) — tránh 2 worker ghi đè cùng 1 tệp
    const fileOwnerMap = new Map(); // normalizedRelPath -> workerId
    const prepared = specs.map((spec, idx) => {
      const workerId = `w_${idx + 1}_${String(spec.name || `child${idx + 1}`).replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 16) || "sub"}`;
      const owned = [];
      for (const rawFile of spec.files || []) {
        const rel = normalizeRelPath(rawFile);
        if (!rel) continue;
        if (!fileOwnerMap.has(rel)) {
          fileOwnerMap.set(rel, workerId);
          owned.push(rel);
        }
      }
      return {
        workerId,
        name: spec.name || `sub-${idx + 1}`,
        role: String(spec.role || "coder").toLowerCase(),
        task: spec.task,
        ownedFiles: owned,
        status: "spawning",
        step: 0,
        tabId: null,
        summary: ""
      };
    });

    this.activeWorkers = prepared.map((w) => ({
      workerId: w.workerId,
      name: w.name,
      files: w.ownedFiles,
      status: w.status,
      step: 0,
      tabId: null
    }));
    const syncWorkersUi = () => {
      this.broadcastUi({
        type: "CHILD_WORKERS_STATE",
        workers: this.activeWorkers.map((w) => ({ ...w })),
        tokenStats: { ...this.tokenStats }
      });
    };
    const updateWorkerState = (workerId, patch) => {
      const target = this.activeWorkers.find((w) => w.workerId === workerId);
      if (target) Object.assign(target, patch);
      syncWorkersUi();
    };

    const prevFocus = this.currentFocus;
    this.currentFocus = `Đang chạy song song ${prepared.length} khung chat con trên Gemini Web...`;
    this.broadcastState();
    syncWorkersUi();

    const repoMapText = generateRepoMap(this.getWorkspaceDir(), { maxBytes: 1200 }).text;

    const runSingleWorker = async (w) => {
      const otherOwnedFiles = [...fileOwnerMap.entries()]
        .filter(([, owner]) => owner !== w.workerId)
        .map(([f]) => f);

      const tabRes = await this.spawnChildTab(w.workerId);
      if (!tabRes?.ok || !tabRes?.tabId) {
        updateWorkerState(w.workerId, { status: "error" });
        return {
          name: w.name,
          ok: false,
          files: [],
          summary: `Không mở được khung chat con: ${tabRes?.error || "lỗi không xác định"}`
        };
      }
      updateWorkerState(w.workerId, { status: "running", tabId: tabRes.tabId, step: 1 });

      const digest = buildParentContextDigest({
        parentTask: this.originalUserTask,
        workerName: w.name,
        workerRole: w.role || "coder",
        workerTask: w.task,
        ownedFiles: w.ownedFiles,
        otherOwnedFiles,
        memory: this.memory,
        repoMapText
      });

      this.tokenStats.totalPromptTokens += digest.tokens;
      let nextPrompt = scrubSecrets(digest.text, this.getWorkspaceDir());
      const workerTouched = new Set();
      let finalSummary = "";

      for (let step = 1; step <= MAX_CHILD_STEPS; step++) {
        if (runId !== this.activeRunId || this.state === "paused") {
          updateWorkerState(w.workerId, { status: "stopped" });
          return { name: w.name, ok: false, files: [...workerTouched], summary: "Đã dừng giữa chừng." };
        }
        updateWorkerState(w.workerId, { step, status: "running" });

        const resp = await this.dispatchChildPrompt({
          workerId: w.workerId,
          tabId: tabRes.tabId,
          prompt: nextPrompt
        });

        if (!resp?.ok) {
          updateWorkerState(w.workerId, { status: "error" });
          return {
            name: w.name,
            ok: false,
            files: [...workerTouched],
            summary: `Lỗi khung chat con: ${resp?.error || "không nhận được phản hồi"}`
          };
        }

        const replyText = String(resp.text || "").trim();
        const calls = parseToolCalls(replyText);
        if (calls.length === 0) {
          finalSummary = replyText.slice(0, 700);
          break;
        }

        const cp = calls.some((c) => ["write_file", "replace_in_file", "file_ops"].includes(c.name))
          ? this.checkpoints.createCheckpoint({
              role: `worker:${w.name}`,
              label: `Child Worker [${w.name}] · Bước ${step}`,
              prompt: w.task
            })
          : null;

        const toolOuts = [];
        for (const call of calls) {
          if (call.name === "spawn_workers" || call.name === "ask_question") {
            toolOuts.push(`[${call.name}]: Worker con không gọi công cụ này.`);
            continue;
          }
          if (call.name === "update_focus" || call.name === "update_steps") {
            toolOuts.push(`[${call.name}]: OK`);
            continue;
          }
          if (call.name === "learn_lesson") {
            const saved = this.memory.learnLesson({
              category: call.args?.category || "pattern",
              lesson: call.args?.lesson || "",
              source: "agent",
              boost: 2
            });
            toolOuts.push(saved ? `[learn_lesson]: OK` : `[learn_lesson]: Bỏ qua`);
            continue;
          }

          // Kiểm tra quyền chỉ-đọc cho researcher & File Ownership Lock: cấm đụng chạm tệp của worker con khác!
          if (["write_file", "replace_in_file", "file_ops"].includes(call.name) && call.args?.path) {
            if (w.role === "researcher") {
              toolOuts.push(`[${call.name}]: BỊ CHẶN — Sub-Agent researcher chỉ được đọc, không được sửa tệp.`);
              continue;
            }
            const targetPaths = [normalizeRelPath(call.args.path)];
            if (
              call.name === "file_ops" &&
              String(call.args?.action || "").toLowerCase() === "move" &&
              call.args?.dest
            ) {
              const destRel = normalizeRelPath(call.args.dest);
              if (destRel && !targetPaths.includes(destRel)) targetPaths.push(destRel);
            }
            let blockedByOwner = null;
            for (const targetRel of targetPaths) {
              const owner = fileOwnerMap.get(targetRel);
              if (owner && owner !== w.workerId) {
                blockedByOwner = { targetRel, owner };
                break;
              }
            }
            if (blockedByOwner) {
              toolOuts.push(
                `[${call.name} ${blockedByOwner.targetRel}]: BỊ CHẶN — tệp này thuộc quyền sở hữu của worker con khác (${blockedByOwner.owner}), không được ghi đè!`
              );
              continue;
            }
            for (const targetRel of targetPaths) {
              if (!fileOwnerMap.has(targetRel)) fileOwnerMap.set(targetRel, w.workerId);
              workerTouched.add(targetRel);
              this.touchedFilesInRun.add(targetRel);
            }
          }

          const toolId = this.nextId("wtool");
          const out = await this.tools.execute(call, toolId, {
            checkpointId: cp?.id || null,
            isStillActive: () => runId === this.activeRunId && this.state !== "paused"
          });
          const compacted = compactToolOutput(out, { maxChars: 4200 });
          this.tokenStats.savedTokens += Math.ceil(compacted.savedChars / 3.6);
          toolOuts.push(compacted.text);
        }

        if (cp) {
          this.checkpoints.pruneIfEmpty(cp.id);
          this.broadcastUi({ type: "CHECKPOINTS_LIST", checkpoints: this.checkpoints.listCheckpoints() });
        }

        if (step >= MAX_CHILD_STEPS) {
          finalSummary = `Hoàn thành tối đa ${MAX_CHILD_STEPS} bước trên các tệp: ${[...workerTouched].join(", ") || "(không ghi tệp)"}.`;
          break;
        }
        nextPrompt = scrubSecrets(
          `Kết quả công cụ (Worker ${w.name}, Bước ${step}/${MAX_CHILD_STEPS}):\n\n${toolOuts.join("\n\n")}\n\nTiếp tục gọi công cụ nếu còn việc, hoặc tóm tắt ngắn 3-5 dòng khi xong.`,
          this.getWorkspaceDir()
        );
      }

      updateWorkerState(w.workerId, { status: "done" });
      return {
        name: w.name,
        ok: true,
        files: [...workerTouched],
        summary: finalSummary || "Đã hoàn tất."
      };
    };

    const settled = await Promise.all(prepared.map(runSingleWorker));
    this.currentFocus = prevFocus;
    this.broadcastState();
    syncWorkersUi();

    const lines = [`[KẾT QUẢ ${settled.length} KHUNG CHAT CON CHẠY SONG SONG]`];
    for (const r of settled) {
      lines.push(
        `- **${r.name}** (${r.ok ? "✅ Xong" : "❌ Lỗi"}${r.files.length ? ` · Tệp: ${r.files.join(", ")}` : ""}):\n  ${r.summary}`
      );
    }
    lines.push(
      `\n(Token Optimizer: tổng phiên ~${this.tokenStats.totalPromptTokens} tokens, đã tiết kiệm ~${this.tokenStats.savedTokens} tokens)`
    );
    return lines.join("\n");
  }

  async _maybeSwitchChatForStage(stage, runId) {
    if (this.subAgentRouting.mode !== "multi_chat") return;
    const targetChatId = this.subAgentRouting.chatIds?.[stage];
    if (!targetChatId) return;

    await new Promise((resolve) => {
      const wrapper = (ok) => {
        clearTimeout(timer);
        if (this.chatSwitchResolver === wrapper) this.chatSwitchResolver = null;
        resolve(ok);
      };
      const timer = setTimeout(() => {
        if (this.chatSwitchResolver === wrapper) this.chatSwitchResolver = null;
        resolve(false);
      }, 3000);
      this.chatSwitchResolver = wrapper;
      this.sendToExtension({ type: "SELECT_CHAT", chatId: targetChatId, role: stage });
    });

    if (runId !== this.activeRunId) return;
    await new Promise((r) => setTimeout(r, Math.min(350, this.getPaceDelayMs())));
  }

  async _dispatchPromptToGemini(rawPromptText, { stage, images = [], runId }) {
    if (runId !== this.activeRunId) return;

    // Secret Scrubber: che toàn bộ API Key & giá trị từ .env trước khi rời khỏi máy cục bộ!
    const safePrompt = scrubSecrets(rawPromptText, this.getWorkspaceDir());

    this.lastDispatchedPrompt = { promptText: safePrompt, stage, images };
    this.turnCount += 1;
    this.awaitingGemini = true;
    this._turnDispatchedAt = Date.now();
    this.currentRequestId = this.nextId("req");
    this.setState("waiting");
    this._startActivityWatchdog(runId);

    const label = ROLE_PERSONAS[stage]?.label || stage;
    this.emitLog(
      "bridge",
      "info",
      `[${label}] Bước ${this.step}/${MAX_STEPS_PER_STAGE} · Turn ${this.turnCount}/${this.handoffThreshold}`
    );

    const ok = this.sendToExtension({
      type: "SEND_PROMPT",
      requestId: this.currentRequestId,
      role: stage,
      prompt: safePrompt,
      images
    });

    if (!ok) {
      this.pause("Không gửi được prompt tới Chrome Extension.");
    }
  }

  /**
   * Tạm dừng an toàn (Pause) — giữ nguyên trạng thái để bấm Resume tiếp tục.
   */
  pause(reason = "Người dùng tạm dừng Agent.", { autoResumeOnReconnect = false } = {}) {
    if (this.state === "idle" || this.state === "paused") return false;

    const savedNext = this.pausedState?.nextAction || (this.lastDispatchedPrompt ? {
      type: "resend_prompt",
      ...this.lastDispatchedPrompt
    } : null);

    this.awaitingGemini = false;
    this.currentRequestId = null;
    this._stopActivityWatchdog();
    if (this.paceTimer) {
      clearTimeout(this.paceTimer);
      this.paceTimer = null;
    }
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }

    if (this.isExtensionConnected()) {
      this.sendToExtension({ type: "ABORT_GENERATION" });
    }

    if (this._pendingInitialContext?.includeRules) {
      this.includeRulesNext = true;
      if (this._pendingInitialContext.includeMemory) this.injectMemoryNext = true;
      this._pendingInitialContext = null;
    }

    this.pausedState = {
      reason,
      autoResumeOnReconnect: Boolean(autoResumeOnReconnect),
      stage: this.activeStage,
      step: this.step,
      fixCycles: this.fixCycles,
      nextAction: savedNext
    };

    this.setState("paused");
    this.emitLog("bridge", "warn", `⏸ Tạm dừng Agent: ${reason}`);
    this.broadcastUi(
      { type: "NOTE", text: `⏸ Agent đã tạm dừng (${reason}). Bấm ▶ Tiếp tục (Resume) để chạy tiếp.`, ts: Date.now() },
      { store: true }
    );
    return true;
  }

  /**
   * Tiếp tục chạy từ đúng trạng thái vừa tạm dừng (Resume).
   */
  async resume() {
    if (this.state !== "paused" || !this.pausedState) return false;
    if (!this.isExtensionConnected()) {
      this.broadcastUi({
        type: "ERROR",
        ephemeral: true,
        message: "Extension chưa kết nối — không thể Resume."
      });
      return false;
    }

    const saved = this.pausedState;
    this.pausedState = null;
    this.activeRunId = ++this.runCounter;
    this.activeStage = saved.stage || this.activeStage;
    this.step = saved.step || 1;
    this.fixCycles = saved.fixCycles || 0;

    this.emitLog("bridge", "success", `▶ Tiếp tục (Resume) từ pha ${this.activeStage}, bước ${this.step}.`);
    this._autoRetryCount = 0;
    this.broadcastUi(
      { type: "NOTE", text: `▶ Tiếp tục chạy từ pha ${ROLE_PERSONAS[this.activeStage]?.label || this.activeStage} (Bước ${this.step})...`, ts: Date.now() },
      { store: true }
    );

    const action = saved.nextAction;
    if (action?.type === "scheduled_followup") {
      this.step = action.nextStep;
      await this._dispatchPromptToGemini(action.promptText, {
        stage: action.stage,
        runId: this.activeRunId
      });
      return true;
    }
    if (action?.type === "resend_prompt") {
      await this._dispatchPromptToGemini(action.promptText, {
        stage: action.stage,
        images: action.images || [],
        runId: this.activeRunId
      });
      return true;
    }

    this.setState("idle");
    return false;
  }

  /**
   * Xử lý WEB_ERROR từ Extension: tự động thử lại nếu là lỗi timeout/watchdog tạm thời,
   * chỉ tạm dừng hẳn nếu là lỗi nghiêm trọng (CAPTCHA, quota, đăng nhập) hoặc đã hết số lần thử.
   */
  handleWebError(errMsg, { retryable = false } = {}) {
    const msg = String(errMsg || "Watchdog phát hiện sự cố trên Gemini Web.");
    const isPermanent = /(captcha|sign\s*in|đăng\s*nhập|quota|rate\s*limit|too\s*many\s*requests|session\s*expired|bị\s*cắt\s*cụt|ô\s*nhập\s*liệu)/i.test(
      msg
    );

    if (
      retryable &&
      !isPermanent &&
      this.awaitingGemini &&
      this.lastDispatchedPrompt &&
      this._autoRetryCount < MAX_AUTO_RETRIES &&
      this.isExtensionConnected()
    ) {
      this._autoRetryCount += 1;
      const runId = this.activeRunId;
      const retryNum = this._autoRetryCount;
      const savedPrompt = { ...this.lastDispatchedPrompt };

      this.awaitingGemini = false;
      this.currentRequestId = null;
      this.sendToExtension({ type: "ABORT_GENERATION" });
      this.emitLog("bridge", "warn", `🔄 Watchdog timeout tạm thời — tự động thử lại lần ${retryNum}/${MAX_AUTO_RETRIES} sau 4 giây...`);
      this.broadcastUi(
        {
          type: "NOTE",
          text: `🔄 Gemini Web vừa chờ quá lâu (${msg}). Đang tự động thử lại lần ${retryNum}/${MAX_AUTO_RETRIES}...`,
          ts: Date.now()
        },
        { store: true }
      );
      this.setState("waiting");

      if (this.retryTimer) clearTimeout(this.retryTimer);
      this.retryTimer = setTimeout(async () => {
        this.retryTimer = null;
        if (runId !== this.activeRunId || this.state === "paused" || this.state === "idle") return;
        if (!this.isExtensionConnected()) {
          this.pause("Chrome Extension mất kết nối khi đang tự thử lại.");
          return;
        }
        try {
          // Giảm turnCount 1 để lần retry không bị tính trùng lượt
          this.turnCount = Math.max(0, this.turnCount - 1);
          await this._dispatchPromptToGemini(savedPrompt.promptText, {
            stage: savedPrompt.stage,
            images: savedPrompt.images || [],
            runId
          });
        } catch (err) {
          const retryErr = err?.message || String(err);
          this.emitLog("bridge", "error", `Lỗi khi tự động thử lại: ${retryErr}`);
          this.pause(retryErr);
        }
      }, 4000);
      return true;
    }

    this.broadcastUi({ type: "ERROR", message: msg, ts: Date.now() }, { store: true });
    this.pause(msg);
    return false;
  }

  async handleGeminiResponse(rawText, requestId = null, meta = {}) {
    if (!this.awaitingGemini) return;
    if (requestId && this.currentRequestId && requestId !== this.currentRequestId) return;

    const runId = this.activeRunId;
    this.awaitingGemini = false;
    this._stopActivityWatchdog();
    const text = String(rawText ?? "").trim();
    const thoughts = String(meta?.thoughts || "").trim();
    const thoughtDurationMs = Number(meta?.thoughtDurationMs || 0);

    if (/^\[LỖI/.test(text)) {
      const isTransientBusy = /đang bận xử lý lượt trước|không đọc được nội dung phản hồi/i.test(text);
      if (isTransientBusy) {
        this.awaitingGemini = true;
        this.handleWebError(text, { retryable: true });
        return;
      }
      this.pause(text);
      return;
    }

    // Chỉ reset bộ đếm retry & ghi nhận độ trễ khi nhận được phản hồi hợp lệ thật sự!
    this._autoRetryCount = 0;
    if (this._turnDispatchedAt > 0) {
      this.memory.recordModelLatency(this.getCurrentModelName(), Date.now() - this._turnDispatchedAt);
      this._turnDispatchedAt = 0;
    }

    this._pendingInitialContext = null;

    const calls = parseToolCalls(text);
    if (calls.length === 0) {
      const dumpedCodeWithoutWriting =
        ["direct", "coder", "fixer"].includes(this.activeStage) &&
        (this.currentIntent === "feature" || this.currentIntent === "bugfix") &&
        this.touchedFilesInRun.size === 0 &&
        this.step === 1 &&
        !this._nudgedWriteInRun &&
        /```(?:html|htm|css|js|javascript|mjs|ts|typescript|tsx|jsx|json|py|python)\b/i.test(text);

      const claimedNoLocalTools =
        ["direct", "coder", "tester", "fixer", "perf"].includes(this.activeStage) &&
        !this._nudgedToolAmnesiaInStage &&
        /(không có (?:các )?công cụ|không thể chạy (?:kiểm thử|lệnh|công cụ)|không có quyền truy cập (?:tệp|file|máy cục bộ)|cannot run local tools|don't have access to local)/i.test(
          text
        );

      this.broadcastUi(
        {
          type: "AGENT_MESSAGE",
          text,
          thoughts,
          thoughtDurationMs,
          stage: this.activeStage,
          stageLabel: ROLE_PERSONAS[this.activeStage]?.label || "Agent",
          kind: dumpedCodeWithoutWriting || claimedNoLocalTools ? "step" : "stage_done",
          ts: Date.now()
        },
        { store: true }
      );

      if (claimedNoLocalTools) {
        this._nudgedToolAmnesiaInStage = true;
        this.step = Math.min(MAX_STEPS_PER_STAGE, this.step + 1);
        this.emitLog("bridge", "warn", `🔄 Phát hiện AI quên cầu nối công cụ cục bộ ở pha ${this.activeStage} — tự nhắc lại cú pháp XML!`);
        const reminderPrompt =
          `[NHẮC CẦU NỐI CÔNG CỤ CỤC BỘ — BẠN CÓ ĐẦY ĐỦ QUYỀN CHẠY CÔNG CỤ]\n` +
          `Bạn ĐANG kết nối trực tiếp tới máy cục bộ qua Gemini Web Antigravity IDE. Chỉ cần xuất các thẻ XML bên trong khối \`\`\`xml ... \`\`\` (hệ thống IDE sẽ tự thực thi trên máy cục bộ và trả kết quả lại cho bạn):\n` +
          `- \`<inspect_runtime entry="index.html" duration_ms="2500" />\`\n` +
          `- \`<audit_assets grid_sizes="64,128,160" path="." />\`\n` +
          `- \`<run_command background="false">node --check script.js</run_command>\`\n` +
          `- \`<update_artifact type="bug_report" title="Bug Report">STATUS: PASS ...</update_artifact>\`\n` +
          `Hãy gọi ngay các thẻ XML cần thiết trong khối \`\`\`xml ... \`\`\` thay vì báo không có công cụ!`;
        await this._dispatchPromptToGemini(reminderPrompt, { stage: this.activeStage, runId });
        return;
      }

      if (dumpedCodeWithoutWriting) {
        this._nudgedWriteInRun = true;
        this.step = Math.min(MAX_STEPS_PER_STAGE, this.step + 1);
        const nudgePrompt =
          "Bạn vừa xuất mã nguồn trong Markdown nhưng CHƯA ghi xuống máy tính. " +
          "Hãy gọi trực tiếp `<write_file path=\"...\">...</write_file>` hoặc `<replace_in_file path=\"...\">...</replace_in_file>` bên trong khối ```xml ... ``` để ghi toàn bộ mã nguồn vào workspace cục bộ ngay bây giờ.";
        await this._dispatchPromptToGemini(nudgePrompt, { stage: this.activeStage, runId });
        return;
      }

      // Antigravity Automatic Verification Gate: tự kiểm tra cú pháp, liên kết tệp vừa sửa & thư mục rỗng vừa tạo!
      if (
        ["direct", "coder", "fixer"].includes(this.activeStage) &&
        (this.touchedFilesInRun.size > 0 || this.createdDirsInRun.size > 0) &&
        !this._autoVerifiedLocalInRun &&
        this.step < MAX_STEPS_PER_STAGE
      ) {
        this._autoVerifiedLocalInRun = true;
        const wsDir = this.getWorkspaceDir();
        const verify = verifyTouchedFilesLocally(wsDir, [...this.touchedFilesInRun]);
        const extraIssues = [...verify.issues];

        // Kiểm tra thư mục rỗng tạo ra bằng mkdir mà không ghi tệp nào bên trong
        const hasAnyFileRecursive = (dirPath) => {
          try {
            const entries = fs.readdirSync(dirPath, { withFileTypes: true });
            for (const e of entries) {
              const full = path.join(dirPath, e.name);
              if (e.isFile()) return true;
              if (e.isDirectory() && hasAnyFileRecursive(full)) return true;
            }
          } catch {
            // Bỏ qua.
          }
          return false;
        };
        for (const relDir of this.createdDirsInRun) {
          try {
            const absDir = safePath(wsDir, relDir);
            if (fs.existsSync(absDir) && fs.statSync(absDir).isDirectory() && !hasAnyFileRecursive(absDir)) {
              extraIssues.push(
                `- [Thư mục rỗng] Bạn đã tạo thư mục "${relDir}" nhưng KHÔNG ghi tệp mã nguồn nào bên trong! Hãy ghi code thật vào "${relDir}/..." (và cập nhật <script>/<link> trong HTML) hoặc xóa thư mục rỗng thừa bằng <file_ops action="delete" path="${relDir}" />.`
              );
            }
          } catch {
            // Bỏ qua.
          }
        }

        if (extraIssues.length > 0) {
          this._hadToolErrorsInRun = true;
          this.step = Math.min(MAX_STEPS_PER_STAGE, this.step + 1);
          this.emitLog("bridge", "warn", `🔍 Verification Gate phát hiện ${extraIssues.length} vấn đề sau khi sửa tệp — tự động yêu cầu Agent sửa!`);
          this.broadcastUi(
            {
              type: "NOTE",
              text: `🔍 Cổng kiểm chứng tự động (Verification Gate) phát hiện ${extraIssues.length} vấn đề — Agent đang tự sửa...`,
              ts: Date.now()
            },
            { store: true }
          );
          const fixPrompt =
            `[ANTIGRAVITY VERIFICATION GATE — TỰ SỬA TRƯỚC KHI KẾT LUẬN]\n` +
            `Kiểm tra tự động phát hiện vấn đề:\n${extraIssues.join("\n")}\n\n` +
            `Hãy gọi ngay <write_file>, <replace_in_file> hoặc <file_ops> để xử lý dứt điểm các mục trên rồi mới kết luận.`;
          await this._dispatchPromptToGemini(fixPrompt, { stage: this.activeStage, runId });
          return;
        } else if (verify.checkedCount > 0) {
          this.emitLog("bridge", "success", `✅ Verification Gate PASS (${verify.checkedCount} tệp sạch lỗi cú pháp & tham chiếu).`);
        }
      }

      // Goal Mode verification enforcement: nếu đang chạy /goal mà vừa sửa tệp nhưng chưa chạy lệnh kiểm chứng nào
      if (
        this.goalMode &&
        this.touchedFilesInRun.size > 0 &&
        !this._verifiedInRun &&
        !this._goalVerifyNudged &&
        this.step < MAX_STEPS_PER_STAGE
      ) {
        this._goalVerifyNudged = true;
        this.step = Math.min(MAX_STEPS_PER_STAGE, this.step + 1);
        this.broadcastUi(
          { type: "NOTE", text: "🎯 Chế độ /goal: yêu cầu Agent tự chạy kiểm chứng thực tế trước khi kết luận...", ts: Date.now() },
          { store: true }
        );
        await this._dispatchPromptToGemini(
          "[CHẾ ĐỘ /goal — BẮT BUỘC KIỂM CHỨNG]\nBạn vừa sửa tệp nhưng chưa chạy công cụ kiểm chứng (<run_command>, <inspect_runtime /> hoặc <audit_assets />). Hãy kiểm chứng thực tế ngay, tự sửa nếu phát hiện lỗi rồi mới kết luận.",
          { stage: this.activeStage, runId }
        );
        return;
      }

      // Auto-Continue thông minh: nếu kế hoạch (liveSteps hoặc task.md vừa cập nhật) vẫn còn mục chưa hoàn thành, tự thúc đẩy tiếp thay vì dừng ở 2/15!
      const maxContinues = this.goalMode ? 15 : MAX_AUTO_CONTINUE;
      if (
        ["direct", "coder", "fixer"].includes(this.activeStage) &&
        this.step < MAX_STEPS_PER_STAGE &&
        this._autoContinueCount < maxContinues
      ) {
        const plan = this._getUnfinishedPlanItems();
        const looksLikeQuestion = text.length < 280 && /\?\s*$/.test(text);
        const madeProgress = this._autoContinueCount === 0 || plan.remaining.length < this._lastUnfinishedCount;
        if (plan.total > 0 && plan.remaining.length > 0 && !looksLikeQuestion && madeProgress) {
          this._autoContinueCount += 1;
          this._lastUnfinishedCount = plan.remaining.length;
          this.step = Math.min(MAX_STEPS_PER_STAGE, this.step + 1);
          const nextBatch = plan.remaining.slice(0, 3).map((item, idx) => `${idx + 1}. ${item}`).join("\n");
          this.emitLog(
            "bridge",
            "info",
            `⚡ Tự động tiếp tục kế hoạch (${plan.done}/${plan.total} xong, còn ${plan.remaining.length} mục — lần ${this._autoContinueCount}/${maxContinues}).`
          );
          this.broadcastUi(
            {
              type: "NOTE",
              text: `⚡ Tiến độ mới đạt ${plan.done}/${plan.total} mục — Agent tự động tiếp tục các bước còn lại (${this._autoContinueCount}/${maxContinues})...`,
              ts: Date.now()
            },
            { store: true }
          );
          const continuePrompt =
            `Kế hoạch hiện mới hoàn thành ${plan.done}/${plan.total} mục (${plan.source}). Còn ${plan.remaining.length} mục chưa hoàn tất, ưu tiên làm tiếp ngay:\n` +
            `${nextBatch}\n\n` +
            `Hãy gọi ngay các công cụ XML (<write_file>, <replace_in_file>, <update_artifact>, <update_steps>...) để triển khai tiếp và cập nhật trạng thái hoàn thành [x]. Không dừng giữa chừng cho tới khi hoàn tất toàn bộ.`;
          await this._dispatchPromptToGemini(continuePrompt, { stage: this.activeStage, runId });
          return;
        }
      }

      await this._advancePipelineOrFinish(text, runId);
      return;
    }

    const prose = stripToolCallsFromProse(text);
    if (prose || thoughts) {
      this.broadcastUi(
        {
          type: "AGENT_MESSAGE",
          text: prose,
          thoughts,
          thoughtDurationMs,
          stage: this.activeStage,
          stageLabel: ROLE_PERSONAS[this.activeStage]?.label || "Agent",
          kind: prose ? "step" : "thought_only",
          ts: Date.now()
        },
        { store: true }
      );
    }

    this.setState("tools");

    const hasMutating = calls.some((c) => ["write_file", "replace_in_file", "file_ops"].includes(c.name));
    const cp = hasMutating
      ? this.checkpoints.createCheckpoint({
          role: this.activeStage,
          label: `${ROLE_PERSONAS[this.activeStage]?.label || "Agent"} · Bước ${this.step}`,
          prompt: this.originalUserTask
        })
      : null;

    const READ_ONLY_TOOLS = new Set(["list_dir", "search_files", "read_file", "read_many_files", "audit_assets"]);
    const results = [];

    const executeOneStandardTool = async (call) => {
      const toolId = this.nextId("tool");
      this.broadcastUi(
        {
          type: "TOOL_START",
          id: toolId,
          name: call.name,
          args: summarizeToolArgs(call),
          stage: this.activeStage,
          step: this.step,
          ts: Date.now()
        },
        { store: true }
      );

      if (["write_file", "replace_in_file"].includes(call.name) && call.args.path) {
        this.touchedFilesInRun.add(normalizeRelPath(call.args.path));
        this._repoMapDirty = true;
      }
      if (call.name === "file_ops" && String(call.args?.action || "").toLowerCase() === "mkdir" && call.args.path) {
        this.createdDirsInRun.add(normalizeRelPath(call.args.path));
      }
      if (call.name === "update_artifact" && call.args?.type === "task") {
        this._taskUpdatedInRun = true;
      }
      if (["run_command", "inspect_runtime", "audit_assets"].includes(call.name)) {
        this._verifiedInRun = true;
      }

      const out = await this.tools.execute(call, toolId, {
        checkpointId: cp?.id || null,
        isStillActive: () => runId === this.activeRunId && this.state !== "paused"
      });
      if (runId !== this.activeRunId) return null;
      if (/BỊ CHẶN|LỖI CÚ PHÁP|LỖI:|Không tìm thấy khối SEARCH|Exit code:\s*[1-9]/i.test(String(out || ""))) {
        this._hadToolErrorsInRun = true;
        const learned = this.memory.recordLessonFromToolError(call, out);
        if (learned) {
          this.broadcastUi({ type: "MEMORY_UPDATED", memory: this.memory.getMemory() });
          this.emitLog("bridge", "info", `🧠 Tự rút kinh nghiệm [${learned.category}]: ${learned.lesson}`);
        }
      }
      const compactedOut = compactToolOutput(out, { maxChars: 6500 });
      this.tokenStats.savedTokens += Math.ceil(compactedOut.savedChars / 3.6);
      return compactedOut.text;
    };

    try {
      for (let idx = 0; idx < calls.length; idx++) {
        if (runId !== this.activeRunId || this.state === "paused") return;
        if (!this.isExtensionConnected()) break;

        // Chạy song song toàn bộ cụm công cụ chỉ-đọc liên tiếp (list_dir/search_files/read_file/read_many_files) để tăng tốc 3-5x!
        if (READ_ONLY_TOOLS.has(calls[idx].name)) {
          const readBatch = [];
          while (idx < calls.length && READ_ONLY_TOOLS.has(calls[idx].name)) {
            readBatch.push(calls[idx]);
            idx++;
          }
          idx--; // lùi lại 1 vì vòng for sẽ ++
          const batchOuts = await Promise.all(readBatch.map((c) => executeOneStandardTool(c)));
          if (runId !== this.activeRunId || this.state === "paused") return;
          for (const textOut of batchOuts) {
            if (textOut !== null) results.push(textOut);
          }
          continue;
        }

        const call = calls[idx];

        if (call.name === "update_focus") {
          this.currentFocus = String(call.args?.focus || "").trim();
          this.broadcastState();
          results.push(`[update_focus]: OK`);
          continue;
        }

        if (call.name === "update_steps") {
          const nextSteps = Array.isArray(call.args?.steps) ? call.args.steps : [];
          if (nextSteps.length > 0) {
            this.liveSteps = nextSteps;
            this._taskUpdatedInRun = true;
            this.broadcastState();
          }
          results.push(`[update_steps]: OK (${nextSteps.length} bước)`);
          continue;
        }

        if (call.name === "learn_lesson") {
          const saved = this.memory.learnLesson({
            category: call.args?.category || "pattern",
            lesson: call.args?.lesson || "",
            source: "agent",
            boost: 2
          });
          if (saved) {
            this.broadcastUi({ type: "MEMORY_UPDATED", memory: this.memory.getMemory() });
            this.emitLog("bridge", "success", `🧠 Agent vừa tự học bài học [${saved.category}]: ${saved.lesson}`);
            results.push(`[learn_lesson]: Đã lưu bài học [${saved.category}] vào bộ nhớ dự án.`);
          } else {
            results.push(`[learn_lesson]: Bỏ qua (nội dung quá ngắn).`);
          }
          continue;
        }

        if (call.name === "spawn_workers") {
          const report = await this.runParallelWorkers(call.args?.workers || [], { runId });
          if (runId !== this.activeRunId || this.state === "paused") return;
          results.push(report);
          continue;
        }

        if (call.name === "ask_question") {
          const qText = String(call.args?.question || "Bạn muốn chọn hướng nào?").trim();
          const opts = Array.isArray(call.args?.options) ? call.args.options : [];
          if (this.waitForQuestionAnswer) {
            const prevFocus = this.currentFocus;
            this.currentFocus = "Đang chờ bạn trả lời câu hỏi...";
            this.broadcastState();
            const answer = await this.waitForQuestionAnswer({ question: qText, options: opts });
            if (runId !== this.activeRunId || this.state === "paused") return;
            this.currentFocus = prevFocus;
            this.broadcastState();
            results.push(
              answer
                ? `[ask_question "${qText}"]: Người dùng trả lời: ${answer}`
                : `[ask_question "${qText}"]: Người dùng không trả lời / đã hủy.`
            );
          } else {
            results.push(`[ask_question "${qText}"]: Không có giao diện IDE đang mở để hỏi người dùng.`);
          }
          continue;
        }

        const singleOut = await executeOneStandardTool(call);
        if (runId !== this.activeRunId) return;
        if (singleOut !== null) results.push(singleOut);
      }
    } finally {
      if (cp) {
        this.checkpoints.pruneIfEmpty(cp.id);
        this.broadcastUi({ type: "CHECKPOINTS_LIST", checkpoints: this.checkpoints.listCheckpoints() });
      }
    }

    if (runId !== this.activeRunId || this.state === "paused") return;
    if (!this.isExtensionConnected()) {
      this.pause("Chrome Extension mất kết nối trong khi thực thi công cụ.");
      return;
    }

    if (this.step >= MAX_STEPS_PER_STAGE) {
      await this._advancePipelineOrFinish("Đạt giới hạn bước của pha hiện tại.", runId);
      return;
    }

    // Chuẩn bị prompt gửi tiếp (kèm hướng dẫn tự sửa lỗi & tự kiểm chứng kiểu Agent chuẩn)
    const nextStepNum = this.step + 1;
    const joinedResults = results.join("\n\n");
    const hasToolError = /BỊ CHẶN|LỖI CÚ PHÁP|LỖI:|Không tìm thấy khối SEARCH|Exit code:\s*[1-9]/i.test(joinedResults);
    const guidance = [];
    if (hasToolError) {
      const firstErrLine =
        joinedResults
          .split(/\r?\n/)
          .find((l) => /BỊ CHẶN|LỖI CÚ PHÁP|LỖI:|Không tìm thấy khối SEARCH|Exit code:\s*[1-9]/i.test(l))
          ?.trim()
          .slice(0, 90) || "tool-err";
      if (firstErrLine === this._lastErrorSig) {
        this._repeatErrorCount += 1;
      } else {
        this._lastErrorSig = firstErrLine;
        this._repeatErrorCount = 1;
      }
      if (this._repeatErrorCount >= 2) {
        guidance.push(
          "🛑 [CẢNH BÁO LẶP LỖI — ĐỔI CHIẾN LƯỢC NGAY]: Cùng lỗi này vừa lặp lại 2 lần liên tiếp. Đừng thử lại y nguyên cách cũ — hãy gọi `<read_file>` xem lại ngữ cảnh rộng hơn quanh vị trí lỗi hoặc đổi phương án tiếp cận!"
        );
      } else {
        guidance.push("⚠️ Có công cụ báo lỗi ở bước trên — hãy đọc kỹ thông báo lỗi, tự sửa dứt điểm rồi kiểm chứng lại.");
      }
    } else {
      this._lastErrorSig = "";
      this._repeatErrorCount = 0;
      if (hasMutating && !this._verifiedInRun && this.activeStage === "direct") {
        guidance.push("Bạn vừa chỉnh sửa tệp — nếu đã xong phần code, hãy kiểm chứng nhanh (cú pháp/runtime/lệnh test) trước khi kết luận.");
      }
    }
    if (nextStepNum >= MAX_STEPS_PER_STAGE - 1) {
      guidance.push(`Lưu ý: sắp chạm giới hạn bước (${nextStepNum}/${MAX_STEPS_PER_STAGE}), hãy hoàn tất và kết luận gọn.`);
    }
    guidance.push("Hãy tiếp tục gọi công cụ nếu cần, hoặc trả lời kết luận rõ ràng (không gọi thêm công cụ) khi đã hoàn tất.");

    let followUpPrompt = `Kết quả thực thi công cụ cục bộ (Pha ${this.activeStage}, Bước ${this.step}/${MAX_STEPS_PER_STAGE}):\n\n${joinedResults}\n\n${guidance.join("\n")}`;

    const delay = this.getPaceDelayMs();
    this.pausedState = {
      reason: "",
      stage: this.activeStage,
      step: nextStepNum,
      fixCycles: this.fixCycles,
      nextAction: {
        type: "scheduled_followup",
        stage: this.activeStage,
        nextStep: nextStepNum,
        promptText: followUpPrompt
      }
    };

    this.paceTimer = setTimeout(async () => {
      this.paceTimer = null;
      if (runId !== this.activeRunId || this.state === "paused") return;

      try {
        if (this.turnCount >= this.handoffThreshold) {
          await this.performContextHandoff(`Đạt ${this.turnCount}/${this.handoffThreshold} lượt trong vòng lặp`);
          if (runId !== this.activeRunId) return;
          followUpPrompt = this._composeStagePrompt({
            stage: this.activeStage,
            userInstruction: `Tiếp tục nhiệm vụ "${this.originalUserTask}" sau khi Auto-Handoff.\n\n${followUpPrompt}`,
            includeSystemSpec: true,
            includeMemory: true,
            includeRepoMap: true
          });
          this.includeRulesNext = false;
          this.injectMemoryNext = false;
        }

        this.pausedState = null;
        this.step = nextStepNum;
        await this._dispatchPromptToGemini(followUpPrompt, { stage: this.activeStage, runId });
      } catch (err) {
        this.emitLog("bridge", "error", `Lỗi gửi bước tiếp theo: ${err?.message || err}`);
        this.pause(`Lỗi gửi bước tiếp theo: ${err?.message || err}`);
      }
    }, delay);
  }

  _readBugReportVerdict(lastMessage) {
    const bugFile = path.join(this.getWorkspaceDir(), ".gemini-ide", "artifacts", ARTIFACT_FILE_MAP.bug_report);
    let content = "";
    if (fs.existsSync(bugFile)) {
      try {
        content = fs.readFileSync(bugFile, "utf8");
      } catch {
        content = "";
      }
    }
    const combined = `${content}\n${lastMessage || ""}`;
    const hasExplicitFail = /(?:STATUS|TRẠNG THÁI|KẾT LUẬN)\s*[:\-]\s*\**\s*FAIL\b/i.test(combined);
    const hasExplicitPass = /(?:STATUS|TRẠNG THÁI|KẾT LUẬN)\s*[:\-]\s*\**\s*PASS\b/i.test(combined);
    if (hasExplicitPass && !/(?:STATUS|TRẠNG THÁI|KẾT LUẬN)\s*[:\-]\s*\**\s*FAIL\b/i.test(content)) {
      return { passed: true, reportContent: content };
    }
    return { passed: !hasExplicitFail, reportContent: content };
  }

  async _advancePipelineOrFinish(lastMessage, runId) {
    if (runId !== this.activeRunId) return;

    if (this.mode !== "pipeline") {
      this.memory.recordActivity({
        taskSummary: `[${this.activeStage}] ${this.originalUserTask}`,
        touchedFiles: [...this.touchedFilesInRun]
      });
      this.memory.recordRunOutcome({
        ok: true,
        hadErrors: this._hadToolErrorsInRun,
        task: this.originalUserTask,
        intent: this.currentIntent,
        steps: this.step,
        durationMs: this._runStartedAt ? Date.now() - this._runStartedAt : 0,
        model: this.getCurrentModelName(),
        promptTokens: Math.max(0, this.tokenStats.totalPromptTokens - this._runTokensStart),
        savedTokens: Math.max(0, this.tokenStats.savedTokens - this._runSavedStart)
      });
      if (this._injectedLessonIds.length > 0) {
        this.memory.reinforceLessons(this._injectedLessonIds, this._hadToolErrorsInRun ? 1 : 0.4);
      }
      this.broadcastUi({ type: "MEMORY_UPDATED", memory: this.memory.getMemory() });
      this.activeStage = "idle";
      this.goalMode = false;
      this.currentFocus = "";
      if (Array.isArray(this.liveSteps) && this.liveSteps.length > 0) {
        this.liveSteps = this.liveSteps.map((s) =>
          s.status === "in_progress" || s.status === "pending" ? { ...s, status: "done" } : s
        );
      }
      this.step = 0;
      this.pausedState = null;
      this.setState("idle");
      return;
    }

    let nextStage = null;
    let nextInstruction = "";

    const xmlBridgeReminder =
      "\n[LƯU Ý CẦU NỐI IDE]: Bạn ĐANG nối trực tiếp với máy cục bộ — chỉ cần xuất thẻ XML trong khối ```xml ... ``` để IDE tự chạy lệnh trên máy và trả kết quả lại.";

    if (this.activeStage === "coder") {
      nextStage = "tester";
      nextInstruction =
        `Coder Sub-Agent đã xong triển khai cho yêu cầu: "${this.originalUserTask}".\n` +
        `Các tệp vừa thay đổi: ${[...this.touchedFilesInRun].join(", ") || "(xem dự án)"}.\n` +
        `Hãy kiểm thử bằng <inspect_runtime />, <audit_assets /> hoặc <run_command /> và xuất <update_artifact type="bug_report"> với dòng STATUS: PASS hoặc STATUS: FAIL.${xmlBridgeReminder}`;
    } else if (this.activeStage === "tester") {
      const verdict = this._readBugReportVerdict(lastMessage);
      const fakeToolFail =
        !verdict.passed &&
        /(không có (?:các )?công cụ|không thể chạy (?:kiểm thử|lệnh)|don't have access to local)/i.test(
          `${verdict.reportContent}\n${lastMessage || ""}`
        );
      if (fakeToolFail) {
        // Fallback kiểm chứng cục bộ thật sự thay vì lặp vô ích sang Bug-Fixer khi AI bị quên tool
        const localCheck = verifyTouchedFilesLocally(this.getWorkspaceDir(), [...this.touchedFilesInRun]);
        if (localCheck.ok) {
          this.emitLog("bridge", "info", "✅ Local Verification Gate xác nhận tệp sạch lỗi — tự chuyển tiếp sang Performance Sub-Agent.");
          nextStage = "perf";
          nextInstruction =
            `Kiểm chứng cú pháp & liên kết cục bộ đã PASS. Hãy rà soát FPS, rò rỉ bộ nhớ, dung lượng JSON/PNG/JS, tối ưu nếu cần và xuất <update_artifact type="perf_report">.${xmlBridgeReminder}`;
        } else {
          this.fixCycles += 1;
          nextStage = "fixer";
          nextInstruction =
            `Cổng kiểm chứng cục bộ phát hiện lỗi (Vòng sửa ${this.fixCycles}/${MAX_FIX_CYCLES}):\n${localCheck.issues.join("\n")}\n\nHãy sửa dứt điểm bằng <replace_in_file> hoặc <write_file>.${xmlBridgeReminder}`;
        }
      } else if (!verdict.passed && this.fixCycles < MAX_FIX_CYCLES) {
        this.fixCycles += 1;
        nextStage = "fixer";
        nextInstruction =
          `Tester phát hiện lỗi (STATUS: FAIL — Vòng sửa ${this.fixCycles}/${MAX_FIX_CYCLES}).\n` +
          `Báo cáo lỗi (bug_report.md):\n${truncateText(verdict.reportContent || lastMessage, 6000)}\n\n` +
          `Hãy sửa dứt điểm bằng <replace_in_file> hoặc <write_file> rồi kết luận để Tester kiểm chứng lại.${xmlBridgeReminder}`;
      } else {
        nextStage = "perf";
        nextInstruction =
          `Kiểm thử đã ${verdict.passed ? "PASS" : "hết vòng sửa"}. Hãy rà soát FPS, rò rỉ bộ nhớ, dung lượng JSON/PNG/JS, tối ưu nếu cần và xuất <update_artifact type="perf_report">.${xmlBridgeReminder}`;
      }
    } else if (this.activeStage === "fixer") {
      nextStage = "tester";
      nextInstruction =
        `Bug-Fixer đã hoàn tất vòng sửa ${this.fixCycles}/${MAX_FIX_CYCLES}. Hãy chạy kiểm thử lại toàn bộ và cập nhật <update_artifact type="bug_report"> với STATUS: PASS hoặc STATUS: FAIL.${xmlBridgeReminder}`;
    } else if (this.activeStage === "perf") {
      this.memory.recordActivity({
        taskSummary: `[Pipeline Hoàn tất] ${this.originalUserTask}`,
        touchedFiles: [...this.touchedFilesInRun]
      });
      this.memory.recordRunOutcome({
        ok: true,
        hadErrors: this._hadToolErrorsInRun,
        task: this.originalUserTask,
        intent: this.currentIntent,
        steps: this.step,
        durationMs: this._runStartedAt ? Date.now() - this._runStartedAt : 0,
        model: this.getCurrentModelName(),
        promptTokens: Math.max(0, this.tokenStats.totalPromptTokens - this._runTokensStart),
        savedTokens: Math.max(0, this.tokenStats.savedTokens - this._runSavedStart)
      });
      this.broadcastUi({ type: "MEMORY_UPDATED", memory: this.memory.getMemory() });
      this.broadcastUi(
        {
          type: "NOTE",
          text: "✅ Chuỗi 4 Sub-Agent (Coder → Tester → Bug-Fixer → Performance) đã hoàn tất!",
          ts: Date.now()
        },
        { store: true }
      );
      this.activeStage = "idle";
      this.goalMode = false;
      this.currentFocus = "";
      if (Array.isArray(this.liveSteps) && this.liveSteps.length > 0) {
        this.liveSteps = this.liveSteps.map((s) =>
          s.status === "in_progress" || s.status === "pending" ? { ...s, status: "done" } : s
        );
      }
      this.step = 0;
      this.pausedState = null;
      this.setState("idle");
      return;
    }

    if (!nextStage) {
      this.activeStage = "idle";
      this.step = 0;
      this.setState("idle");
      return;
    }

    this.broadcastUi(
      { type: "NOTE", text: `🔄 Chuyển giao tự động sang ${ROLE_PERSONAS[nextStage].label}...`, ts: Date.now() },
      { store: true }
    );

    const delay = this.getPaceDelayMs();
    this.paceTimer = setTimeout(async () => {
      this.paceTimer = null;
      if (runId !== this.activeRunId || this.state === "paused") return;

      try {
        this.activeStage = nextStage;
        this.step = 1;
        this._nudgedToolAmnesiaInStage = false;

        if (this.turnCount >= this.handoffThreshold) {
          await this.performContextHandoff(`Đạt ${this.turnCount}/${this.handoffThreshold} lượt trước pha ${nextStage}`);
        } else {
          await this._maybeSwitchChatForStage(nextStage, runId);
        }

        if (runId !== this.activeRunId || this.state === "paused") return;

        const stagePrompt = this._composeStagePrompt({
          stage: nextStage,
          userInstruction: nextInstruction,
          includeSystemSpec: this.includeRulesNext || this.subAgentRouting.mode === "multi_chat",
          includeMemory: this.injectMemoryNext || this.subAgentRouting.mode === "multi_chat",
          includeRepoMap: this.includeRulesNext
        });
        this.includeRulesNext = false;
        this.injectMemoryNext = false;

        await this._dispatchPromptToGemini(stagePrompt, { stage: nextStage, runId });
      } catch (err) {
        this.emitLog("bridge", "error", `Lỗi chuyển pha sang ${nextStage}: ${err?.message || err}`);
        this.pause(`Lỗi chuyển pha sang ${nextStage}: ${err?.message || err}`);
      }
    }, delay);
  }

  stop({ notify = true, reason = "Đã dừng hẳn Agent." } = {}) {
    const wasActive = this.state !== "idle" || this.awaitingGemini || Boolean(this.paceTimer);
    this.activeRunId = ++this.runCounter;
    this.awaitingGemini = false;
    this._stopActivityWatchdog();
    this.currentRequestId = null;
    this.activeStage = "idle";
    this.goalMode = false;
    this.currentFocus = "";
    if (Array.isArray(this.liveSteps) && this.liveSteps.length > 0) {
      this.liveSteps = this.liveSteps.map((s) =>
        s.status === "in_progress" ? { ...s, status: "skipped" } : s
      );
    }
    this.step = 0;
    this.fixCycles = 0;
    this.pausedState = null;
    this.lastDispatchedPrompt = null;

    if (this.paceTimer) {
      clearTimeout(this.paceTimer);
      this.paceTimer = null;
    }
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    if (this.chatSwitchResolver) {
      const r = this.chatSwitchResolver;
      this.chatSwitchResolver = null;
      r(false);
    }

    this.tools.killActiveCommand();
    if (wasActive && this.isExtensionConnected()) {
      this.sendToExtension({ type: "ABORT_GENERATION" });
    }

    this.setState("idle");
    if (wasActive && notify) {
      this.broadcastUi({ type: "NOTE", text: reason, ts: Date.now() }, { store: true });
      this.emitLog("bridge", "warn", reason);
    }
    return wasActive;
  }
}
