import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const SECRET_PATTERNS = [
  /\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{16,}\b/g,
  /\bAIza[0-9A-Za-z_-]{25,}\b/g,
  /\bELEVENLABS_[A-Z0-9_]*\s*=\s*["']?[^\s"']{8,}["']?/gi,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{16,}\b/g,
  /\bBearer\s+[A-Za-z0-9._-]{20,}\b/gi
];

const LAZY_PLACEHOLDER_PATTERNS = [
  /\/\/\s*\.\.\.\s*(?:existing|rest|unchanged|giữ nguyên|code cũ|phần còn lại|tương tự|more code|etc)/i,
  /\/\*\s*\.\.\.\s*(?:existing|rest|unchanged|giữ nguyên|code cũ|phần còn lại)/i,
  /^\s*\/\/\s*\.{3,}\s*$/m,
  /^\s*#\s*\.{3,}\s*(?:existing|rest|giữ nguyên)?/im,
  /<!--\s*\.\.\.\s*(?:existing|rest|giữ nguyên)/i
];

export function normalizeRelPath(relPath) {
  return String(relPath ?? "")
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\.\/+/, "");
}

/**
 * Khóa đường dẫn tuyệt đối nằm bên trong workspaceDir.
 */
export function safePath(workspaceDir, relPath) {
  const raw = String(relPath ?? "");
  if (raw.includes("\0")) {
    throw new Error("Đường dẫn chứa ký tự null không hợp lệ.");
  }
  const full = path.resolve(workspaceDir, raw);
  const root = workspaceDir.endsWith(path.sep) ? workspaceDir : workspaceDir + path.sep;
  const norm = (p) => (process.platform === "win32" ? p.toLowerCase() : p);

  if (norm(full) !== norm(workspaceDir) && !norm(full).startsWith(norm(root))) {
    throw new Error(`Truy cập ngoài thư mục dự án bị chặn: "${relPath}"`);
  }
  return full;
}

/**
 * Chặn Agent tự ý ghi đè, sửa hoặc xóa tệp .env chứa khóa bí mật.
 */
export function isProtectedEnvFile(relPath) {
  const base = path.basename(normalizeRelPath(relPath)).toLowerCase();
  return base === ".env" || (base.startsWith(".env.") && !base.endsWith(".example") && !base.endsWith(".sample"));
}

export function assertNotProtectedEnv(relPath) {
  if (isProtectedEnvFile(relPath)) {
    throw new Error(
      `Bảo mật: Không cho phép Agent tự ý sửa hoặc xóa tệp cấu hình bí mật "${relPath}".`
    );
  }
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const _envSecretsCache = new Map(); // workspaceDir -> { signature, regexes: RegExp[] }

function getCachedEnvSecretRegexes(workspaceDir) {
  const envFiles = [".env", ".env.local"];
  const sigParts = [];
  const existing = [];

  for (const fname of envFiles) {
    const full = path.join(workspaceDir, fname);
    try {
      const st = fs.statSync(full);
      if (st.isFile()) {
        sigParts.push(`${fname}:${st.mtimeMs}:${st.size}`);
        existing.push(full);
      }
    } catch {
      // Không tồn tại hoặc không đọc được stat.
    }
  }

  const signature = sigParts.join("|");
  const cached = _envSecretsCache.get(workspaceDir);
  if (cached && cached.signature === signature) {
    return cached.regexes;
  }

  const secretValues = new Set();
  for (const full of existing) {
    try {
      const raw = fs.readFileSync(full, "utf8");
      for (const line of raw.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith("#")) continue;
        const eqIdx = trimmed.indexOf("=");
        if (eqIdx === -1) continue;
        let val = trimmed.slice(eqIdx + 1).trim();
        if (
          (val.startsWith('"') && val.endsWith('"')) ||
          (val.startsWith("'") && val.endsWith("'"))
        ) {
          val = val.slice(1, -1).trim();
        }
        // Chỉ che các giá trị bí mật thực sự (>= 6 ký tự, tránh che số/boolean đơn giản)
        if (val.length >= 6 && !/^(true|false|localhost|development|production)$/i.test(val)) {
          secretValues.add(val);
        }
      }
    } catch {
      // Bỏ qua nếu không đọc được .env.
    }
  }

  const regexes = [...secretValues]
    .sort((a, b) => b.length - a.length)
    .map((secret) => new RegExp(escapeRegExp(secret), "g"));

  _envSecretsCache.set(workspaceDir, { signature, regexes });
  return regexes;
}

/**
 * Tự động đọc các giá trị khóa trong .env của workspace (có cache theo mtimeMs) và che mọi mẫu API Key/Token
 * thành [REDACTED_SECRET] trước khi gửi dữ liệu lên Gemini Web.
 */
export function scrubSecrets(text, workspaceDir) {
  let output = String(text ?? "");
  if (!output) return output;

  // 1. Che các giá trị đọc từ .env / .env.local (cached theo workspaceDir & mtimeMs)
  if (workspaceDir) {
    const regexes = getCachedEnvSecretRegexes(workspaceDir);
    for (const re of regexes) {
      output = output.replace(re, "[REDACTED_SECRET]");
    }
  }

  // 2. Che các mẫu API Key / Token phổ biến
  for (const re of SECRET_PATTERNS) {
    output = output.replace(re, (match) => {
      if (/^Bearer\s+/i.test(match)) return "Bearer [REDACTED_SECRET]";
      if (/^ELEVENLABS_/i.test(match)) {
        const eq = match.indexOf("=");
        return eq !== -1 ? `${match.slice(0, eq + 1)}[REDACTED_SECRET]` : "[REDACTED_SECRET]";
      }
      return "[REDACTED_SECRET]";
    });
  }

  return output;
}

/**
 * Lazy-Write Blocker: Phát hiện AI viết đè lười biếng bằng bình luận rút gọn ("// ... existing code")
 * trên tệp cũ dài hơn 40 dòng để chặn ghi đè làm mất code gốc.
 */
export function detectLazyTruncation(oldContent, newContent, filePath = "") {
  const oldStr = String(oldContent ?? "");
  const newStr = String(newContent ?? "");
  if (!oldStr) return { blocked: false };

  const oldLines = oldStr.split(/\r?\n/).length;
  const newLines = newStr.split(/\r?\n/).length;
  if (oldLines <= 40) return { blocked: false };

  const matchedPattern = LAZY_PLACEHOLDER_PATTERNS.find((re) => re.test(newStr));
  if (!matchedPattern) return { blocked: false };

  const shrunkSignificantly = newLines < oldLines * 0.78 || newStr.length < oldStr.length * 0.72;
  if (!shrunkSignificantly) return { blocked: false };

  return {
    blocked: true,
    oldLines,
    newLines,
    reason:
      `[LAZY-WRITE BLOCKER] Từ chối ghi đè "${filePath}" vì tệp gốc dài ${oldLines} dòng nhưng nội dung mới chỉ còn ${newLines} dòng và chứa cụm viết tắt lười biếng (// ... existing code / giữ nguyên). Tệp gốc đã được bảo vệ nguyên vẹn — hãy dùng <replace_in_file> để sửa từng phần chính xác.`
  };
}

/**
 * Chuẩn hóa nhẹ top-level import/export ESM giữ nguyên 1-1 số dòng để vm.Script kiểm tra cú pháp
 * chính xác cho cả CommonJS và ES Modules.
 */
function neutralizeEsmForVmCheck(code) {
  return code
    .replace(/^\s*import\s+[\s\S]*?\s+from\s+["'][^"']+["']\s*;?/gm, (m) =>
      m
        .split("\n")
        .map(() => "// import")
        .join("\n")
    )
    .replace(/^\s*import\s+["'][^"']+["']\s*;?/gm, "// import")
    .replace(/^\s*export\s+default\s+/gm, "void ")
    .replace(/^\s*export\s+(?=(?:async\s+)?(?:function|class|const|let|var)\b)/gm, "")
    .replace(/^\s*export\s*\{[\s\S]*?\}(?:\s*from\s*["'][^"']+["'])?\s*;?/gm, (m) =>
      m
        .split("\n")
        .map(() => "// export")
        .join("\n")
    )
    .replace(/^\s*export\s+\*\s+(?:as\s+\w+\s+)?from\s+["'][^"']+["']\s*;?/gm, "// export *")
    .replace(/\bimport\.meta\b/g, "({ url: '', dirname: '', filename: '' })");
}

/**
 * Syntax Guard: Kiểm tra cú pháp .json (JSON.parse) và .js/.mjs/.cjs (vm.Script).
 */
export function validateSyntax(filePath, content) {
  const ext = path.extname(String(filePath || "")).toLowerCase();
  const source = String(content ?? "");

  if (ext === ".json") {
    try {
      JSON.parse(source);
      return { valid: true };
    } catch (err) {
      const msg = err?.message || String(err);
      let line = null;
      const posMatch = msg.match(/position\s+(\d+)/i);
      if (posMatch) {
        const pos = Number(posMatch[1]);
        line = source.slice(0, pos).split(/\r?\n/).length;
      }
      return {
        valid: false,
        kind: "JSON",
        line,
        error: line ? `Lỗi cú pháp JSON (dòng ~${line}): ${msg}` : `Lỗi cú pháp JSON: ${msg}`
      };
    }
  }

  if (ext === ".js" || ext === ".mjs" || ext === ".cjs") {
    const checkWithVm = (code) => {
      new vm.Script(code, { filename: filePath || "script.js" });
    };

    try {
      checkWithVm(source);
      return { valid: true };
    } catch (err) {
      const msg = err?.message || String(err);
      // Nếu là cú pháp ES Module hợp lệ (import/export/import.meta), thử kiểm tra bản đã neutralize
      if (
        /Cannot use import statement|Cannot use 'import\.meta'|Unexpected token 'export'|Unexpected token 'import'/i.test(
          msg
        )
      ) {
        try {
          checkWithVm(neutralizeEsmForVmCheck(source));
          return { valid: true };
        } catch (esmErr) {
          const stackLine = String(esmErr?.stack || "").match(/:(\d+)\n/);
          const line = stackLine ? Number(stackLine[1]) : null;
          return {
            valid: false,
            kind: "JS",
            line,
            error: line
              ? `Lỗi cú pháp JS tại dòng ${line}: ${esmErr?.message || esmErr}`
              : `Lỗi cú pháp JS: ${esmErr?.message || esmErr}`
          };
        }
      }

      const stackLine = String(err?.stack || "").match(/:(\d+)\n/);
      const line = stackLine ? Number(stackLine[1]) : null;
      return {
        valid: false,
        kind: "JS",
        line,
        error: line ? `Lỗi cú pháp JS tại dòng ${line}: ${msg}` : `Lỗi cú pháp JS: ${msg}`
      };
    }
  }

  return { valid: true };
}
