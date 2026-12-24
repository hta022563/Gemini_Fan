/**
 * Bộ trích xuất ngữ cảnh tốc độ cao cho:
 * 1) @url https://... (tải trang web / tài liệu API, lọc HTML rác, nén gọn văn bản)
 * 2) Tệp dữ liệu lớn (.csv, .log, .json) kéo thả vào khung chat hoặc đính kèm
 */

const FETCH_TIMEOUT_MS = 10_000;
const MAX_FETCH_BYTES = 1.5 * 1024 * 1024;

function decodeHtmlEntities(str) {
  return String(str || "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      try {
        return String.fromCodePoint(parseInt(hex, 16));
      } catch {
        return "";
      }
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      try {
        return String.fromCodePoint(parseInt(dec, 10));
      } catch {
        return "";
      }
    });
}

export function extractUrlsFromPrompt(rawText) {
  const urls = [];
  const seen = new Set();
  const re = /@url\s+(https?:\/\/[^\s<>"'`]+)|@(https?:\/\/[^\s<>"'`]+)/gi;
  for (const m of String(rawText || "").matchAll(re)) {
    const raw = (m[1] || m[2] || "").replace(/[.,;!?)]+$/, "");
    if (raw && !seen.has(raw)) {
      seen.add(raw);
      urls.push(raw);
      if (urls.length >= 3) break;
    }
  }
  return urls;
}

export function stripHtmlToReadableText(html) {
  const src = String(html || "");
  const titleMatch = src.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? decodeHtmlEntities(titleMatch[1]).replace(/\s+/g, " ").trim() : "";

  let cleaned = src
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|svg|iframe|canvas|nav|footer|aside)\b[^>]*>[\s\S]*?<\/\1>/gi, "\n")
    .replace(/<(?:br|hr)\s*\/?>/gi, "\n")
    .replace(/<\/(?:p|div|li|tr|h[1-6]|pre|code|section|article|blockquote)>/gi, "\n")
    .replace(/<[^>]+>/g, " ");

  cleaned = decodeHtmlEntities(cleaned)
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return { title, text: cleaned };
}

export async function fetchUrlContext(rawUrl, { maxChars = 7000 } = {}) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || "").trim());
  } catch {
    return { ok: false, url: rawUrl, error: "URL không hợp lệ." };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, url: rawUrl, error: "Chỉ hỗ trợ giao thức http:// hoặc https://." };
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(parsed.href, {
      signal: ctrl.signal,
      headers: {
        "User-Agent": "GeminiWebAntigravityIDE/4.4 (+local-docs-reader)",
        Accept: "text/html,application/json,text/plain,text/markdown,*/*;q=0.8"
      }
    });
    if (!res.ok) {
      return { ok: false, url: parsed.href, error: `HTTP ${res.status} ${res.statusText}` };
    }
    const contentType = String(res.headers.get("content-type") || "").toLowerCase();
    let rawBody = "";
    if (res.body && typeof res.body.getReader === "function") {
      const reader = res.body.getReader();
      const chunks = [];
      let total = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done || !value) break;
          const remaining = MAX_FETCH_BYTES - total;
          if (value.byteLength >= remaining) {
            chunks.push(Buffer.from(value.subarray(0, remaining)));
            total += remaining;
            await reader.cancel().catch(() => {});
            break;
          }
          chunks.push(Buffer.from(value));
          total += value.byteLength;
        }
      } finally {
        reader.releaseLock();
      }
      rawBody = Buffer.concat(chunks, total).toString("utf8");
    } else {
      const buf = Buffer.from(await res.arrayBuffer());
      const sliced = buf.length > MAX_FETCH_BYTES ? buf.subarray(0, MAX_FETCH_BYTES) : buf;
      rawBody = sliced.toString("utf8");
    }

    let title = parsed.hostname + parsed.pathname;
    let bodyText = rawBody;
    if (contentType.includes("text/html") || /<!doctype\s+html|<html\b/i.test(rawBody.slice(0, 400))) {
      const stripped = stripHtmlToReadableText(rawBody);
      if (stripped.title) title = stripped.title;
      bodyText = stripped.text;
    } else if (contentType.includes("application/json")) {
      bodyText = summarizeJsonContent(parsed.pathname || "response.json", rawBody, { maxChars }).summary;
    }

    const finalText =
      bodyText.length > maxChars
        ? `${bodyText.slice(0, maxChars)}\n...[đã rút gọn trang web ở ${maxChars} ký tự]`
        : bodyText;

    return { ok: true, url: parsed.href, title, chars: finalText.length, text: finalText };
  } catch (err) {
    return {
      ok: false,
      url: parsed.href,
      error: err?.name === "AbortError" ? "Quá thời gian tải trang (10s)." : err?.message || String(err)
    };
  } finally {
    clearTimeout(timer);
  }
}

export function summarizeCsvContent(fileName, rawContent, { maxChars = 6000 } = {}) {
  const lines = String(rawContent || "").replace(/\r\n/g, "\n").split("\n").filter((l) => l.trim().length > 0);
  if (lines.length === 0) return { kind: "csv", summary: `[CSV ${fileName}]: Tệp trống.` };

  const sep = lines[0].includes("\t") && !lines[0].includes(",") ? "\t" : ",";
  const headers = lines[0].split(sep).map((h) => h.trim().replace(/^"|"$/g, ""));
  const dataRows = lines.slice(1);
  const headRows = dataRows.slice(0, 8);
  const tailRows = dataRows.length > 10 ? dataRows.slice(-3) : [];

  const parts = [
    `[TỔNG HỢP TỆP CSV: ${fileName}]`,
    `- Tổng số dòng dữ liệu: ${dataRows.length} | Số cột: ${headers.length}`,
    `- Các cột: ${headers.slice(0, 30).join(" | ")}`,
    `- 8 dòng đầu:\n${headRows.join("\n")}`
  ];
  if (tailRows.length > 0) {
    parts.push(`- 3 dòng cuối:\n${tailRows.join("\n")}`);
  }
  const out = parts.join("\n\n");
  return {
    kind: "csv",
    stats: { rows: dataRows.length, cols: headers.length },
    summary: out.length > maxChars ? `${out.slice(0, maxChars)}\n...[đã rút gọn]` : out
  };
}

export function summarizeLogContent(fileName, rawContent, { maxChars = 6000 } = {}) {
  const lines = String(rawContent || "").replace(/\r\n/g, "\n").split("\n");
  const total = lines.length;
  const errCounts = new Map();
  let errorLines = 0;
  let warnLines = 0;

  for (const line of lines) {
    if (/\b(ERROR|FATAL|EXCEPTION|UNCAUGHT|TRACEBACK|FAIL(?:ED)?|CRITICAL)\b/i.test(line)) {
      errorLines++;
      const normalized = line
        .replace(/\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?\b/g, "<TS>")
        .replace(/\b\d{2}:\d{2}:\d{2}\b/g, "<TIME>")
        .replace(/\b0x[0-9a-f]+\b/gi, "<HEX>")
        .trim()
        .slice(0, 180);
      if (normalized) errCounts.set(normalized, (errCounts.get(normalized) || 0) + 1);
    } else if (/\bWARN(?:ING)?\b/i.test(line)) {
      warnLines++;
    }
  }

  const topErrors = [...errCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 12)
    .map(([sig, cnt]) => `- (×${cnt}) ${sig}`);

  const tail = lines.slice(-25).join("\n");
  const parts = [
    `[TỔNG HỢP TỆP LOG: ${fileName}]`,
    `- Tổng dòng: ${total} | Dòng ERROR/Exception: ${errorLines} | Dòng WARN: ${warnLines}`
  ];
  if (topErrors.length > 0) {
    parts.push(`- Top mẫu lỗi xuất hiện nhiều nhất:\n${topErrors.join("\n")}`);
  }
  parts.push(`- 25 dòng cuối cùng:\n${tail}`);

  const out = parts.join("\n\n");
  return {
    kind: "log",
    stats: { lines: total, errors: errorLines, warnings: warnLines },
    summary: out.length > maxChars ? `${out.slice(0, maxChars)}\n...[đã rút gọn]` : out
  };
}

export function summarizeJsonContent(fileName, rawContent, { maxChars = 6000 } = {}) {
  const raw = String(rawContent || "");
  if (raw.length <= maxChars) {
    return { kind: "json", stats: { chars: raw.length }, summary: `[JSON: ${fileName}]\n${raw}` };
  }
  try {
    const parsed = JSON.parse(raw);
    const describe = (val, depth = 0) => {
      if (val === null) return "null";
      if (Array.isArray(val)) {
        const sample = val.length > 0 && depth < 2 ? describe(val[0], depth + 1) : "";
        return `Array(${val.length})${sample ? ` [mẫu: ${sample}]` : ""}`;
      }
      if (typeof val === "object") {
        const keys = Object.keys(val);
        if (depth >= 2) return `Object{${keys.slice(0, 8).join(", ")}${keys.length > 8 ? ", ..." : ""}}`;
        const inner = keys
          .slice(0, 18)
          .map((k) => `${k}: ${describe(val[k], depth + 1)}`)
          .join(", ");
        return `{ ${inner}${keys.length > 18 ? `, ...(+${keys.length - 18} keys)` : ""} }`;
      }
      if (typeof val === "string") return val.length > 50 ? `"${val.slice(0, 50)}..."` : JSON.stringify(val);
      return String(val);
    };
    const schema = describe(parsed, 0);
    const out = `[TỔNG HỢP JSON LỚN: ${fileName} (${raw.length} ký tự)]\n- Cấu trúc/Schema:\n${schema}\n\n- Đoạn đầu mẫu:\n${raw.slice(0, 1800)}`;
    return {
      kind: "json",
      stats: { chars: raw.length },
      summary: out.length > maxChars ? `${out.slice(0, maxChars)}\n...[đã rút gọn]` : out
    };
  } catch (err) {
    return {
      kind: "json",
      stats: { chars: raw.length, invalid: true },
      summary: `[JSON LỖI CÚ PHÁP: ${fileName}] (${err?.message || err})\n${raw.slice(0, 2000)}`
    };
  }
}

export function summarizeDataFile(fileName, rawContent, { maxChars = 6000 } = {}) {
  const lower = String(fileName || "").toLowerCase();
  if (lower.endsWith(".csv") || lower.endsWith(".tsv")) {
    return summarizeCsvContent(fileName, rawContent, { maxChars });
  }
  if (lower.endsWith(".log") || /\blog\b/i.test(lower)) {
    return summarizeLogContent(fileName, rawContent, { maxChars });
  }
  if (lower.endsWith(".json")) {
    return summarizeJsonContent(fileName, rawContent, { maxChars });
  }
  const raw = String(rawContent || "");
  if (raw.length <= maxChars) {
    return { kind: "text", stats: { chars: raw.length }, summary: `[Tệp đính kèm: ${fileName}]\n${raw}` };
  }
  const head = raw.slice(0, Math.floor(maxChars * 0.65));
  const tail = raw.slice(-Math.floor(maxChars * 0.25));
  return {
    kind: "text",
    stats: { chars: raw.length },
    summary: `[TỔNG HỢP TỆP LỚN: ${fileName} (${raw.length} ký tự)]\n${head}\n\n...[đã rút gọn phần giữa]...\n\n${tail}`
  };
}
