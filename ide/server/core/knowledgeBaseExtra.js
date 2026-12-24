/**
 * Bộ mở rộng 50 thẻ Tri Thức Kỹ Thuật Chuyên Sâu (nâng tổng Kho RAG lên 100 thẻ)
 * Tối ưu hóa Bộ Não Gemini Web cho mọi bài toán từ Web/Game, Backend, DB, Python, Testing tới Desktop App.
 */

export const EXTRA_KNOWLEDGE_CARDS = [
  // --- 13. THUẬT TOÁN, STATE MACHINE & TỐI ƯU LOGIC ---
  {
    id: "kb_algo_fsm",
    domain: "javascript",
    tags: ["state machine", "fsm", "trạng thái", "idle", "loading", "paused", "transition", "flow"],
    stack: [],
    title: "Dùng Finite State Machine cho luồng phức tạp",
    rule: "Thay vì 5-6 biến boolean rời rạc (`isLoading`, `isPaused`, `isDone`), dùng 1 biến `state` duy nhất (`idle|running|paused|error`) và kiểm tra chuyển trạng thái hợp lệ để triệt tiêu trạng thái mâu thuẫn."
  },
  {
    id: "kb_algo_debounce_throttle",
    domain: "frontend",
    tags: ["debounce", "throttle", "input", "search", "resize", "scroll", "lag", "nhập liệu"],
    stack: ["JavaScript", "TypeScript"],
    title: "Debounce cho tìm kiếm/lưu, Throttle cho scroll/resize",
    rule: "Bọc sự kiện `input` tìm kiếm/auto-save bằng debounce (200-400ms) và bọc `scroll`/`mousemove`/`resize` bằng `requestAnimationFrame` hoặc throttle để tránh giật UI và spam API."
  },
  {
    id: "kb_algo_lru_cache",
    domain: "performance",
    tags: ["cache", "bộ nhớ đệm", "lru", "map", "tăng tốc", "chậm", "lặp lại"],
    stack: [],
    title: "Cache có giới hạn kích thước & kiểm tra mtime",
    rule: "Khi cache kết quả đọc file hoặc tính toán nặng, luôn giới hạn số mục tối đa (LRU) và kèm khóa `mtimeMs`/`size` để tự động làm mới khi tệp gốc thay đổi."
  },
  {
    id: "kb_algo_topo_order",
    domain: "backend",
    tags: ["dependency", "phụ thuộc", "thứ tự", "import", "vòng tròn", "circular", "init"],
    stack: [],
    title: "Tránh phụ thuộc vòng tròn (Circular Dependency)",
    rule: "Nếu module A import B và B import A, tách phần dùng chung sang module C (`shared.js` / `types.js`) hoặc truyền dependency qua tham số constructor (Dependency Injection)."
  },
  {
    id: "kb_algo_deterministic_time",
    domain: "javascript",
    tags: ["timer", "settimeout", "setinterval", "date", "countdown", "đếm ngược", "clock"],
    stack: [],
    title: "Đếm ngược & Đồng hồ chuẩn bằng mốc thời gian thực",
    rule: "Không cộng dồn `remaining -= 1` trong `setInterval(1000)` vì trình duyệt làm chậm tab nền; luôn tính `remaining = targetTimestamp - Date.now()` để đồng hồ chính xác tuyệt đối."
  },

  // --- 14. CƠ SỞ DỮ LIỆU, SQL & LƯU TRỮ BỀN VỮNG ---
  {
    id: "kb_db_parameterized_sql",
    domain: "security",
    tags: ["sql", "sqlite", "postgres", "mysql", "database", "query", "injection", "sqli"],
    stack: [],
    title: "Luôn dùng Parameterized Query chống SQL Injection",
    rule: "Tuyệt đối không nối chuỗi biến người dùng vào câu SQL (`WHERE id = ` + id); luôn dùng placeholder (`?` hoặc `$1`) và truyền mảng tham số riêng."
  },
  {
    id: "kb_db_atomic_write",
    domain: "backend",
    tags: ["writefile", "json", "corrupt", "hỏng file", "lưu file", "atomic", "crash"],
    stack: ["Node.js"],
    title: "Ghi file trạng thái an toàn chống hỏng JSON khi tắt đột ngột",
    rule: "Với tệp dữ liệu quan trọng (`memory.json`, `sessions`), ghi ra tệp tạm `.tmp` rồi `fs.renameSync` đè lên tệp chính để tránh mất/hỏng dữ liệu nếu máy mất điện giữa chừng."
  },
  {
    id: "kb_db_indexeddb_local",
    domain: "frontend",
    tags: ["indexeddb", "localstorage", "storage", "quota", "offline", "lưu trình duyệt"],
    stack: ["HTML5", "JavaScript"],
    title: "Chọn đúng localStorage (< 5MB) vs IndexedDB (dữ liệu lớn)",
    rule: "Bọc mọi `localStorage.getItem/setItem` trong `try/catch` (phòng chế độ ẩn danh/đầy dung lượng). Với dữ liệu ảnh/lịch sử lớn > 2MB trên trình duyệt, dùng IndexedDB."
  },
  {
    id: "kb_db_n_plus_one",
    domain: "performance",
    tags: ["n+1", "index", "query", "chậm", "database", "join", "batch", "sql"],
    stack: [],
    title: "Tránh truy vấn N+1 trong vòng lặp",
    rule: "Không gọi `await db.findOne()` bên trong vòng `for` hàng trăm phần tử; gom toàn bộ ID rồi truy vấn 1 lần bằng `WHERE id IN (...)` hoặc `JOIN` và lập `Map` tra cứu O(1)."
  },
  {
    id: "kb_db_pagination_limit",
    domain: "backend",
    tags: ["pagination", "phân trang", "limit", "offset", "cursor", "list", "nhiều dữ liệu"],
    stack: [],
    title: "Luôn giới hạn & phân trang danh sách trả về từ API",
    rule: "Mọi endpoint liệt kê (`GET /api/items`, tìm kiếm tệp, log) phải có `limit` mặc định (50-200) và trần tối đa để không làm treo trình duyệt hay tràn RAM."
  },

  // --- 15. REST API, AUTH, CORS & STREAMING ---
  {
    id: "kb_api_cors_preflight",
    domain: "backend",
    tags: ["cors", "options", "header", "fetch", "blocked", "origin", "preflight"],
    stack: ["Node.js", "Express"],
    title: "Xử lý chuẩn CORS & Preflight OPTIONS",
    rule: "Khi gọi API khác cổng/domain, phản hồi `204 No Content` cho method `OPTIONS` kèm `Access-Control-Allow-Origin`, `Access-Control-Allow-Methods` và `Access-Control-Allow-Headers`."
  },
  {
    id: "kb_api_input_validation",
    domain: "security",
    tags: ["validate", "body", "json", "400", "schema", "zod", "sanitization", "api"],
    stack: ["Node.js"],
    title: "Kiểm tra & Chuẩn hóa đầu vào API trước khi xử lý",
    rule: "Luôn kiểm tra kiểu dữ liệu, độ dài tối đa và giá trị hợp lệ của `req.body` / `query` ngay đầu handler; trả HTTP `400` kèm thông báo lỗi rõ ràng nếu đầu vào sai."
  },
  {
    id: "kb_api_retry_backoff",
    domain: "backend",
    tags: ["retry", "backoff", "timeout", "network", "fetch", "503", "429", "chập chờn"],
    stack: [],
    title: "Retry có Exponential Backoff chỉ cho lỗi tạm thời",
    rule: "Chỉ tự thử lại với lỗi mạng tạm thời / timeout / HTTP 429/503 theo độ trễ tăng dần (VD: 1s → 2s → 4s, tối đa 2-3 lần). Không retry lỗi cố định (400/401/403/404)."
  },
  {
    id: "kb_api_sse_stream",
    domain: "backend",
    tags: ["stream", "sse", "chunk", "realtime", "eventsource", "websocket"],
    stack: ["Node.js"],
    title: "Dọn kết nối sạch khi Client đóng SSE/WebSocket",
    rule: "Lắng nghe sự kiện `req.on('close')` hoặc `ws.on('close')` để hủy timer, bỏ đăng ký listener và xóa client khỏi Set nhằm tránh rò rỉ bộ nhớ."
  },
  {
    id: "kb_api_cookie_auth",
    domain: "security",
    tags: ["auth", "login", "jwt", "token", "cookie", "session", "password", "bcrypt"],
    stack: [],
    title: "Bảo mật phiên đăng nhập & Mật khẩu",
    rule: "Không bao giờ lưu mật khẩu dạng plain-text (dùng `scrypt`/`argon2`/`bcrypt`), đặt `HttpOnly; SameSite=Lax` cho session cookie và không in token/Authorization header ra log."
  },

  // --- 16. CSS HIỆN ĐẠI, RESPONSIVE & ACCESSIBILITY ---
  {
    id: "kb_css_grid_vs_flex",
    domain: "frontend",
    tags: ["grid", "flex", "layout", "cột", "card", "responsive", "mobile"],
    stack: ["CSS3", "Tailwind CSS"],
    title: "Dùng CSS Grid cho lưới 2 chiều, Flexbox cho thanh 1 chiều",
    rule: "Cho danh sách card responsive tự co giãn không cần media query rườm rà, dùng `grid-template-columns: repeat(auto-fill, minmax(220px, 1fr))`."
  },
  {
    id: "kb_css_dvh_viewport",
    domain: "frontend",
    tags: ["100vh", "dvh", "scroll", "chiều cao", "overflow", "full screen", "mobile"],
    stack: ["CSS3", "HTML5"],
    title: "Dùng 100dvh & min-height: 0 cho bố cục ứng dụng toàn màn hình",
    rule: "Trong layout IDE/Chat full-height, dùng `height: 100dvh; overflow: hidden` ở root và đặt `min-height: 0` trên các vùng flex chứa thanh cuộn nội bộ để cuộn không bị phá vỡ."
  },
  {
    id: "kb_css_gpu_animations",
    domain: "frontend",
    tags: ["animation", "transition", "transform", "opacity", "mượt", "60fps", "jank"],
    stack: ["CSS3"],
    title: "Chỉ animate `transform` và `opacity` để đạt 60 FPS mượt",
    rule: "Tránh animate `width`, `height`, `top`, `left` gây reflow liên tục; ưu tiên `transform: translate3d(...)` và `opacity` để GPU xử lý mượt mà."
  },
  {
    id: "kb_css_a11y_focus",
    domain: "frontend",
    tags: ["a11y", "keyboard", "tab", "esc", "aria", "focus", "button", "semantic"],
    stack: ["HTML5", "CSS3"],
    title: "HTML ngữ nghĩa & Phím tắt điều hướng chuẩn",
    rule: "Dùng `<button type=\"button\">` thay cho `<div onclick>` để hỗ trợ Tab/Enter tự nhiên; luôn có `title`/`aria-label` cho nút chỉ có icon và hỗ trợ phím `Escape` để đóng modal."
  },
  {
    id: "kb_css_truncation",
    domain: "frontend",
    tags: ["truncate", "ellipsis", "tràn chữ", "tên file dài", "text-overflow", "nowrap"],
    stack: ["CSS3", "Tailwind CSS"],
    title: "Cắt gọn chuỗi dài an toàn trong thanh tiêu đề & danh sách",
    rule: "Để `text-overflow: ellipsis` hoạt động trong Flexbox, phần tử cha phải có `min-width: 0` và phần tử chữ có `overflow: hidden; white-space: nowrap; text-overflow: ellipsis` + thuộc tính `title` hiện đủ tên khi hover."
  },

  // --- 17. CANVAS, WEBGL, THREE.JS & ĐỒ HỌA NÂNG CAO ---
  {
    id: "kb_gfx_spatial_hash",
    domain: "canvas",
    tags: ["collision", "va chạm", "nhiều vật thể", "lag", "spatial", "quadtree", "o(n2)"],
    stack: ["Canvas 2D"],
    title: "Tối ưu va chạm từ O(N²) xuống O(N) bằng lưới không gian (Spatial Grid)",
    rule: "Khi có > 150 thực thể kiểm tra va chạm cùng lúc trong game 2D, chia bản đồ thành các ô lưới (cellSize = 64-128px) và chỉ kiểm tra va chạm giữa các thực thể trong cùng ô/ô kề."
  },
  {
    id: "kb_gfx_offscreen_cache",
    domain: "canvas",
    tags: ["offscreen", "background", "tĩnh", "canvas", "vẽ lại", "fps", "tối ưu"],
    stack: ["Canvas 2D"],
    title: "Cache nền tĩnh / bản đồ phức tạp vào Offscreen Canvas",
    rule: "Nếu nền trời, lưới bản đồ hoặc đường chân trời không đổi mỗi frame, vẽ 1 lần lên canvas phụ rồi `ctx.drawImage(bgCanvas, 0, 0)` mỗi frame để giảm 70% tải CPU."
  },
  {
    id: "kb_gfx_three_dispose",
    domain: "canvas",
    tags: ["three.js", "webgl", "3d", "texture", "geometry", "material", "memory leak"],
    stack: ["Three.js"],
    title: "Giải phóng tài nguyên GPU trong Three.js/WebGL",
    rule: "Khi xóa mesh/scene trong Three.js, gọi `geometry.dispose()`, `material.dispose()` và `texture.dispose()` để tránh rò rỉ VRAM."
  },
  {
    id: "kb_gfx_svg_viewbox",
    domain: "frontend",
    tags: ["svg", "icon", "vector", "scale", "méo", "viewbox"],
    stack: ["HTML5", "CSS3"],
    title: "Luôn đặt `viewBox` chuẩn cho SVG để phóng to không bị cắt",
    rule: "Mọi thẻ `<svg>` tùy chỉnh phải có thuộc tính `viewBox=\"0 0 W H\"` để co giãn đúng tỷ lệ trên mọi kích thước nút/màn hình."
  },
  {
    id: "kb_gfx_web_worker",
    domain: "performance",
    tags: ["worker", "web worker", "đơ", "freeze", "tính toán nặng", "parse", "main thread"],
    stack: ["JavaScript"],
    title: "Đẩy tính toán nặng (> 50ms) sang Web Worker",
    rule: "Các tác vụ xử lý ảnh pixel, pathfinding bản đồ lớn hoặc parse dữ liệu hàng chục MB trên trình duyệt nên chạy trong Web Worker để không làm đóng băng khung hình UI."
  },

  // --- 18. REACT, VUE, NEXT.JS & FRONTEND ARCHITECTURE ---
  {
    id: "kb_fe_derived_state",
    domain: "javascript",
    tags: ["react", "vue", "state", "sync", "computed", "usememo", "trùng lặp"],
    stack: ["React", "Vue", "Next.js"],
    title: "Ưu tiên Derived State thay vì nhân đôi State",
    rule: "Không lưu giá trị có thể tính trực tiếp từ state hiện có (VD: `filteredItems`, `totalCount`) vào một `useState` riêng dễ lệch đồng bộ; hãy tính trực tiếp hoặc dùng `useMemo`/`computed`."
  },
  {
    id: "kb_fe_virtual_list",
    domain: "performance",
    tags: ["list", "bảng", "1000", "nhiều dòng", "chậm", "dom", "scroll", "log"],
    stack: ["JavaScript", "React"],
    title: "Giới hạn số DOM node trong danh sách dài (Log / Chat / Bảng)",
    rule: "Không render 5.000+ DOM node cùng lúc trong khung log/chat/bảng; cắt giới hạn tối đa (VD: 500 dòng log gần nhất) hoặc dùng cửa sổ ảo hóa (virtual scrolling)."
  },
  {
    id: "kb_fe_optimistic_ui",
    domain: "frontend",
    tags: ["optimistic", "rollback", "click", "phản hồi nhanh", "api", "ux"],
    stack: ["JavaScript", "React"],
    title: "Cập nhật giao diện tức thì kèm Rollback khi lỗi",
    rule: "Với thao tác bật/tắt, xóa mục hoặc đánh dấu, cập nhật UI ngay lập tức để cảm giác mượt tức thì; nếu API trả lỗi thì khôi phục lại trạng thái cũ và báo toast."
  },
  {
    id: "kb_fe_event_delegation",
    domain: "frontend",
    tags: ["event", "click", "listener", "delegation", "danh sách", "vanilla js"],
    stack: ["JavaScript", "HTML5"],
    title: "Dùng Event Delegation cho danh sách phần tử sinh động",
    rule: "Thay vì gắn hàng trăm `addEventListener` lên từng item mới thêm vào `#chatStream` hay `#fileTree`, gắn 1 listener duy nhất lên container cha và kiểm tra `e.target.closest('[data-...]')`."
  },
  {
    id: "kb_fe_code_splitting",
    domain: "performance",
    tags: ["bundle", "vite", "next", "lazy", "import()", "tải trang", "lcp"],
    stack: ["Vite", "Next.js", "React"],
    title: "Tải lười (Dynamic Import) cho module nặng ít dùng",
    rule: "Dùng `await import('./heavyModule.js')` cho các tính năng chỉ mở khi người dùng bấm vào (biểu đồ, trình xuất PDF, syntax highlighter) để giữ thời gian tải trang đầu siêu nhanh."
  },

  // --- 19. NODE.JS, STREAMS & HỆ THỐNG TỆP ---
  {
    id: "kb_node_streams_large",
    domain: "backend",
    tags: ["stream", "file lớn", "oom", "ram", "readstream", "pipe", "download"],
    stack: ["Node.js"],
    title: "Dùng Stream (`createReadStream`) khi phục vụ tệp lớn",
    rule: "Khi trả tệp ảnh/video/nhị phân qua HTTP, dùng `fs.createReadStream(file).pipe(res)` kèm xử lý lỗi `stream.on('error')` thay vì `fs.readFileSync` nạp hết vào RAM."
  },
  {
    id: "kb_node_safe_spawn",
    domain: "security",
    tags: ["spawn", "exec", "command injection", "child_process", "shell", "an toàn"],
    stack: ["Node.js"],
    title: "Dùng `spawn(cmd, argsArray)` tránh Command Injection",
    rule: "Khi chạy công cụ hệ thống với tham số từ người dùng (tên tệp, đường dẫn), truyền mảng tham số `spawn('git', ['status', relPath])` với `shell: false` thay vì ghép chuỗi lệnh."
  },
  {
    id: "kb_node_graceful_shutdown",
    domain: "backend",
    tags: ["sigint", "sigterm", "exit", "cleanup", "kill", "process", "zombie"],
    stack: ["Node.js"],
    title: "Dọn dẹp tiến trình con & flush dữ liệu khi tắt Server",
    rule: "Đăng ký `process.on('SIGINT')` / `SIGTERM` để dừng các background child process, flush bộ nhớ đệm xuống đĩa và đóng HTTP/WS server sạch sẽ."
  },
  {
    id: "kb_node_cross_platform",
    domain: "environment",
    tags: ["path", "separator", "crlf", "lf", "windows", "linux", "slash"],
    stack: ["Node.js"],
    title: "Chuẩn hóa dấu `/` và xuống dòng `\\r\\n` đa nền tảng",
    rule: "Luôn dùng `path.join`/`path.resolve` cho hệ thống tệp, chuyển về `/` khi gửi đường dẫn qua JSON/UI, và chuẩn hóa `.replace(/\\r\\n/g, '\\n')` trước khi chạy regex nhiều dòng."
  },
  {
    id: "kb_node_unhandled_reject",
    domain: "debugging",
    tags: ["unhandledrejection", "crash", "promise", "catch", "async", "timer"],
    stack: ["Node.js"],
    title: "Luôn bọc `try/catch` trong async callback của `setTimeout`/Event",
    rule: "Hàm `async () => {}` bên trong `setTimeout`, `setInterval` hoặc `ws.on('message')` không tự truyền lỗi ra ngoài — luôn bọc `try/catch` để server không crash hoặc kẹt trạng thái."
  },

  // --- 20. PYTHON, FASTAPI & TỰ ĐỘNG HÓA ---
  {
    id: "kb_py_fastapi_pydantic",
    domain: "python",
    tags: ["fastapi", "pydantic", "api", "python", "async", "uvicorn"],
    stack: ["Python"],
    title: "Khai báo Pydantic Model rõ ràng cho FastAPI",
    rule: "Định nghĩa `BaseModel` cho request/response trong FastAPI để tự động validate, sinh OpenAPI docs và tránh lỗi KeyError khi truy cập dict thô."
  },
  {
    id: "kb_py_venv_deps",
    domain: "python",
    tags: ["venv", "pip", "requirements", "import error", "module", "python"],
    stack: ["Python"],
    title: "Quản lý môi trường ảo & kiểm tra gói Python rõ ràng",
    rule: "Ưu tiên chạy qua `.venv\\Scripts\\python.exe` trên Windows nếu dự án có `.venv`, và cập nhật `requirements.txt` khi thêm thư viện mới."
  },
  {
    id: "kb_py_vectorized_data",
    domain: "python",
    tags: ["pandas", "numpy", "csv", "data", "chậm", "iterrows", "dataframe"],
    stack: ["Python"],
    title: "Dùng phép toán Vectorized thay `df.iterrows()` trong Pandas",
    rule: "Trên bảng dữ liệu lớn, thay vòng lặp `iterrows()` bằng thao tác vectorized (`df['c'] = df['a'] * df['b']`, `.map()`, `.groupby()`) để tăng tốc 50-100 lần."
  },
  {
    id: "kb_py_subprocess_utf8",
    domain: "python",
    tags: ["subprocess", "encoding", "unicodeencodeerror", "cp1252", "windows", "python"],
    stack: ["Python"],
    title: "Chống lỗi UnicodeEncodeError trên Python Windows",
    rule: "Khi dùng `open()` hoặc `subprocess.run(..., text=True)` trên Windows, luôn truyền `encoding='utf-8', errors='replace'` để không crash khi gặp tiếng Việt hoặc emoji."
  },
  {
    id: "kb_py_pytest_clean",
    domain: "python",
    tags: ["pytest", "unittest", "test", "fixture", "tmp_path", "python"],
    stack: ["Python"],
    title: "Dùng `tmp_path` fixture cho test tệp tin trong Pytest",
    rule: "Không ghi tệp test rác vào thư mục dự án thật; dùng fixture `tmp_path` của pytest hoặc `tempfile.TemporaryDirectory()` để tự dọn sạch sau mỗi lần chạy."
  },

  // --- 21. KIỂM THỬ, DEBUG & CHẨN ĐOÁN CHUYÊN SÂU ---
  {
    id: "kb_test_isolated_ports",
    domain: "verification",
    tags: ["port", "eaddrinuse", "test", "e2e", "song song", "flaky"],
    stack: ["Node.js"],
    title: "Cô lập cổng & thư mục tạm trong E2E Test",
    rule: "Test E2E phải tự cấp cổng động (hoặc cổng tách biệt qua env) và dùng `fs.mkdtempSync` để không đụng độ với server thật đang chạy ở cổng 3000/3456."
  },
  {
    id: "kb_test_regression_lock",
    domain: "verification",
    tags: ["regression", "bug", "tái phát", "fix", "test", "đảm bảo"],
    stack: [],
    title: "Khóa chặt bug đã sửa bằng 1 assertion kiểm chứng",
    rule: "Mỗi khi sửa xong một lỗi tinh vi (VD: regex tiếng Việt, khớp thụt lề, khóa tệp song song), chạy 1 kịch bản assert đúng case lỗi đó để đảm bảo bug không bao giờ tái phát."
  },
  {
    id: "kb_debug_binary_search",
    domain: "debugging",
    tags: ["khó tìm", "không biết lỗi đâu", "chia đôi", "isolate", "log", "trace"],
    stack: [],
    title: "Khoanh vùng lỗi phức tạp bằng phương pháp chia đôi",
    rule: "Khi chuỗi xử lý dài (UI → WS → Server → Extension → DOM) gặp sự cố mà chưa rõ tầng nào hỏng, kiểm tra điểm giữa (Server log / WS payload) để loại trừ ngay 50% phạm vi trong 1 bước."
  },
  {
    id: "kb_debug_structured_logs",
    domain: "debugging",
    tags: ["log", "debug", "requestid", "trace", "bridge", "console"],
    stack: [],
    title: "Ghi log có ngữ cảnh (Component + Action + Key Value)",
    rule: "Log chẩn đoán cần ngắn gọn nhưng đủ khóa (VD: `[Child w1] step=2 file=style.css ok=true`), tránh in cả object khổng lồ làm ngập bảng nhật ký."
  },
  {
    id: "kb_debug_stale_process",
    domain: "debugging",
    tags: ["sửa rồi không đổi", "cache", "405", "cũ", "restart", "reload", "server cũ"],
    stack: ["Node.js", "Chrome Extension MV3"],
    title: "Kiểm tra tiến trình cũ / Cache khi code mới chưa có tác dụng",
    rule: "Nếu đã sửa code server mà API vẫn báo cũ/405, kiểm tra xem tiến trình `node server.js` cũ đã được khởi động lại chưa; nếu sửa Extension thì phải Reload ở `chrome://extensions` và F5 tab đích."
  },

  // --- 22. TỐI ƯU HÓA BỘ NÃO GEMINI WEB ---
  {
    id: "kb_brain_xml_batching",
    domain: "performance",
    tags: ["xml", "batch", "gộp lệnh", "nhanh", "lượt", "gemini web"],
    stack: [],
    title: "Tối đa hóa thông tin trong mỗi lượt gọi của Bộ Não Gemini Web",
    rule: "Mỗi lượt trao đổi với Gemini Web tốn thời gian chờ mạng + suy luận; hãy gộp nhiều lệnh đọc độc lập (`<read_many_files>`, `<search_files>`, `<list_dir>`) vào cùng 1 khối XML để giảm 50-70% số lượt."
  },
  {
    id: "kb_brain_edge_cases",
    domain: "verification",
    tags: ["edge case", "biên", "rỗng", "null", "mảng rỗng", "unicode", "tiếng việt"],
    stack: [],
    title: "Tự rà 4 trường hợp biên trước khi ghi code",
    rule: "Trước khi xuất `<write_file>`/`<replace_in_file>`, tự kiểm tra nhanh: (1) đầu vào rỗng/null, (2) chuỗi tiếng Việt có dấu (không dùng `\\b` regex trên chữ có dấu!), (3) lỗi mạng/file không tồn tại, (4) chạy lặp 2 lần."
  },
  {
    id: "kb_brain_context_hygiene",
    domain: "performance",
    tags: ["compact", "handoff", "dài", "quên", "context", "lượt", "chat mới"],
    stack: [],
    title: "Giữ ngữ cảnh Gemini Web luôn sạch & sắc nét",
    rule: "Khi cuộc trò chuyện vượt ~15-20 lượt hoặc đổi sang tính năng mới hoàn toàn, dùng `/compact` hoặc mở Chat mới để Bộ Não Gemini Web suy luận sắc bén nhất với trí nhớ dự án đã nén."
  },
  {
    id: "kb_brain_diff_precision",
    domain: "editing",
    tags: ["replace_in_file", "search", "replace", "chính xác", "sửa code"],
    stack: [],
    title: "Quy tắc vàng cho khối SEARCH/REPLACE không bao giờ trượt",
    rule: "Luôn lấy ít nhất 3 dòng ngữ cảnh duy nhất ngay từ kết quả `<read_file>` vừa đọc (giữ nguyên tên biến, dấu câu), không sửa tay từ trí nhớ khi tệp đã thay đổi."
  },
  {
    id: "kb_brain_decompose_big_goal",
    domain: "navigation",
    tags: ["mục tiêu lớn", "goal", "chia nhỏ", "song song", "spawn_workers", "kế hoạch"],
    stack: [],
    title: "Chia nhỏ mục tiêu lớn thành các mốc kiểm chứng được",
    rule: "Với yêu cầu lớn (`/goal` hoặc xây ứng dụng từ đầu): chia thành 4-7 mốc rõ ràng (Khung thư mục → Lõi logic → Giao diện → Tích hợp → Kiểm chứng), hoàn tất và verify từng mốc thay vì viết 1 khối khổng lồ dễ lỗi."
  }
];
