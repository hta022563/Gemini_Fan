import fs from "node:fs";
import path from "node:path";
import { IGNORED_DIRS, readTextFileSafe } from "./tools.js";
import { isProtectedEnvFile } from "./security.js";

const MAX_SCAN_FILES = 150;
const MAX_FILE_BYTES = 256 * 1024;
const CODE_EXTS = new Set([".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".html", ".css", ".json", ".py"]);

/**
 * Quét nhẹ workspace để "tự train" hồ sơ dự án:
 * - Stack công nghệ (Node ESM/CJS, React, Vite, Tailwind, Canvas 2D, Chrome Extension, Python...)
 * - Lệnh kiểm chứng (npm test / build / node --check)
 * - Quy ước code (2/4 spaces, quotes, semicolons)
 * - Gieo các bài học nền tảng sát với dự án thực tế
 */
export function trainWorkspaceProfile(workspaceDir) {
  const stack = new Set();
  const verifyCommands = [];
  const sampleFiles = [];
  const allRelFiles = [];

  const walk = (dir, depth = 0) => {
    if (depth > 4 || sampleFiles.length >= MAX_SCAN_FILES) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (IGNORED_DIRS.has(e.name) || e.name.startsWith(".")) continue;
      const full = path.join(dir, e.name);
      const rel = path.relative(workspaceDir, full).split(path.sep).join("/");
      if (e.isDirectory()) {
        walk(full, depth + 1);
      } else if (e.isFile()) {
        allRelFiles.push(rel);
        const ext = path.extname(e.name).toLowerCase();
        if (CODE_EXTS.has(ext) && !isProtectedEnvFile(rel) && sampleFiles.length < MAX_SCAN_FILES) {
          try {
            const st = fs.statSync(full);
            if (st.size <= MAX_FILE_BYTES) {
              sampleFiles.push({ rel, ext, content: readTextFileSafe(full) });
            }
          } catch {
            // Bỏ qua tệp nhị phân / lỗi đọc.
          }
        }
      }
    }
  };

  walk(workspaceDir, 0);

  // 1. Phân tích package.json (nếu có)
  const pkgSample = sampleFiles.find((f) => f.rel === "package.json" || f.rel.endsWith("/package.json"));
  let moduleType = "";
  if (pkgSample) {
    try {
      const pkg = JSON.parse(pkgSample.content);
      stack.add("Node.js");
      if (pkg.type === "module") {
        moduleType = "ESM (import/export)";
        stack.add("ESM");
      } else {
        moduleType = "CommonJS (require)";
      }
      const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
      if (deps.react) stack.add("React");
      if (deps.next) stack.add("Next.js");
      if (deps.vite) stack.add("Vite");
      if (deps.vue) stack.add("Vue");
      if (deps.tailwindcss) stack.add("Tailwind CSS");
      if (deps.typescript) stack.add("TypeScript");
      if (deps.express) stack.add("Express");
      if (deps.ws) stack.add("WebSocket (ws)");
      if (deps.three) stack.add("Three.js");
      if (deps.phaser) stack.add("Phaser");

      const scripts = pkg.scripts || {};
      if (scripts.test) verifyCommands.push("npm test");
      if (scripts.build) verifyCommands.push("npm run build");
      if (scripts.lint) verifyCommands.push("npm run lint");
    } catch {
      // Bỏ qua JSON lỗi.
    }
  }

  // 2. Phân tích manifest.json (Chrome Extension)
  const manifestSample = sampleFiles.find((f) => f.rel === "manifest.json" || f.rel.endsWith("/manifest.json"));
  if (manifestSample && /"manifest_version"\s*:\s*3/.test(manifestSample.content)) {
    stack.add("Chrome Extension MV3");
  }

  // 3. Phân tích mã nguồn HTML / CSS / JS / PY
  let twoSpaceLines = 0;
  let fourSpaceLines = 0;
  let singleQuotes = 0;
  let doubleQuotes = 0;
  let semiLines = 0;
  let noSemiLines = 0;
  let hasCanvas = false;
  let hasAudioApi = false;
  let hasCssVars = false;
  const dependencyEdges = [];
  const largeFiles = [];

  for (const f of sampleFiles) {
    const c = f.content;
    const lineCount = c.split(/\r?\n/).length;
    if (lineCount >= 220) {
      largeFiles.push({ path: f.rel, lines: lineCount });
    }
    if (f.ext === ".html") {
      stack.add("HTML5");
      if (/<canvas\b/i.test(c)) hasCanvas = true;
      if (/tailwindcss/i.test(c)) stack.add("Tailwind CSS");
      const htmlDeps = [];
      for (const m of c.matchAll(/<(?:script[^>]+src|link[^>]+href)=["']([^"']+)["']/gi)) {
        const ref = String(m[1] || "").trim();
        if (ref && !/^(?:https?:|data:|#|about:)/i.test(ref)) htmlDeps.push(ref);
      }
      if (htmlDeps.length > 0 && dependencyEdges.length < 25) {
        dependencyEdges.push(`${f.rel} -> ${[...new Set(htmlDeps)].slice(0, 6).join(", ")}`);
      }
    }
    if (f.ext === ".css") {
      stack.add("CSS3");
      if (/--[a-z0-9-]+\s*:/i.test(c)) hasCssVars = true;
    }
    if (f.ext === ".py") stack.add("Python");
    if ([".ts", ".tsx"].includes(f.ext)) stack.add("TypeScript");

    if ([".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx"].includes(f.ext)) {
      if (!stack.has("Node.js")) stack.add("JavaScript");
      if (/getContext\s*\(\s*['"]2d['"]\s*\)|requestAnimationFrame/i.test(c)) hasCanvas = true;
      if (/AudioContext|webkitAudioContext/i.test(c)) hasAudioApi = true;
      const jsDeps = [];
      for (const m of c.matchAll(/^\s*import\s+[\s\S]*?\s+from\s+["'](\.[^"']+)["']/gm)) {
        if (m[1]) jsDeps.push(m[1]);
      }
      if (jsDeps.length > 0 && dependencyEdges.length < 25) {
        dependencyEdges.push(`${f.rel} -> ${[...new Set(jsDeps)].slice(0, 6).join(", ")}`);
      }

      const lines = c.split(/\r?\n/).slice(0, 120);
      for (const line of lines) {
        if (/^  [^\s]/.test(line)) twoSpaceLines++;
        else if (/^    [^\s]/.test(line)) fourSpaceLines++;
        const trimmed = line.trim();
        if (trimmed.length > 8 && !trimmed.startsWith("//") && !trimmed.startsWith("*")) {
          if (trimmed.endsWith(";")) semiLines++;
          else if (/[a-z0-9_)'"`\]]$/i.test(trimmed)) noSemiLines++;
        }
      }
      singleQuotes += (c.match(/'[^'\n]{1,40}'/g) || []).length;
      doubleQuotes += (c.match(/"[^"\n]{1,40}"/g) || []).length;
    }
  }

  if (hasCanvas) stack.add("Canvas 2D");
  if (hasAudioApi) stack.add("Web Audio API");
  if (verifyCommands.length === 0 && sampleFiles.some((f) => [".js", ".mjs"].includes(f.ext))) {
    verifyCommands.push("node --check <file.js>");
  }

  const conventions = {
    indent: fourSpaceLines > twoSpaceLines * 1.3 ? "4 spaces" : "2 spaces",
    quotes: singleQuotes > doubleQuotes * 1.2 ? "single (')" : 'double (")',
    semicolons: semiLines >= noSemiLines ? "có dấu ;" : "không dấu ;",
    moduleType: moduleType || (sampleFiles.some((f) => /^\s*import\s+/m.test(f.content)) ? "ESM" : "Script"),
    cssVariables: hasCssVars
  };

  // 4. Tạo các bài học tự huấn luyện (seed lessons) sát với dự án
  const seedLessons = [
    {
      category: "tool",
      lesson:
        "Đọc dự án lớn thông minh: dùng <list_dir> + <search_files> tìm đúng tệp/dòng trước; với tệp > 250 dòng hãy xem Outline kèm số dòng (L...) rồi đọc trúng đoạn bằng <read_file start=\"...\" end=\"...\" />."
    },
    {
      category: "tool",
      lesson:
        "Ghi & sửa code xuống máy chuẩn xác: tệp mới/< 120 dòng dùng <write_file> đầy đủ 100%; tệp dài đã có BẮT BUỘC dùng <replace_in_file> chép đúng 3-5 dòng ngữ cảnh từ <read_file>, không viết tắt // ... existing code."
    },
    {
      category: "pattern",
      lesson:
        "CẤM tạo thư mục rỗng (`src/`, `styles/`...) bằng mkdir rồi ghi code ra ngoài root; hãy dùng thẳng `<write_file path=\"src/core/ten.js\">` để tự tạo thư mục cha kèm mã nguồn thật bên trong."
    }
  ];
  if (process.platform === "win32") {
    seedLessons.push({
      category: "env",
      lesson:
        "Máy cục bộ chạy Windows (cmd.exe): KHÔNG dùng ls/cat/grep/rm -rf; ưu tiên <list_dir>, <read_file>, <search_files> hoặc dir/type/findstr."
    });
  }
  if (hasCanvas) {
    seedLessons.push({
      category: "pattern",
      lesson:
        "Dự án dùng Canvas 2D: luôn đồng bộ kích thước theo devicePixelRatio, dùng delta-time cho requestAnimationFrame và giới hạn số hạt để giữ 60 FPS."
    });
  }
  if (stack.has("Chrome Extension MV3")) {
    seedLessons.push({
      category: "pattern",
      lesson:
        "Dự án có Chrome Extension MV3: sau khi sửa content.js/background.js cần nhắc người dùng Reload extension và F5 trang đích."
    });
  }
  if (hasCssVars) {
    seedLessons.push({
      category: "style",
      lesson: "Dự án dùng CSS variables (--var): ưu tiên tái sử dụng biến màu/spacing hiện có thay vì hardcode."
    });
  }
  if (verifyCommands.length > 0) {
    seedLessons.push({
      category: "tool",
      lesson: `Sau khi sửa mã nguồn, luôn kiểm chứng bằng: ${verifyCommands.join(" hoặc ")}.`
    });
  }

  const stackList = [...stack];
  const summary =
    stackList.length > 0
      ? `Stack: ${stackList.join(", ")} | Quy ước: ${conventions.indent}, ${conventions.quotes}, ${conventions.semicolons} | Quét ${sampleFiles.length}/${allRelFiles.length} tệp`
      : `Dự án mới (${allRelFiles.length} tệp)`;

  largeFiles.sort((a, b) => b.lines - a.lines);

  return {
    stack: stackList,
    verifyCommands,
    conventions,
    scannedFiles: sampleFiles.length,
    totalFiles: allRelFiles.length,
    largeFiles: largeFiles.slice(0, 12),
    dependencyEdges: dependencyEdges.slice(0, 18),
    summary,
    trainedAt: Date.now(),
    seedLessons
  };
}

/**
 * Phát hiện khi người dùng nhắc nhở / sửa sai trực tiếp trong chat
 * (VD: "đừng dùng ...", "nhớ là ...", "lần sau phải ...") để tự học nhẹ.
 */
export function extractUserFeedbackLesson(userText) {
  const raw = String(userText || "").trim();
  if (raw.length < 14 || raw.length > 260) return null;
  if (/^\/\w+/.test(raw)) return null; // Bỏ qua slash command

  const looksLikeRule =
    /(?:^|[\s,.;:!?])(nhớ\s+là|lần\s+sau|luôn\s+phải|đừng\s+dùng|không\s+được\s+dùng|từ\s+giờ|hãy\s+luôn|phải\s+lưu\s+lại|never\s+use|always\s+use|remember\s+to)(?:$|[\s,.;:!?])/i.test(
      raw
    );
  if (!looksLikeRule) return null;

  const cleaned = raw.replace(/\s+/g, " ").trim();
  return {
    category: /\b(lỗi|bug|sai|fix|sửa)\b/i.test(cleaned) ? "bug" : "pattern",
    lesson: `Yêu cầu người dùng nhấn mạnh: ${cleaned.slice(0, 220)}`
  };
}
