import fs from "node:fs";
import path from "node:path";

const IGNORED_DIRS = new Set([
  "node_modules",
  ".git",
  ".gemini-ide",
  "dist",
  ".next",
  "__pycache__",
  ".DS_Store",
  "Thumbs.db"
]);

function formatSize(bytes) {
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
}

function extractJsTsExports(source) {
  const symbols = new Set();
  const patterns = [
    /export\s+(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/g,
    /export\s+class\s+([A-Za-z_$][\w$]*)/g,
    /export\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)/g,
    /export\s+default\s+(?:async\s+)?(?:function|class)\s+([A-Za-z_$][\w$]*)/g,
    /module\.exports\.([A-Za-z_$][\w$]*)\s*=/g
  ];

  for (const re of patterns) {
    for (const m of source.matchAll(re)) {
      if (m[1]) symbols.add(m[1]);
    }
  }
  return [...symbols].slice(0, 12);
}

function extractJsonTopKeys(source) {
  try {
    const parsed = JSON.parse(source);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return Object.keys(parsed).slice(0, 12);
    }
  } catch {
    return ["(JSON lỗi cú pháp)"];
  }
  return [];
}

function extractHtmlTags(source) {
  const tags = [];
  for (const m of source.matchAll(/<canvas\b([^>]*)>/gi)) {
    const id = m[1].match(/\bid=["']([^"']+)["']/i)?.[1] || "canvas";
    const w = m[1].match(/\bwidth=["']([^"']+)["']/i)?.[1];
    const h = m[1].match(/\bheight=["']([^"']+)["']/i)?.[1];
    tags.push(w && h ? `<canvas#${id} ${w}x${h}>` : `<canvas#${id}>`);
  }
  for (const m of source.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi)) {
    tags.push(`<script src="${m[1]}">`);
  }
  return tags.slice(0, 8);
}

/**
 * Quét nhanh workspace tạo Repo Symbol Map gọn nhẹ (< 4KB) để bơm ngữ cảnh cho Gemini Web.
 */
export function generateRepoMap(workspaceDir, { maxBytes = 3900 } = {}) {
  const rootName = path.basename(workspaceDir) || workspaceDir;
  const lines = [`=== REPO SYMBOL MAP (${rootName}) ===`];
  let totalFiles = 0;

  const walk = (absDir, relPrefix, depth) => {
    if (depth > 5 || totalFiles > 180) return;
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

    for (const entry of entries) {
      if (totalFiles > 180) break;
      const full = path.join(absDir, entry.name);
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;

      if (entry.isDirectory()) {
        lines.push(`${"  ".repeat(depth)}${entry.name}/`);
        walk(full, rel, depth + 1);
      } else if (entry.isFile()) {
        totalFiles++;
        let size = 0;
        try {
          size = fs.statSync(full).size;
        } catch {
          // Bỏ qua.
        }

        const ext = path.extname(entry.name).toLowerCase();
        let detail = "";

        if (size <= 256 * 1024) {
          try {
            if ([".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx"].includes(ext)) {
              const syms = extractJsTsExports(fs.readFileSync(full, "utf8"));
              if (syms.length > 0) detail = ` -> exports: ${syms.join(", ")}`;
            } else if (ext === ".json") {
              const keys = extractJsonTopKeys(fs.readFileSync(full, "utf8"));
              if (keys.length > 0) detail = ` -> keys: ${keys.join(", ")}`;
            } else if (ext === ".html" || ext === ".htm") {
              const tags = extractHtmlTags(fs.readFileSync(full, "utf8"));
              if (tags.length > 0) detail = ` -> ${tags.join(", ")}`;
            }
          } catch {
            // Bỏ qua tệp không đọc được.
          }
        }

        lines.push(`${"  ".repeat(depth)}${entry.name} (${formatSize(size)})${detail}`);
      }
    }
  };

  walk(workspaceDir, "", 0);

  let text = lines.join("\n");
  if (Buffer.byteLength(text, "utf8") > maxBytes) {
    while (lines.length > 5 && Buffer.byteLength(lines.join("\n"), "utf8") > maxBytes - 40) {
      lines.pop();
    }
    lines.push("...[Repo Map đã rút gọn để vừa giới hạn 4KB]");
    text = lines.join("\n");
  }

  return {
    rootName,
    totalFiles,
    bytes: Buffer.byteLength(text, "utf8"),
    text
  };
}
