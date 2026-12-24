/**
 * Token Optimizer & Parent->Child Context Digest Builder
 * Giảm 40-65% lượng token gửi sang Gemini Web mà vẫn giữ đủ ngữ cảnh cốt lõi.
 */

export function estimateTokens(text) {
  const len = String(text ?? "").length;
  return len === 0 ? 0 : Math.ceil(len / 3.6);
}

/**
 * Phiên bản đặc tả công cụ siêu gọn cho Khung Chat Con (Child Worker)
 * Tiết kiệm ~60% token so với BASE_TOOLS_SPEC đầy đủ.
 */
export const COMPACT_TOOLS_SPEC = `Bạn là **Child Worker Agent** chạy song song trên khung chat con của Gemini Web Antigravity IDE.
${
  process.platform === "win32"
    ? "Môi trường: Windows (cmd.exe) — KHÔNG dùng ls/cat/grep/rm."
    : `Môi trường: ${process.platform}.`
}
Xuất thẻ XML trong khối \`\`\`xml ... \`\`\`:
- \`<list_dir path="." depth="2" />\` | \`<search_files query="..." path="." />\` | \`<read_file path="..." start="1" end="250" />\`
- \`<write_file path="...">...</write_file>\` | \`<replace_in_file path="..."><<<<<<< SEARCH\\n...\\n=======\\n...\\n>>>>>>> REPLACE</replace_in_file>\`
- \`<run_command background="false">...</run_command>\` | \`<learn_lesson category="bug|pattern|env|style">...</learn_lesson>\`
QUY TẮC:
1) CHỈ đọc/sửa các tệp trong phạm vi được giao (KHÔNG đụng chạm tệp của worker khác).
2) Ghi mã nguồn hoàn chỉnh trực tiếp xuống đĩa bằng \`<write_file>\` / \`<replace_in_file>\`, KHÔNG rút gọn kiểu \`// ... existing code\`.
3) Gọi xong công cụ thì dừng chờ kết quả; khi xong việc, báo cáo ngắn gọn trong 3-5 dòng (không gọi thêm công cụ).`;

/**
 * Rút gọn đầu ra công cụ dài (log, file lớn) theo kiểu giữ đầu (68%) + giữ đuôi (27%)
 * để luôn giữ được thông báo lỗi ở cuối mà tiết kiệm token tối đa.
 */
export function compactToolOutput(rawOutput, { maxChars = 6500 } = {}) {
  const s = String(rawOutput ?? "")
    .replace(/\r\n/g, "\n")
    .replace(/\n{4,}/g, "\n\n\n")
    .replace(/[ \t]+\n/g, "\n");

  if (s.length <= maxChars) {
    return { text: s, savedChars: Math.max(0, String(rawOutput ?? "").length - s.length) };
  }

  const headLen = Math.floor(maxChars * 0.68);
  const tailLen = Math.floor(maxChars * 0.27);
  const omitted = s.length - headLen - tailLen;
  const compacted = `${s.slice(0, headLen)}\n\n...[đã tối ưu rút gọn ${omitted} ký tự ở giữa để tiết kiệm token]...\n\n${s.slice(-tailLen)}`;
  return {
    text: compacted,
    savedChars: Math.max(0, String(rawOutput ?? "").length - compacted.length)
  };
}

/**
 * Rút gọn toàn bộ prompt trước khi gửi nếu vượt quá ngân sách ký tự mục tiêu.
 */
export function normalizePromptWhitespace(promptText) {
  const raw = String(promptText ?? "");
  const cleaned = raw
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return {
    text: cleaned,
    savedChars: Math.max(0, raw.length - cleaned.length),
    tokens: estimateTokens(cleaned)
  };
}

const SUBAGENT_ROLE_HINTS = {
  researcher: "Vai trò: RESEARCHER SUB-AGENT (chỉ đọc). Dùng <read_many_files>/<search_files> khảo sát nhanh, KHÔNG sửa tệp; trả về bản tóm tắt cấu trúc & vị trí dòng ngắn gọn.",
  ui: "Vai trò: FRONTEND/UI SUB-AGENT. Chuyên HTML/CSS/Layout/Interaction mượt đẹp, khớp ID/class và không vỡ Flexbox.",
  backend: "Vai trò: BACKEND/API SUB-AGENT. Chuyên Node.js/API/WebSocket/DB an toàn, trả JSON chuẩn và xử lý lỗi sạch.",
  tester: "Vai trò: TESTER SUB-AGENT. Chạy lệnh kiểm chứng cú pháp/test/audit, liệt kê rõ PASS/FAIL và dòng lỗi cụ thể.",
  fixer: "Vai trò: BUG-FIXER SUB-AGENT. Tìm nguyên nhân gốc và sửa dứt điểm bằng <replace_in_file>, rồi kiểm chứng lại.",
  coder: "Vai trò: CODER SUB-AGENT. Triển khai mã nguồn hoàn chỉnh, sạch sẽ vào đúng các tệp được giao."
};

/**
 * Tạo gói Ngữ cảnh Chia sẻ (Context Digest) siêu gọn từ Khung Chat Mẹ -> Khung Chat Con.
 * Giữ đủ mục tiêu cha, vai trò chuyên trách, stack/quy ước dự án, bài học liên quan và ranh giới tệp sở hữu.
 */
export function buildParentContextDigest({
  parentTask = "",
  workerName = "worker",
  workerRole = "coder",
  workerTask = "",
  ownedFiles = [],
  otherOwnedFiles = [],
  memory = null,
  repoMapText = "",
  maxRepoMapChars = 1100
} = {}) {
  const parts = [COMPACT_TOOLS_SPEC];
  const roleKey = String(workerRole || "coder").toLowerCase();
  const roleHint = SUBAGENT_ROLE_HINTS[roleKey] || SUBAGENT_ROLE_HINTS.coder;

  const ctxLines = [
    `[NGỮ CẢNH TỪ KHUNG CHAT MẸ — SUB-AGENT: ${workerName} (${roleKey.toUpperCase()})]`,
    `- ${roleHint}`,
    `- Mục tiêu chung của khung chat mẹ: ${String(parentTask || workerTask).slice(0, 320)}`
  ];

  if (memory) {
    const mem = memory.getMemory();
    if (mem.profile?.summary) {
      ctxLines.push(`- Stack & Quy ước dự án: ${mem.profile.summary}`);
    }
    if (mem.profile?.verifyCommands?.length) {
      ctxLines.push(`- Lệnh kiểm chứng: ${mem.profile.verifyCommands.join(" | ")}`);
    }
    const lessons = memory.selectRelevantLessons({
      query: `${workerTask} ${ownedFiles.join(" ")}`,
      activeFile: ownedFiles[0] || "",
      limit: 4
    });
    if (lessons.length > 0) {
      ctxLines.push(`- Bài học dự án:\n${lessons.map((l) => `  * [${l.category}] ${l.lesson}`).join("\n")}`);
    }
  }

  if (ownedFiles.length > 0) {
    ctxLines.push(`- PHẠM VI TỆP ĐƯỢC PHÉP GHI/SỬA: ${ownedFiles.join(", ")}`);
  }
  if (otherOwnedFiles.length > 0) {
    ctxLines.push(`- TỆP CỦA WORKER KHÁC (KHÔNG ĐƯỢC SỬA): ${otherOwnedFiles.join(", ")}`);
  }
  parts.push(ctxLines.join("\n"));

  if (repoMapText) {
    const trimmedMap =
      repoMapText.length > maxRepoMapChars
        ? `${repoMapText.slice(0, maxRepoMapChars)}\n...[rút gọn Repo Map]`
        : repoMapText;
    parts.push(trimmedMap);
  }

  parts.push(`[NHIỆM VỤ RIÊNG CỦA WORKER "${workerName}"]\n${workerTask}`);
  return normalizePromptWhitespace(parts.join("\n\n"));
}
