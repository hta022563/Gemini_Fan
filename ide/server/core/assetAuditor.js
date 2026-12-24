import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const IGNORED_DIRS = new Set([
  "node_modules",
  ".git",
  ".gemini-ide",
  "dist",
  ".next",
  "__pycache__"
]);

const ASSET_EXT_RE = /\.(png|jpe?g|webp|gif|svg|mp3|wav|ogg|m4a|flac|atlas|glb|gltf)$/i;
const INLINE_ASSET_REF_RE = /["'`]([^"'`\s<>]{1,220}\.(?:png|jpe?g|webp|gif|mp3|wav|ogg))["'`]/gi;
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function unfilterPngScanlines(raw, width, height, bpp) {
  const stride = width * bpp;
  const out = Buffer.alloc(height * stride);
  let inOffset = 0;

  for (let y = 0; y < height; y++) {
    if (inOffset >= raw.length) break;
    const filterType = raw[inOffset++];
    const rowStart = y * stride;

    for (let x = 0; x < stride; x++) {
      const byte = raw[inOffset++] ?? 0;
      const a = x >= bpp ? out[rowStart + x - bpp] : 0;
      const b = y > 0 ? out[rowStart - stride + x] : 0;
      const c = y > 0 && x >= bpp ? out[rowStart - stride + x - bpp] : 0;

      let recon = byte;
      if (filterType === 1) recon = (byte + a) & 0xff;
      else if (filterType === 2) recon = (byte + b) & 0xff;
      else if (filterType === 3) recon = (byte + Math.floor((a + b) / 2)) & 0xff;
      else if (filterType === 4) recon = (byte + paethPredictor(a, b, c)) & 0xff;

      out[rowStart + x] = recon;
    }
  }
  return out;
}

export function parseGridSizes(gridSizesInput) {
  if (Array.isArray(gridSizesInput)) {
    const nums = gridSizesInput.map(Number).filter((n) => Number.isFinite(n) && n >= 8);
    return nums.length > 0 ? nums : [64, 128, 160];
  }
  if (typeof gridSizesInput === "string" && gridSizesInput.trim()) {
    const nums = gridSizesInput
      .split(",")
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isFinite(n) && n >= 8);
    return nums.length > 0 ? nums : [64, 128, 160];
  }
  return [64, 128, 160];
}

export function inspectPngFile(absPath, gridSizes = [64, 128, 160]) {
  const buf = fs.readFileSync(absPath);
  const warnings = [];
  const errors = [];

  if (buf.length < 33 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    return {
      valid: false,
      bytes: buf.length,
      errors: ["Không phải tệp PNG hợp lệ (sai chữ ký đầu tệp)."],
      warnings
    };
  }

  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  let hasTrns = false;
  const idatChunks = [];

  while (offset + 8 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const chunkType = buf.toString("ascii", offset + 4, offset + 8);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buf.length) break;

    if (chunkType === "IHDR" && length >= 13) {
      width = buf.readUInt32BE(dataStart);
      height = buf.readUInt32BE(dataStart + 4);
      bitDepth = buf[dataStart + 8];
      colorType = buf[dataStart + 9];
      interlace = buf[dataStart + 12];
    } else if (chunkType === "tRNS") {
      hasTrns = true;
    } else if (chunkType === "IDAT") {
      idatChunks.push(buf.subarray(dataStart, dataEnd));
    } else if (chunkType === "IEND") {
      break;
    }
    offset = dataEnd + 4;
  }

  if (width <= 0 || height <= 0) {
    errors.push("Không đọc được kích thước từ chunk IHDR.");
    return { valid: false, bytes: buf.length, errors, warnings };
  }

  const hasAlphaChannel = colorType === 4 || colorType === 6 || (colorType === 3 && hasTrns);
  if (!hasAlphaChannel) {
    warnings.push(
      `Không có kênh Alpha trong suốt (colorType=${colorType}). Nếu là sprite/icon cần tách nền, hãy xuất lại dạng RGBA.`
    );
  }

  let opaqueCorners = null;
  if (
    hasAlphaChannel &&
    (colorType === 6 || colorType === 4) &&
    bitDepth === 8 &&
    interlace === 0 &&
    idatChunks.length > 0 &&
    width * height <= 2_500_000
  ) {
    try {
      const inflated = zlib.inflateSync(Buffer.concat(idatChunks));
      const bpp = colorType === 6 ? 4 : 2;
      const pixels = unfilterPngScanlines(inflated, width, height, bpp);
      const alphaAt = (x, y) => pixels[(y * width + x) * bpp + (bpp - 1)];

      const corners = [
        alphaAt(0, 0),
        alphaAt(width - 1, 0),
        alphaAt(0, height - 1),
        alphaAt(width - 1, height - 1)
      ];
      opaqueCorners = corners.every((a) => a >= 250);
      if (opaqueCorners) {
        warnings.push(
          "Cả 4 góc ảnh đều đặc màu (alpha=255) — nghi ngờ quên tách nền trong suốt."
        );
      }
    } catch {
      // Giữ kết quả IHDR nếu zlib lỗi.
    }
  }

  const sortedGrids = [...new Set(parseGridSizes(gridSizes))].sort((a, b) => b - a);
  const gridFits = [];
  for (const cell of sortedGrids) {
    if (width >= cell && height >= cell && width % cell === 0 && height % cell === 0) {
      gridFits.push(`${cell}x${cell} (${width / cell}x${height / cell} ô)`);
    }
  }

  const looksLikeSpriteSheet =
    (width >= 64 || height >= 64) && (width > height * 1.5 || height > width * 1.5);
  if (looksLikeSpriteSheet && gridFits.length === 0) {
    warnings.push(
      `Kích thước ${width}x${height} không chia hết cho các ô lưới kiểm định (${sortedGrids.join(", ")}).`
    );
  }

  return {
    valid: true,
    width,
    height,
    bitDepth,
    colorType,
    hasAlphaChannel,
    opaqueCorners,
    gridFits,
    bytes: buf.length,
    errors,
    warnings
  };
}

function collectAssetRefsFromJson(value, acc = []) {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (
      trimmed.length > 0 &&
      trimmed.length < 260 &&
      !trimmed.startsWith("http://") &&
      !trimmed.startsWith("https://") &&
      !trimmed.startsWith("data:") &&
      ASSET_EXT_RE.test(trimmed)
    ) {
      acc.push(trimmed);
    }
    return acc;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectAssetRefsFromJson(item, acc);
    return acc;
  }
  if (value && typeof value === "object") {
    for (const v of Object.values(value)) collectAssetRefsFromJson(v, acc);
  }
  return acc;
}

function collectInlineAssetRefs(source) {
  const refs = new Set();
  for (const m of String(source || "").matchAll(INLINE_ASSET_REF_RE)) {
    const candidate = m[1].trim();
    if (
      !candidate.startsWith("http://") &&
      !candidate.startsWith("https://") &&
      !candidate.startsWith("data:") &&
      !candidate.includes("${")
    ) {
      refs.add(candidate);
    }
  }
  return [...refs];
}

function assetRefExists(workspaceDir, sourceFileDir, refPath) {
  const clean = refPath.replace(/\\/g, "/").replace(/^\/+/, "");
  const candidates = [
    path.resolve(sourceFileDir, refPath),
    path.resolve(workspaceDir, clean),
    path.resolve(workspaceDir, "public", clean)
  ];
  const root = workspaceDir.endsWith(path.sep) ? workspaceDir : workspaceDir + path.sep;
  const norm = (p) => (process.platform === "win32" ? p.toLowerCase() : p);

  return candidates.some((cand) => {
    if (norm(cand) !== norm(workspaceDir) && !norm(cand).startsWith(norm(root))) return false;
    return fs.existsSync(cand) && fs.statSync(cand).isFile();
  });
}

export function auditWorkspaceAssets(workspaceDir, targetAbsDir, { gridSizes = [64, 128, 160] } = {}) {
  const grids = parseGridSizes(gridSizes);
  const jsonFiles = [];
  const codeHtmlFiles = [];
  const pngFiles = [];
  const brokenRefs = [];
  const jsonErrors = [];
  const pngReports = [];

  const walk = (dir) => {
    let stat;
    try {
      stat = fs.statSync(dir);
    } catch {
      return;
    }
    if (stat.isFile()) {
      const ext = path.extname(dir).toLowerCase();
      if (ext === ".json") jsonFiles.push(dir);
      else if (ext === ".png") pngFiles.push(dir);
      else if ([".html", ".htm", ".js", ".mjs"].includes(ext)) codeHtmlFiles.push(dir);
      return;
    }
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (IGNORED_DIRS.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (ext === ".json") jsonFiles.push(full);
        else if (ext === ".png") pngFiles.push(full);
        else if ([".html", ".htm", ".js", ".mjs"].includes(ext)) codeHtmlFiles.push(full);
      }
    }
  };

  walk(targetAbsDir);

  // 1. JSON syntax & asset links
  for (const absJson of jsonFiles) {
    const relJson = path.relative(workspaceDir, absJson).split(path.sep).join("/");
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(absJson, "utf8"));
    } catch (err) {
      jsonErrors.push({ file: relJson, error: err?.message || String(err) });
      continue;
    }
    for (const ref of [...new Set(collectAssetRefsFromJson(parsed))]) {
      if (!assetRefExists(workspaceDir, path.dirname(absJson), ref)) {
        brokenRefs.push({ file: relJson, missingRef: ref });
      }
    }
  }

  // 2. HTML/JS inline asset links
  for (const absCode of codeHtmlFiles) {
    const relCode = path.relative(workspaceDir, absCode).split(path.sep).join("/");
    try {
      const content = fs.readFileSync(absCode, "utf8");
      for (const ref of collectInlineAssetRefs(content)) {
        if (!assetRefExists(workspaceDir, path.dirname(absCode), ref)) {
          brokenRefs.push({ file: relCode, missingRef: ref });
        }
      }
    } catch {
      // Bỏ qua.
    }
  }

  // 3. Binary PNG inspection
  for (const absPng of pngFiles) {
    const relPng = path.relative(workspaceDir, absPng).split(path.sep).join("/");
    const info = inspectPngFile(absPng, grids);
    pngReports.push({ file: relPng, ...info });
  }

  const pngIssues = pngReports.filter((p) => !p.valid || p.warnings.length > 0 || p.errors.length > 0);
  const totalIssues = jsonErrors.length + brokenRefs.length + pngIssues.length;

  const lines = [
    `=== ASSET AUDIT REPORT (grids: ${grids.join(",")}) ===`,
    `Đã quét: ${jsonFiles.length} JSON, ${codeHtmlFiles.length} HTML/JS, ${pngFiles.length} PNG · Tổng vấn đề: ${totalIssues}`
  ];

  if (jsonErrors.length > 0) {
    lines.push("\n[LỖI CÚ PHÁP JSON]");
    for (const item of jsonErrors) lines.push(`- ${item.file}: ${item.error}`);
  }
  if (brokenRefs.length > 0) {
    lines.push("\n[ĐƯỜNG DẪN TÀI NGUYÊN BỊ THIẾU]");
    for (const item of brokenRefs) lines.push(`- ${item.file} tham chiếu tệp không tồn tại: "${item.missingRef}"`);
  }
  if (pngReports.length > 0) {
    lines.push("\n[CHI TIẾT ẢNH PNG]");
    for (const p of pngReports) {
      const status = !p.valid
        ? `INVALID (${p.errors.join("; ")})`
        : `${p.width}x${p.height} | alpha=${p.hasAlphaChannel ? "YES" : "NO"}${p.opaqueCorners ? " (4 góc đặc)" : ""}${p.gridFits?.length ? ` | grid=${p.gridFits.join(", ")}` : ""}`;
      lines.push(`- ${p.file}: ${status}`);
      for (const w of p.warnings || []) lines.push(`    ⚠ ${w}`);
    }
  }

  return {
    summary: {
      jsonCount: jsonFiles.length,
      codeHtmlCount: codeHtmlFiles.length,
      pngCount: pngFiles.length,
      jsonErrors: jsonErrors.length,
      brokenRefs: brokenRefs.length,
      pngIssueCount: pngIssues.length,
      totalIssues
    },
    jsonErrors,
    brokenRefs,
    pngReports,
    reportText: lines.join("\n")
  };
}
