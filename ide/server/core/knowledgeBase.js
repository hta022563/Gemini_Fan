import { EXTRA_KNOWLEDGE_CARDS } from "./knowledgeBaseExtra.js";

/**
 * Kho Kinh Nghiệm Kỹ Thuật chuẩn Antigravity (Local RAG / BM25-style Retriever)
 * Chứa 100 thẻ kinh nghiệm thực chiến xuyên suốt 22 chuyên mục kỹ thuật phần mềm.
 * Chỉ truy xuất top 3 thẻ sát nhất theo ngữ cảnh mỗi lượt -> thông minh vượt trội mà KHÔNG phình token.
 */

export const CORE_KNOWLEDGE_CARDS = [
  // --- 1. ĐỌC DỰ ÁN LỚN & ĐIỀU HƯỚNG MÃ NGUỒN ---
  {
    id: "kb_nav_large_repo",
    domain: "navigation",
    tags: ["dự án lớn", "đọc file", "src", "codebase", "repo", "cấu trúc", "tìm", "search", "explore", "module"],
    stack: [],
    title: "Điều hướng dự án lớn theo phễu (Funnel Navigation)",
    rule: "Luôn đi theo phễu: <list_dir depth=\"2\"> → <search_files query=\"symbol\"> → <read_file start=\"L-15\" end=\"L+100\">. Tuyệt đối không đọc tuần tự toàn bộ tệp nghìn dòng khi chỉ cần sửa 1 hàm."
  },
  {
    id: "kb_nav_outline_jump",
    domain: "navigation",
    tags: ["tệp dài", "outline", "dòng", "read_file", "analyze_file", "function", "class", "nhảy"],
    stack: [],
    title: "Dùng bản đồ Outline toàn tệp để nhảy đúng dòng",
    rule: "Khi <read_file> trả về [Outline toàn tệp] dạng L417:tenHam(), hãy đọc trực tiếp đoạn quanh dòng 417 thay vì đọc từng trang 250 dòng."
  },
  {
    id: "kb_nav_batch_reads",
    domain: "navigation",
    tags: ["nhanh", "tốc độ", "gộp", "batch", "nhiều file", "đọc", "so sánh"],
    stack: [],
    title: "Gộp nhiều lệnh đọc độc lập trong 1 lượt XML",
    rule: "Khi cần xem 3-5 tệp độc lập (VD: index.html, style.css, app.js), gọi tất cả <read_file>/<search_files> trong CÙNG 1 khối ```xml``` để giảm 3-5 lần thời gian chờ."
  },
  {
    id: "kb_nav_trace_callers",
    domain: "navigation",
    tags: ["refactor", "đổi tên", "signature", "tham số", "import", "export", "caller", "breaking"],
    stack: [],
    title: "Truy vết toàn bộ điểm gọi trước khi đổi chữ ký hàm",
    rule: "Trước khi đổi tên hàm, tham số hoặc kiểu trả về, luôn dùng <search_files> tìm mọi nơi gọi/import nó trên toàn dự án để cập nhật đồng bộ, tránh lỗi undefined ở tệp khác."
  },

  // --- 2. SỬA & GHI CODE XUỐNG MÁY CHÍNH XÁC ---
  {
    id: "kb_edit_surgical_replace",
    domain: "editing",
    tags: ["sửa", "edit", "replace_in_file", "tệp dài", "patch", "diff", "chính xác"],
    stack: [],
    title: "Sửa phẫu thuật bằng <replace_in_file> trên tệp dài",
    rule: "Với tệp > 120 dòng, luôn dùng <replace_in_file> với 3-5 dòng ngữ cảnh chính xác sao chép từ <read_file>. Có thể đặt nhiều khối SEARCH/REPLACE trong cùng 1 thẻ để sửa nhiều chỗ cùng lúc."
  },
  {
    id: "kb_edit_no_lazy_write",
    domain: "editing",
    tags: ["write_file", "ghi file", "viết code", "tạo file", "đầy đủ", "existing code", "cắt bớt"],
    stack: [],
    title: "Cấm tuyệt đối viết tắt lười biếng & bắt buộc ghi xuống đĩa",
    rule: "Khi dùng <write_file>, phải xuất 100% mã nguồn hoàn chỉnh (tuyệt đối không dùng // ... existing code). Không bao giờ chỉ in code ra Markdown mà quên gọi <write_file>/<replace_in_file>."
  },
  {
    id: "kb_edit_atomic_contract",
    domain: "editing",
    tags: ["html", "css", "js", "id", "class", "selector", "đồng bộ", "missing"],
    stack: ["HTML5", "CSS3", "JavaScript"],
    title: "Khớp hợp đồng ID/Class giữa HTML, CSS và JS",
    rule: "Mọi id/class được JS truy vấn bằng getElementById/querySelector phải tồn tại khớp 100% trong HTML; mọi file trong <script src> và <link href> phải tồn tại đúng đường dẫn tương đối."
  },
  {
    id: "kb_edit_parallel_workers",
    domain: "editing",
    tags: ["song song", "parallel", "nhiều tệp", "tăng tốc", "worker", "từ đầu", "full app"],
    stack: [],
    title: "Chia việc song song không xung đột qua <spawn_workers>",
    rule: "Khi tạo 2-3 tệp lớn độc lập (VD: style.css + engine.js + audio.js), dùng <spawn_workers> giao mỗi khung chat con sở hữu danh sách tệp riêng biệt để chạy nhanh gấp 2-3 lần."
  },

  // --- 3. DEBUG NGUYÊN NHÂN GỐC (ROOT-CAUSE DEBUGGING) ---
  {
    id: "kb_debug_reproduce_first",
    domain: "debugging",
    tags: ["fix", "lỗi", "bug", "crash", "treo", "không chạy", "sai", "debug", "exception", "error"],
    stack: [],
    title: "Tìm nguyên nhân gốc thay vì vá triệu chứng",
    rule: "Đọc kỹ thông báo lỗi + dòng code thực tế để xác định đúng nguyên nhân gốc (null reference, sai scope, sai route, race condition, stale state). Không bọc try/catch nuốt lỗi che giấu bug."
  },
  {
    id: "kb_debug_http_404_405",
    domain: "debugging",
    tags: ["404", "405", "500", "api", "fetch", "http", "method", "post", "get", "endpoint"],
    stack: ["Node.js", "Express"],
    title: "Chẩn đoán nhanh lỗi HTTP 404/405/500 trên Local Server",
    rule: "Lỗi 405 Method Not Allowed thường do route POST rơi xuống static file handler hoặc server cũ chưa restart. Kiểm tra đúng pathname, req.method và trả JSON 404 cho mọi /api/* không khớp."
  },
  {
    id: "kb_debug_race_async",
    domain: "debugging",
    tags: ["async", "await", "promise", "race", "đứng", "treo", "hang", "timeout", "stuck", "double"],
    stack: ["JavaScript", "Node.js", "TypeScript"],
    title: "Chống Race Condition & Promise treo vô hạn",
    rule: "Mọi Promise chờ sự kiện ngoài (WebSocket, modal, network) phải có timeout + cleanup timer. Dùng runId / AbortController để hủy phản hồi cũ nếu người dùng bắt đầu phiên mới."
  },
  {
    id: "kb_debug_state_sync",
    domain: "debugging",
    tags: ["state", "đồng bộ", "reload", "f5", "mất", "reset", "localstorage", "persist", "lưu"],
    stack: [],
    title: "Lưu bền vững trạng thái người dùng (Persistence)",
    rule: "Cài đặt quan trọng (workspace, theme, lựa chọn người dùng) phải được lưu xuống file JSON hoặc localStorage và khôi phục khi khởi động lại, tránh mất cấu hình khi F5 hoặc restart server."
  },

  // --- 4. FRONTEND UI/UX & CSS LAYOUT ---
  {
    id: "kb_ui_flex_overflow",
    domain: "frontend",
    tags: ["css", "flex", "layout", "mất nút", "tràn", "bóp méo", "squash", "responsive", "width", "overflow"],
    stack: ["CSS3", "HTML5", "Tailwind CSS"],
    title: "Chống bóp méo card & mất nút trong Flexbox",
    rule: "Trong flex container dọc có scroll, đặt `flex-shrink: 0` cho các item/card con để không bị ép bẹp. Trên thanh công cụ ngang, dùng `min-width: 0` cho phần co giãn và `flex-shrink: 0` cho cụm nút bấm bên phải."
  },
  {
    id: "kb_ui_popover_modal",
    domain: "frontend",
    tags: ["modal", "popover", "dropdown", "menu", "không đóng", "đóng", "click", "esc", "z-index"],
    stack: ["CSS3", "HTML5", "JavaScript"],
    title: "Vòng đời đóng/mở sạch cho Modal & Popover",
    rule: "Mọi popover/dropdown phải được đăng ký vào hàm closeAllPopovers(), đóng khi click ra ngoài, khi nhấn ESC và khi bấm lại nút mở. Kiểm tra z-index để không bị che khuất."
  },
  {
    id: "kb_ui_design_craft",
    domain: "frontend",
    tags: ["đẹp", "giao diện", "ui", "ux", "theme", "dark", "màu", "animation", "hover", "modern"],
    stack: ["CSS3", "HTML5", "Tailwind CSS"],
    title: "Thẩm mỹ UI hiện đại & Nhất quán Design Token",
    rule: "Dùng CSS variables (--bg, --surface, --accent, --border) thống nhất, khoảng trắng thoáng, phân cấp chữ rõ ràng, trạng thái hover/focus/disabled mượt và tương phản đạt chuẩn đọc dễ."
  },
  {
    id: "kb_ui_xss_escape",
    domain: "frontend",
    tags: ["innerhtml", "xss", "escape", "render", "markdown", "html", "an toàn"],
    stack: ["HTML5", "JavaScript"],
    title: "Chống XSS khi dựng DOM động",
    rule: "Ưu tiên textContent cho chuỗi thuần; nếu bắt buộc dùng innerHTML, luôn đi qua hàm escapeHtml() cho mọi dữ liệu từ người dùng, tên tệp hoặc output công cụ."
  },

  // --- 5. CANVAS 2D, GAME LOOP & WEB AUDIO ---
  {
    id: "kb_canvas_dpr_resize",
    domain: "canvas",
    tags: ["canvas", "dpr", "mờ", "blur", "resize", "màn hình", "2d", "game", "map"],
    stack: ["Canvas 2D"],
    title: "Chuẩn hóa Canvas 2D sắc nét theo devicePixelRatio",
    rule: "Khi resize canvas: đặt `canvas.width = Math.floor(w * dpr)`, `canvas.height = Math.floor(h * dpr)` (khóa `dpr = Math.min(window.devicePixelRatio || 1, 2)`) và gọi `ctx.setTransform(dpr, 0, 0, dpr, 0, 0)`."
  },
  {
    id: "kb_canvas_delta_fps",
    domain: "canvas",
    tags: ["fps", "lag", "giật", "particle", "pháo hoa", "animation", "requestanimationframe", "loop", "vòng lặp"],
    stack: ["Canvas 2D"],
    title: "Vòng lặp 60 FPS ổn định với Delta-Time & Object Cap",
    rule: "Tính `dt = Math.min((now - last) / 1000, 0.05)` để tránh nhảy bước khi đổi tab. Giới hạn số lượng hạt/đạn (object pool hoặc cap max particles) và tránh cấp phát mảng/gradient mới trong mỗi frame."
  },
  {
    id: "kb_audio_autoplay_unlock",
    domain: "canvas",
    tags: ["audio", "âm thanh", "sound", "webaudio", "audiocontext", "không kêu", "mute"],
    stack: ["Web Audio API"],
    title: "Mở khóa Web Audio API đúng chuẩn trình duyệt",
    rule: "Khởi tạo hoặc gọi `audioCtx.resume()` bên trong sự kiện tương tác người dùng đầu tiên (click/keydown/pointerdown) để tránh bị chính sách Autoplay của Chrome chặn tiếng."
  },
  {
    id: "kb_game_collision_state",
    domain: "canvas",
    tags: ["game", "va chạm", "collision", "boss", "player", "enemy", "hp", "score", "ai", "pathfinding"],
    stack: ["Canvas 2D"],
    title: "Tách biệt State Logic & Render trong Game",
    rule: "Tách rõ `update(dt)` (vật lý, va chạm AABB/circle, AI, spawn, điểm số) khỏi `render(ctx)` (vẽ nền, thực thể, HUD). Đảm bảo nút Restart reset sạch mọi timer, mảng thực thể và trạng thái bàn phím."
  },

  // --- 6. JAVASCRIPT / TYPESCRIPT / REACT / VITE ---
  {
    id: "kb_js_esm_imports",
    domain: "javascript",
    tags: ["import", "export", "esm", "module", "require", "node", "cannot find module", "extension"],
    stack: ["Node.js", "ESM", "JavaScript"],
    title: "Quy tắc ES Modules chuẩn trong Node.js",
    rule: "Trong dự án Node ESM (`\"type\": \"module\"`), đường dẫn import cục bộ BẮT BUỘC có đuôi `.js` (VD: `import { x } from './utils.js'`), dùng `fileURLToPath(import.meta.url)` thay `__dirname`."
  },
  {
    id: "kb_react_hooks_clean",
    domain: "javascript",
    tags: ["react", "useeffect", "usestate", "hook", "render", "infinite loop", "re-render", "component"],
    stack: ["React", "Next.js", "Vite"],
    title: "Tránh vòng lặp render vô hạn & rò rỉ trong React Hooks",
    rule: "Mọi `useEffect` đăng ký listener/timer/subscription phải trả về hàm cleanup. Đặt dependency array chính xác; không gọi setState vô điều kiện ngay trong thân component hoặc effect thiếu deps."
  },
  {
    id: "kb_ts_strict_types",
    domain: "javascript",
    tags: ["typescript", "ts", "type", "interface", "null", "undefined", "build"],
    stack: ["TypeScript"],
    title: "An toàn kiểu dữ liệu TypeScript không dùng `any` bừa bãi",
    rule: "Kiểm tra null/undefined bằng optional chaining (`?.`) và narrowing thay vì ép kiểu `!` hoặc `any`. Sau khi sửa `.ts/.tsx`, kiểm tra biên dịch bằng `npx tsc --noEmit`."
  },

  // --- 7. NODE.JS BACKEND, WEBSOCKET & CHROME EXTENSION ---
  {
    id: "kb_node_graceful_ws",
    domain: "backend",
    tags: ["websocket", "ws", "socket", "disconnect", "reconnect", "heartbeat", "ping", "mất kết nối"],
    stack: ["Node.js", "WebSocket (ws)"],
    title: "WebSocket bền bỉ: Heartbeat + Grace Period + Auto-Reconnect",
    rule: "Luôn gửi heartbeat PING/PONG định kỳ, kiểm tra `ws.readyState === WebSocket.OPEN` trước khi send, và có grace period khi ngắt kết nối ngắn hạn thay vì hủy ngay phiên đang chạy."
  },
  {
    id: "kb_ext_mv3_sw",
    domain: "backend",
    tags: ["extension", "chrome", "mv3", "manifest", "service worker", "content.js", "background.js", "tab"],
    stack: ["Chrome Extension MV3"],
    title: "Chống ngủ Service Worker & Vượt biên Isolated World trên MV3",
    rule: "Trên Chrome MV3, dùng `chrome.alarms` + KeepAlive Port khi chạy tác vụ dài; dùng `chrome.scripting.executeScript({ world: 'MAIN' })` khi cần tương tác trực tiếp với object JS của trang (như Quill/React state)."
  },
  {
    id: "kb_node_security_paths",
    domain: "security",
    tags: ["security", "bảo mật", "path", "traversal", "env", "secret", "key", "token", "api key"],
    stack: ["Node.js"],
    title: "Chặn Path Traversal & Bảo vệ khóa bí mật .env",
    rule: "Mọi đường dẫn tệp từ client phải chuẩn hóa qua `path.resolve` và kiểm tra bắt đầu bằng thư mục gốc workspace. Tuyệt đối không đọc/gửi/ghi log giá trị bí mật trong `.env`."
  },

  // --- 8. MÔI TRƯỜNG WINDOWS & TERMINAL ---
  {
    id: "kb_win_cmd_shell",
    domain: "environment",
    tags: ["windows", "cmd", "powershell", "ls", "cat", "grep", "rm", "terminal", "command", "not recognized"],
    stack: [],
    title: "Kỷ luật lệnh Shell trên Windows (cmd.exe & PowerShell 5.1)",
    rule: "Trên Windows `cmd.exe`: không dùng `ls`, `cat`, `grep`, `head`, `tail`, `rm -rf`; dùng `dir`, `type`, `findstr`, `node`, `npm` hoặc ưu tiên tuyệt đối công cụ XML tích hợp (<list_dir>, <read_file>, <search_files>)."
  },
  {
    id: "kb_win_utf8_paths",
    domain: "environment",
    tags: ["encoding", "utf8", "tiếng việt", "dấu", "path", "khoảng trắng", "backslash"],
    stack: [],
    title: "Xử lý đường dẫn & UTF-8 chuẩn trên Windows",
    rule: "Luôn bọc đường dẫn có dấu cách trong ngoặc kép, chuẩn hóa dấu `/` khi so sánh đường dẫn tương đối (`rel.split(path.sep).join('/')`), và đọc/ghi file luôn chỉ định `'utf8'`."
  },

  // --- 9. PYTHON & DỮ LIỆU / API ---
  {
    id: "kb_py_clean_env",
    domain: "python",
    tags: ["python", "py", "pip", "venv", "fastapi", "flask", "pandas", "script"],
    stack: ["Python"],
    title: "Thực thi & kiểm chứng mã Python gọn sạch",
    rule: "Dùng `pathlib.Path` cho đường dẫn đa nền tảng, luôn dùng `encoding='utf-8'` khi mở file trên Windows, và kiểm tra cú pháp nhanh bằng `python -m py_compile <file.py>`."
  },

  // --- 10. KIỂM CHỨNG, HIỆU NĂNG & BÁO CÁO CHUẨN ANTIGRAVITY ---
  {
    id: "kb_verify_before_finish",
    domain: "verification",
    tags: ["kiểm chứng", "test", "verify", "check", "xong", "hoàn thành", "chạy thử", "audit"],
    stack: [],
    title: "Cổng Kiểm Chứng Trước Khi Kết Luận (Never Claim Untested)",
    rule: "Sau khi sửa/tạo mã nguồn, luôn chạy kiểm chứng thực tế (`node --check`, `npm test`, `<inspect_runtime />`, `<audit_assets />`). Chỉ báo cáo đúng những gì đã kiểm chứng; nếu bước nào chưa chạy được trên trình duyệt thật thì nói rõ."
  },
  {
    id: "kb_perf_memory_leaks",
    domain: "performance",
    tags: ["hiệu năng", "perf", "ram", "memory", "leak", "chậm", "slow", "tối ưu", "optimize"],
    stack: [],
    title: "Phát hiện & Ngăn rò rỉ bộ nhớ (Memory Leak)",
    rule: "Kiểm tra các mảng log/history không giới hạn kích thước (luôn `.slice(-MAX)`), các `setInterval`/`addEventListener` không được dọn khi đóng/reset, và các DOM node tách rời còn bị giữ tham chiếu."
  },
  {
    id: "kb_token_efficiency",
    domain: "performance",
    tags: ["token", "tiết kiệm", "ngắn gọn", "nhanh", "prompt", "context", "compact"],
    stack: [],
    title: "Kỷ luật tiết kiệm Token & Context sạch",
    rule: "Chỉ đọc đúng phần mã cần thiết, gộp các công cụ độc lập cùng lượt, không in lặp lại toàn bộ mã nguồn ra lời giải thích khi đã ghi xuống đĩa bằng `<write_file>`/`<replace_in_file>`."
  },

  // --- 11. THÀNH THẠO CÔNG CỤ ĐẶC TRƯNG CỦA GEMINI WEB ANTIGRAVITY IDE ---
  {
    id: "kb_tool_read_many_speed",
    domain: "navigation",
    tags: ["read_many_files", "đọc nhanh", "nhiều file", "tổng hợp", "tốc độ", "dự án", "src"],
    stack: [],
    title: "Ưu tiên <read_many_files> để tổng hợp 2-8 tệp trong 1 lượt (~16ms)",
    rule: "Khi cần nắm nhanh cấu trúc nhiều tệp liên quan (VD: index.html, style.css, script.js), gọi 1 thẻ `<read_many_files paths=\"index.html,style.css,script.js\" max_lines=\"160\" />` thay vì gọi lẻ từng `<read_file>`."
  },
  {
    id: "kb_tool_goal_autonomous",
    domain: "verification",
    tags: ["goal", "mục tiêu", "tự chạy", "hoàn thiện", "checklist", "task.md", "đầy đủ"],
    stack: [],
    title: "Quy trình /goal tự hành tới đích 100%",
    rule: "Trong chế độ `/goal`: bước 1 lập `<update_steps>` hoặc `task.md`, bước 2 đọc song song & ghi code đầy đủ xuống đĩa, bước 3 chạy `<run_command>`/`<inspect_runtime />`/`<audit_assets />` kiểm chứng thực tế, bước 4 đánh dấu `[x]` 100% rồi mới kết luận."
  },
  {
    id: "kb_tool_url_data_drop",
    domain: "navigation",
    tags: ["url", "docs", "api", "csv", "log", "json", "kéo thả", "dữ liệu", "tài liệu"],
    stack: [],
    title: "Khai thác ngữ cảnh @url và bản tóm tắt CSV/LOG/JSON",
    rule: "Khi người dùng đính kèm `@url` hoặc bản tổng hợp CSV/LOG/JSON, phân tích trực tiếp schema, top mẫu lỗi `(×N)` và nội dung đã trích xuất — không yêu cầu người dùng dán lại toàn bộ tệp thô."
  },
  {
    id: "kb_tool_child_workers",
    domain: "editing",
    tags: ["spawn_workers", "parallel", "song song", "khung chat con", "worker", "đa tệp"],
    stack: [],
    title: "Phân chia tệp không chồng lấn khi dùng <spawn_workers>",
    rule: "Khi dùng `<spawn_workers>`, gán mảng `files` hoàn toàn tách biệt cho từng worker con (tối đa 3 worker) để khóa sở hữu tệp (File Ownership Lock) chạy trơn tru, tăng tốc 2-3x không xung đột."
  },
  {
    id: "kb_arch_folder_scaffold",
    domain: "editing",
    tags: ["thư mục", "folder", "cấu trúc", "tạo dự án", "scaffold", "kiến trúc", "từ đầu", "mkdir"],
    stack: [],
    title: "Ghi thẳng tệp vào thư mục đích — CẤM tạo thư mục rỗng rồi ghi ra root",
    rule: "KHÔNG gọi `<file_ops action=\"mkdir\">` tạo hàng loạt thư mục rỗng (`src/core`, `styles`...) rồi lại nhét code ra ngoài `script.js`/`style.css`. Dùng thẳng `<write_file path=\"src/core/x.js\">` để vừa tự tạo thư mục cha vừa có mã nguồn thật bên trong."
  },
  {
    id: "kb_arch_modular_split",
    domain: "editing",
    tags: ["tách file", "module", "refactor", "file dài", "monolith", "gọn", "dễ bảo trì"],
    stack: [],
    title: "Tách module sạch thay vì dồn tất cả vào 1 tệp khổng lồ",
    rule: "Không nhồi HTML + CSS + hàng nghìn dòng JS vào 1 tệp `index.html`. Khi một tệp vượt ~350 dòng hoặc gánh nhiều vai trò (VD: Render + Physics + Audio + UI), tách thành các tệp nhỏ có tên rõ nghĩa và cập nhật đúng đường dẫn `import`/`<script>`."
  },

  // --- 12. TƯ DUY AGENT TỰ HÀNH & KIẾN TRÚC SẴN SÀNG LÊN DESKTOP APP ---
  {
    id: "kb_agent_oarp_loop",
    domain: "navigation",
    tags: ["agent", "tự hành", "suy luận", "kế hoạch", "bộ não", "gemini web", "quy trình"],
    stack: [],
    title: "Vòng lặp Agent chuẩn: Quan sát → Giả thuyết → Hành động → Kiểm chứng",
    rule: "Luôn giữ nhịp 4 bước: (1) Quan sát dữ liệu thật từ máy, (2) Đưa giả thuyết & kế hoạch ngắn, (3) Thực thi công cụ gọn trong 1 khối XML, (4) Kiểm chứng kết quả thật trước khi chuyển bước."
  },
  {
    id: "kb_agent_anti_loop",
    domain: "debugging",
    tags: ["lặp lỗi", "thử lại", "không sửa được", "stuck", "kẹt", "chiến lược", "đổi cách"],
    stack: [],
    title: "Chống lặp lỗi vô ích (Pivot Strategy sau 2 lần thất bại)",
    rule: "Nếu 1 lệnh hoặc 1 khối sửa thất bại 2 lần liên tiếp với cùng thông báo lỗi, DỪNG lặp lại cách cũ: đọc lại ngữ cảnh rộng hơn xung quanh dòng lỗi hoặc đổi sang cách tiếp cận khác (VD: kiểm tra lại tên tệp, export, hoặc viết test tối thiểu)."
  },
  {
    id: "kb_agent_brain_adapter",
    domain: "backend",
    tags: ["app", "desktop", "electron", "tauri", "adapter", "bridge", "websocket", "đóng gói"],
    stack: ["Node.js", "WebSocket (ws)"],
    title: "Tách lớp Brain Adapter để dễ dời sang Desktop App",
    rule: "Giữ ranh giới sạch 3 lớp: UI (Frontend) ↔ Core Orchestrator & Tools (Node.js) ↔ Brain Transport (Gemini Web Bridge / WebView). Không trộn trực tiếp logic DOM của Gemini Web vào lõi xử lý tệp."
  },
  {
    id: "kb_app_electron_security",
    domain: "security",
    tags: ["electron", "tauri", "desktop app", "preload", "ipc", "contextisolation", "webview"],
    stack: ["Node.js"],
    title: "Bảo mật & IPC chuẩn khi đóng gói Desktop App (Electron/Tauri)",
    rule: "Khi dời sang Electron/Tauri: luôn bật `contextIsolation: true`, `nodeIntegration: false`, chỉ expose API hẹp qua `preload.js` (IPC invoke) và giữ WebView Gemini Web tách partition riêng để lưu session đăng nhập bền vững."
  },
  {
    id: "kb_app_single_instance",
    domain: "backend",
    tags: ["port", "eaddrinuse", "khởi chạy", "instance", "tray", "desktop", "launcher"],
    stack: ["Node.js"],
    title: "Quản lý cổng động & Single-Instance cho Desktop App",
    rule: "Khi chạy như ứng dụng máy tính, luôn kiểm tra cổng trống (hoặc dùng `requestSingleInstanceLock`), dọn tiến trình con sạch trong sự kiện `before-quit`/`SIGINT` để không để lại process mồ côi."
  },
  {
    id: "kb_test_repro_first",
    domain: "verification",
    tags: ["test", "repro", "unit test", "e2e", "kiểm thử", "assert", "tự động"],
    stack: ["Node.js", "JavaScript"],
    title: "Kiểm thử tối thiểu (Minimal Repro) khi sửa bug khó",
    rule: "Với bug logic phức tạp (parser, state machine, regex), viết 1 script kiểm thử nhanh bằng `node:assert/strict` tái hiện đúng lỗi trước rồi chạy lại để xác nhận PASS sau khi sửa."
  },
  {
    id: "kb_data_schema_compat",
    domain: "backend",
    tags: ["json", "schema", "migration", "tương thích", "dữ liệu cũ", "memory.json", "state"],
    stack: [],
    title: "Tương thích ngược khi nâng cấp cấu trúc JSON lưu trữ",
    rule: "Khi thêm trường mới vào tệp trạng thái (`memory.json`, `sessions`, `.ide-state.json`), luôn cung cấp giá trị mặc định khi đọc file cũ (`{ ...defaults, ...parsed }`) để không bao giờ crash trên dữ liệu phiên bản trước."
  },
  {
    id: "kb_error_graceful_ui",
    domain: "frontend",
    tags: ["lỗi", "toast", "fallback", "offline", "disconnect", "trạng thái", "ux"],
    stack: ["HTML5", "JavaScript"],
    title: "Hiển thị lỗi thân thiện & Trạng thái phục hồi rõ ràng trên UI",
    rule: "Khi mất kết nối hoặc API trả lỗi, luôn hiện thông báo tiếng Việt dễ hiểu (kèm nút thử lại/hướng khắc phục), tự khôi phục trạng thái nút (`disabled = false`) trong khối `finally` để giao diện không bao giờ bị đơ."
  },
  {
    id: "kb_git_atomic_changes",
    domain: "editing",
    tags: ["git", "diff", "commit", "clean", "tối thiểu", "gọn", "review"],
    stack: [],
    title: "Thay đổi nguyên tử (Atomic Diff) — Không sửa lan ngoài phạm vi",
    rule: "Chỉ sửa đúng những dòng liên quan tới yêu cầu hiện tại; không tự ý format lại toàn bộ tệp hay đổi tên biến không liên quan làm phình Diff và tăng rủi ro phát sinh bug phụ."
  },
  {
    id: "kb_multimodal_inspect",
    domain: "frontend",
    tags: ["ảnh", "screenshot", "hình", "preview", "ui bug", "lệch", "nhìn"],
    stack: ["HTML5", "CSS3"],
    title: "Khai thác triệt để ảnh chụp lỗi UI khi người dùng gửi kèm",
    rule: "Khi người dùng đính kèm ảnh chụp màn hình lỗi giao diện, đọc kỹ chính xác chữ/nút/thông báo lỗi trong ảnh rồi dùng `<search_files>` tìm đúng chuỗi đó trong mã nguồn để định vị tệp cần sửa trong 1 bước."
  },
  {
    id: "kb_chat_response_core",
    domain: "verification",
    tags: ["trả lời", "phản hồi", "báo cáo", "chat", "antigravity", "ngắn gọn", "cấu trúc", "link"],
    stack: [],
    title: "Cấu trúc phản hồi cốt lõi của khung chat Antigravity",
    rule: "Bỏ hoàn toàn câu xã giao thừa. Dùng tiêu đề ngắn + gạch đầu dòng/bảng gọn, nêu tên tệp bằng backtick (`path/to/file.js:line`) để người dùng bấm mở thẳng trong Editor, và báo cáo trung thực kết quả kiểm chứng."
  },
  {
    id: "kb_chat_step_narration",
    domain: "navigation",
    tags: ["tiến độ", "chuyển bước", "update_steps", "update_focus", "kế hoạch", "phản hồi"],
    stack: [],
    title: "Tường thuật chuyển bước 1-2 câu kiểu Antigravity",
    rule: "Trong tác vụ nhiều bước, mỗi khi xong 1 bước và chuyển sang bước mới trong `<update_steps>`, viết kèm đúng 1-2 câu ngắn giải thích kết quả vừa đạt được và bước kế tiếp để người dùng luôn nắm rõ mạch làm việc."
  }
];

export const ANTIGRAVITY_KNOWLEDGE_BASE = [...CORE_KNOWLEDGE_CARDS, ...EXTRA_KNOWLEDGE_CARDS];

function tokenize(text) {
  return String(text || "")
    .toLowerCase()
    .normalize("NFC")
    .split(/[^a-z0-9_\u00c0-\u1ef9]+/i)
    .filter((w) => w.length >= 2);
}

/**
 * Truy xuất thông minh (BM25 / Weighted Token + Stack + Intent)
 * Trả về top N thẻ kinh nghiệm sát nhất trong < 2ms.
 */
export function retrieveKnowledgeCards({ query = "", intent = "general", stack = [], activeFile = "", limit = 3 } = {}) {
  const qLower = String(query || "").toLowerCase();
  const qTokens = new Set(tokenize(`${query} ${activeFile}`));
  const stackSet = new Set((Array.isArray(stack) ? stack : []).map((s) => String(s).toLowerCase()));

  const scored = ANTIGRAVITY_KNOWLEDGE_BASE.map((card) => {
    let score = 0;

    // 1. Khớp tag chính xác / cụm từ trong query
    for (const tag of card.tags) {
      const tLow = tag.toLowerCase();
      if (qLower.includes(tLow)) {
        score += tLow.includes(" ") ? 6 : 4;
      } else {
        for (const tk of tokenize(tLow)) {
          if (qTokens.has(tk)) score += 1.5;
        }
      }
    }

    // 2. Khớp ngữ cảnh Stack của dự án
    if (card.stack.length > 0 && stackSet.size > 0) {
      for (const st of card.stack) {
        if (stackSet.has(st.toLowerCase())) score += 2.5;
      }
    }

    // 3. Khớp theo Intent
    if (intent === "bugfix" && (card.domain === "debugging" || card.domain === "editing")) score += 2.5;
    if (intent === "feature" && (card.domain === "editing" || card.domain === "navigation")) score += 2.5;
    if (intent === "review" && (card.domain === "navigation" || card.domain === "verification")) score += 2.5;

    // 4. Khớp phần mở rộng của activeFile
    const ext = String(activeFile || "").toLowerCase();
    if (ext.endsWith(".css") && card.domain === "frontend") score += 2;
    if (ext.endsWith(".py") && card.domain === "python") score += 3;
    if ((ext.endsWith(".js") || ext.endsWith(".mjs")) && (card.domain === "javascript" || card.domain === "editing")) score += 1;

    return { card, score };
  });

  scored.sort((a, b) => b.score - a.score);
  return scored
    .filter((s) => s.score >= 2.5)
    .slice(0, limit)
    .map((s) => s.card);
}

export function formatRetrievedKnowledge(cards = []) {
  if (!Array.isArray(cards) || cards.length === 0) return "";
  return (
    `[KHO KINH NGHIỆM ANTIGRAVITY (${cards.length}/${ANTIGRAVITY_KNOWLEDGE_BASE.length} thẻ liên quan nhất)]\n` +
    cards.map((c) => `- **${c.title}**: ${c.rule}`).join("\n")
  );
}
