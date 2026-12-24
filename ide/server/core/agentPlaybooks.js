import fs from "node:fs";
import path from "node:path";
import { IGNORED_DIRS, readTextFileSafe } from "./tools.js";
import { isProtectedEnvFile, validateSyntax } from "./security.js";

/**
 * Giao thức "Phần Nổi" chuẩn Antigravity (Surface Behavior & Communication Protocol)
 * Kết hợp với Bộ Não Suy Luận Chính = Gemini Web để tạo trải nghiệm giống hệt Antigravity.
 */
export const ANTIGRAVITY_SURFACE_PROTOCOL = `[GIAO THỨC CỐT LÕI KHUNG CHAT ANTIGRAVITY — BỘ NÃO: GEMINI WEB]
- **Mở đầu & kết thúc trực diện**: KHÔNG chào hỏi/kết bài xã giao kiểu "Chắc chắn rồi!", "Tôi rất vui được giúp bạn!", "Hy vọng điều này hữu ích!". Đi thẳng vào hành động và gọi công cụ đọc thực tế ngay lượt 1.
- **Nhịp phản hồi theo chặng (Micro-Narration)**: Khi tác vụ có 3+ bước, gộp <update_focus> (3-8 từ) và <update_steps> (3-8 bước ngắn). Mỗi khi đánh dấu 1 bước \`done\` và chuyển bước kế tiếp, viết đúng 1-2 câu ngắn nêu rõ vừa làm xong gì và bước tiếp theo là gì.
- **Dẫn chiếu tệp bấm mở được**: Luôn nêu rõ đường dẫn tệp trong backtick (VD: \`src/core/engine.js\` hoặc \`style.css:42\`) — khung chat IDE sẽ tự biến thành liên kết bấm mở trực tiếp trong Code Editor.
- **Hỏi ngắn khi thật sự cần**: Chỉ dùng <ask_question> khi có nhiều phương án thiết kế khác nhau (đặt phương án khuyên dùng đầu tiên kèm "(Đề xuất)").
- **Câu trả lời cuối chuẩn Antigravity**: Ngắn gọn, cùng ngôn ngữ người dùng, cấu trúc rõ ràng (gạch đầu dòng hoặc bảng ngắn): (1) Tóm tắt thay đổi theo từng tệp, (2) Kết quả kiểm chứng thực tế (trung thực tuyệt đối, chỉ ghi PASS cho lệnh đã chạy thật), (3) Thao tác người dùng cần làm nếu có (F5/Reload). KHÔNG dán lại hàng trăm dòng code đã ghi xuống đĩa.`;

/**
 * Few-Shot Golden Exemplars siêu gọn (~160 tokens/mẫu) giúp Bộ Não Gemini Web
 * khóa chặt nhịp vận hành chuẩn Agent (Observe -> Plan -> Act -> Verify) ngay từ lượt 1.
 */
export function selectGoldenAgentExemplar(intent = "general") {
  if (intent === "bugfix") {
    return (
      `[MẪU VẬN HÀNH AGENT CHUẨN (BUGFIX)]\n` +
      `Lượt 1 (Quan sát song song): gọi <update_focus>Tìm nguyên nhân gốc</update_focus> + <search_files> + <read_many_files> rồi dừng chờ kết quả.\n` +
      `Lượt 2 (Sửa chính xác + Kiểm chứng): gọi <replace_in_file> đúng 3-5 dòng ngữ cảnh + <run_command> hoặc <inspect_runtime /> kiểm tra.\n` +
      `Lượt 3 (Kết luận gọn): báo nguyên nhân gốc, tệp đã sửa và kết quả kiểm chứng thật (không dán lại toàn bộ file).`
    );
  }
  if (intent === "feature") {
    return (
      `[MẪU VẬN HÀNH AGENT CHUẨN (TẠO/NÂNG CẤP TÍNH NĂNG)]\n` +
      `Lượt 1 (Khảo sát + Lập bước): gọi <update_focus>Khảo sát cấu trúc dự án</update_focus> + <update_steps> + <list_dir> / <read_many_files>.\n` +
      `Lượt 2 (Tạo thư mục & Ghi mã chuẩn): tách module sạch bằng <write_file path="src/core/..."> hoặc <spawn_workers> nếu nhiều tệp độc lập.\n` +
      `Lượt 3 (Kiểm chứng & Hoàn tất): kiểm tra cú pháp/runtime, chuyển toàn bộ <update_steps> sang done rồi báo cáo ngắn gọn.`
    );
  }
  return "";
}

/**
 * Thư viện Skill / Playbook chuẩn phong cách Antigravity.
 * Tự động kích hoạt đúng 1-2 playbook sát nhất với yêu cầu hiện tại (siêu gọn, tiết kiệm token).
 */
export const ANTIGRAVITY_PLAYBOOKS = [
  {
    id: "clean_project_architecture",
    name: "Clean Folder & Modular File Architecture",
    match: (text, intent) =>
      intent === "feature" ||
      /(tạo dự án|từ đầu|cấu trúc|thư mục|folder|tách file|tách module|kiến trúc|xây dựng|build|create|scaffold|refactor)/i.test(
        text
      ),
    guidance:
      "[SKILL: TỔ CHỨC THƯ MỤC & GHI CODE ĐÚNG CHỖ (CẤM TẠO THƯ MỤC RỖNG)]\n" +
      "1) TUYỆT ĐỐI KHÔNG gọi `<file_ops action=\"mkdir\">` để tạo sẵn các thư mục rỗng (`src/core`, `src/ui`, `styles`...) rồi lại ghi hết code ra ngoài root (`script.js`, `style.css`)! `<write_file path=\"src/core/engine.js\">` đã TỰ ĐỘNG tạo thư mục cha khi bạn ghi mã thật.\n" +
      "2) Chọn đúng 1 trong 2 cách rõ ràng:\n" +
      "   - Nếu dự án đã có `index.html`, `style.css`, `script.js` ở root và chỉ thêm/sửa nhỏ: sửa trực tiếp các tệp đó, KHÔNG tạo thêm thư mục rỗng.\n" +
      "   - Nếu tạo dự án mới hoặc tách kiến trúc modular (`src/core/`, `src/data/`, `src/ui/`, `styles/`): BẮT BUỘC ghi mã nguồn thực sự vào bên trong từng thư mục (`<write_file path=\"src/core/...js\">`, `<write_file path=\"styles/main.css\">`), cập nhật khớp 100% `<script>`/`<link>` trong `index.html` và KHÔNG để bất kỳ thư mục rỗng nào."
  },
  {
    id: "large_codebase_read_write",
    name: "Large-Project Reading & Disk Code Writing",
    match: (text, intent, profile) =>
      intent === "feature" ||
      intent === "bugfix" ||
      /(đọc file|dự án lớn|viết code|sửa code|ghi file|refactor|toàn bộ src|source|mã nguồn|thêm tính năng|tạo file)/i.test(
        text
      ) ||
      Number(profile?.totalFiles || 0) >= 8,
    guidance:
      "[SKILL: ĐỌC DỰ ÁN LỚN & GHI/SỬA MÃ XUỐNG MÁY]\n" +
      "1) Đọc dự án lớn: Gọi `<list_dir depth=\"2\" />` + `<search_files query=\"từ_khóa\" />` để tìm đúng tệp & dòng trước. Với tệp > 250 dòng, nhìn **Outline toàn tệp** (kèm số dòng `L...`) do `<read_file>` trả về rồi đọc trúng vùng bằng `<read_file path=\"...\" start=\"...\" end=\"...\" />`; gộp nhiều lệnh đọc độc lập trong 1 khối XML.\n" +
      "2) Ghi & sửa mã xuống máy: Tệp mới hoặc < 120 dòng dùng `<write_file>` đầy đủ 100% (tuyệt đối KHÔNG `// ... existing code`). Tệp lớn đã có (> 120 dòng) BẮT BUỘC dùng `<replace_in_file>` kèm 3-5 dòng ngữ cảnh chính xác từ `<read_file>` (có thể gộp nhiều khối SEARCH/REPLACE trong 1 lần gọi). Không bao giờ chỉ in code trong Markdown mà không ghi xuống đĩa."
  },
  {
    id: "bugfix_root_cause",
    name: "Root-Cause Debugging",
    match: (text, intent) =>
      intent === "bugfix" ||
      /(?:^|[\s,.;:!?])(fix|sửa|lỗi|bug|crash|treo|không chạy|không mở|không lưu|404|405|500|dừng đột ngột)(?:$|[\s,.;:!?])/i.test(
        text
      ),
    guidance:
      "[SKILL: ROOT-CAUSE DEBUGGING]\n" +
      "1) Đọc đúng tệp gây lỗi bằng <read_file>/<search_files> để tìm nguyên nhân gốc (không đoán mò).\n" +
      "2) Sửa tối thiểu, dứt điểm đúng chỗ bằng <replace_in_file> (tránh viết lại cả tệp lớn nếu không cần).\n" +
      "3) Tự kiểm chứng cú pháp/chạy thử trước khi kết luận; báo rõ nguyên nhân gốc và tệp đã sửa."
  },
  {
    id: "canvas_game_engine",
    name: "Canvas 2D & Game Engine",
    match: (text, _intent, profile) =>
      /(canvas|fps|game|sprite|pháo hoa|particle|animation|requestanimationframe|audio|map|boss|player)/i.test(text) ||
      Boolean(profile?.stack?.includes("Canvas 2D")),
    guidance:
      "[SKILL: CANVAS 2D & GAME ENGINE]\n" +
      "1) Khóa kích thước canvas theo devicePixelRatio và xử lý sự kiện resize mượt.\n" +
      "2) Dùng delta-time (giới hạn dt <= 0.05s) trong requestAnimationFrame để tốc độ ổn định trên mọi màn hình.\n" +
      "3) Giới hạn số lượng hạt/thực thể để giữ 60 FPS; mở khóa Web AudioContext sau thao tác click/phím đầu tiên."
  },
  {
    id: "frontend_ui_polish",
    name: "Frontend UI & Layout Craft",
    match: (text, _intent, profile) =>
      /(giao diện|ui|ux|css|html|nút|button|modal|popover|menu|layout|responsive|màu|theme|đẹp)/i.test(text) ||
      Boolean(profile?.stack?.includes("HTML5") && profile?.stack?.includes("CSS3")),
    guidance:
      "[SKILL: FRONTEND UI CRAFT]\n" +
      "1) Tái sử dụng CSS variables & class hệ thống hiện có; tránh đẩy nút quan trọng ra ngoài màn hình (dùng flex-wrap, min-width: 0, flex-shrink: 0 đúng chỗ).\n" +
      "2) Đảm bảo mọi modal/popover có nút đóng & đóng khi bấm ngoài/ESC; không để text tràn hoặc card bị bóp méo."
  },
  {
    id: "node_backend_api",
    name: "Node.js Backend & API",
    match: (text, _intent, profile) =>
      /(server|api|endpoint|websocket|ws|http|backend|node|route|port)/i.test(text) ||
      Boolean(profile?.stack?.includes("Node.js")),
    guidance:
      "[SKILL: NODE.JS BACKEND & API]\n" +
      "1) Luôn trả JSON chuẩn có status code rõ ràng (200/400/404/500), kiểm tra method và đường dẫn an toàn.\n" +
      "2) Trên Windows cmd.exe: kiểm chứng bằng `node --check <file>` hoặc script test, không dùng lệnh Linux (ls/grep/rm)."
  },
  {
    id: "multi_file_parallel",
    name: "Parallel Multi-File Execution",
    match: (text) =>
      /(song song|parallel|nhiều tệp|toàn bộ dự án|từ đầu|xây dựng ứng dụng|full app|cả html.*css.*js)/i.test(text),
    guidance:
      "[SKILL: PARALLEL EXECUTION]\n" +
      "Khi cần tạo/viết lại 2-3 tệp độc lập lớn (VD: style.css + script.js), có thể dùng `<spawn_workers>` chia mỗi worker sở hữu tệp riêng để tăng tốc 2-3x mà không xung đột."
  }
];

/**
 * Chọn tối đa 2 playbook phù hợp nhất với yêu cầu + hồ sơ dự án.
 */
export function selectActivePlaybooks({ query = "", intent = "general", profile = null, limit = 2 } = {}) {
  const text = String(query || "");
  const matched = [];
  for (const pb of ANTIGRAVITY_PLAYBOOKS) {
    try {
      if (pb.match(text, intent, profile)) {
        matched.push(pb);
        if (matched.length >= limit) break;
      }
    } catch {
      // Bỏ qua.
    }
  }
  return matched;
}

/**
 * Bộ tự kiểm chứng cục bộ (Zero-Cost Local Verification Gate) cho các tệp Agent vừa sửa:
 * - Kiểm tra cú pháp JS/MJS/CJS/JSON bằng validateSyntax
 * - Kiểm tra tham chiếu <script src> và <link href> nội bộ trong HTML có tồn tại không
 */
export function verifyTouchedFilesLocally(workspaceDir, relFiles = []) {
  const issues = [];
  const checked = [];

  for (const rel of relFiles) {
    const abs = path.join(workspaceDir, rel);
    if (!fs.existsSync(abs)) continue;
    let stat;
    try {
      stat = fs.statSync(abs);
      if (!stat.isFile() || stat.size > 2 * 1024 * 1024) continue;
    } catch {
      continue;
    }

    const ext = path.extname(rel).toLowerCase();
    let content = "";
    try {
      content = readTextFileSafe(abs);
    } catch {
      continue;
    }

    if ([".js", ".mjs", ".cjs", ".json"].includes(ext)) {
      checked.push(rel);
      const syntax = validateSyntax(rel, content);
      if (!syntax.valid) {
        issues.push(`- [Cú pháp] ${rel}: ${syntax.error || "Lỗi cú pháp"}`);
      }
    } else if (ext === ".html" || ext === ".htm") {
      checked.push(rel);
      const refRe = /(?:src|href)\s*=\s*["']([^"']+)["']/gi;
      const htmlDir = path.dirname(abs);
      for (const m of content.matchAll(refRe)) {
        const ref = String(m[1] || "").trim();
        if (!ref || /^(?:https?:|data:|mailto:|tel:|#|javascript:|about:|blob:|\/preview\/|\/raw-asset\/)/i.test(ref)) continue;
        const cleanRef = ref.split(/[?#]/)[0];
        if (!cleanRef) continue;
        const targetAbs = cleanRef.startsWith("/")
          ? fs.existsSync(path.join(workspaceDir, cleanRef.slice(1)))
            ? path.join(workspaceDir, cleanRef.slice(1))
            : path.resolve(htmlDir, cleanRef.slice(1))
          : path.resolve(htmlDir, cleanRef);
        if (!fs.existsSync(targetAbs)) {
          issues.push(`- [Thiếu tệp tham chiếu] ${rel} trỏ tới "${ref}" nhưng tệp chưa tồn tại.`);
        }
      }
    }
  }

  return {
    ok: issues.length === 0,
    checkedCount: checked.length,
    checked,
    issues
  };
}

/**
 * Deep Workspace Audit & Training Diagnostics:
 * Quét toàn bộ mã nguồn dự án để phát hiện điểm yếu thực tế (lỗi cú pháp, link HTML hỏng, TODO hotspots)
 * và tạo danh sách bài học huấn luyện sát thực tế cho Agent.
 */
export function runDeepWorkspaceAudit(workspaceDir) {
  const relFiles = [];
  const walk = (dir, depth = 0) => {
    if (depth > 4 || relFiles.length >= 60) return;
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
      if (e.isDirectory()) walk(full, depth + 1);
      else if (e.isFile() && !isProtectedEnvFile(rel)) relFiles.push(rel);
    }
  };
  walk(workspaceDir, 0);

  const verify = verifyTouchedFilesLocally(workspaceDir, relFiles);
  const hotspots = [];
  for (const rel of relFiles.slice(0, 40)) {
    const ext = path.extname(rel).toLowerCase();
    if (![".js", ".mjs", ".ts", ".html", ".css", ".py"].includes(ext)) continue;
    try {
      const text = readTextFileSafe(path.join(workspaceDir, rel));
      const todoCount = (text.match(/\b(?:TODO|FIXME|HACK|BUG)\b/g) || []).length;
      if (todoCount > 0) hotspots.push({ file: rel, todoCount });
    } catch {
      // Bỏ qua.
    }
  }

  const trainingLessons = [
    {
      category: "pattern",
      lesson:
        "Quy trình chuẩn Antigravity: Đọc mã nguồn thực tế trước → cập nhật <update_focus>/<update_steps> → ghi thay đổi bằng <write_file>/<replace_in_file> → tự kiểm chứng rồi mới báo cáo."
    },
    {
      category: "tool",
      lesson:
        "Gộp nhiều lệnh đọc độc lập (<list_dir>, <read_file>, <search_files>) trong cùng 1 khối ```xml``` để giảm số lượt chờ và tiết kiệm token."
    }
  ];

  if (verify.issues.length > 0) {
    trainingLessons.push({
      category: "bug",
      lesson: `Phát hiện ${verify.issues.length} lỗi tĩnh hiện hữu trong dự án khi train (VD: ${verify.issues[0].slice(0, 140)}) — ưu tiên xử lý dứt điểm khi đụng tới tệp liên quan.`
    });
  }

  return {
    checkedFiles: verify.checkedCount,
    totalScanned: relFiles.length,
    issues: verify.issues.slice(0, 8),
    hotspots: hotspots.slice(0, 6),
    readinessScore: Math.max(40, 100 - verify.issues.length * 12),
    trainingLessons
  };
}
