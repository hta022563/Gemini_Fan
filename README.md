# Gemini Fan

**Gemini Fan** là một local MCP workspace bridge bảo mật cao kèm giao diện quản lý web **Gemini Fan Studio**, cho phép **Gemini web** (hoặc bất kỳ MCP client nào) đọc, tìm kiếm, vá code và (tùy chọn) chạy lệnh trực tiếp trên thư mục dự án cục bộ của bạn — lý tưởng để kết hợp song song với **Antigravity** nhằm tối ưu tốc độ và tiết kiệm token.

## Tính năng nổi bật

- **Kiến trúc module sạch (`src/gemini_fan/`)**:
  - `settings.py` — cấu hình bất biến đọc từ `gemini_fan.json` và biến môi trường `GEMINI_FAN_*`.
  - `policy.py` — `WorkspaceSandbox` & `ShellPolicy` bảo vệ nhiều lớp.
  - `journal.py` — `ActivityJournal` ghi nhật ký JSONL thread-safe (`logs/activity.jsonl`).
  - `workspace.py` — 5 công cụ MCP chuẩn hóa với định dạng đầu ra gọn gàng, có cấu trúc.
  - `mcp_entry.py` — Streamable-HTTP MCP server (`mcp>=2,<3`).
  - `dashboard.py` + `ui/dashboard.html` — **Gemini Fan Studio** (`http://127.0.0.1:8766`).
- **Gemini Fan Studio (Quản lý trực quan 1-click)**:
  - Khởi chạy / Dừng / Khởi động lại MCP Bridge và Cloudflare Quick Tunnel ngay trên trình duyệt.
  - Tự động bắt URL `https://<random>.trycloudflare.com/mcp`, cấp phép host vào DNS-rebinding protection và sao chép 1-click.
  - Thêm/xóa `Workspaces` (có hộp thoại chọn thư mục Windows), bật/tắt `exec_shell`, cấu hình `shell_allowlist`, xem trực tiếp **Activity Journal** & **Console**.

## 5 công cụ MCP

| Công cụ | Loại | Mô tả |
| :--- | :--- | :--- |
| `inspect_directory` | Read-only | Hiển thị cây thư mục Unicode kèm kích thước file; tự động ẩn file bí mật và bỏ qua symlink vượt sandbox. |
| `view_file` | Read-only | Đọc file UTF-8 theo khoảng dòng (`L0001: ...`); chặn file nhị phân, file bí mật; giới hạn 400 dòng / 32 KiB. |
| `find_in_files` | Read-only | Tìm kiếm chuỗi văn bản theo luồng (hỗ trợ `case_sensitive`); bỏ qua file binary, bí mật và thư mục loại trừ. |
| `apply_patches` | Write | Vá nhiều file nguyên tử từ JSON `[{"file", "find", "replace"}]`; tự động tạo snapshot tại `.gemini_fan_snapshots/<UTC>/` + `git stash create`; trả JSON báo cáo. |
| `exec_shell` | Write *(mặc định TẮT)* | Chạy tuần tự từng lệnh trong workspace với biến môi trường đã lọc sạch key/secret/token, hỗ trợ `shell_allowlist`, kill toàn bộ cây tiến trình khi timeout (Windows & POSIX). |

## Cài đặt & Khởi chạy

### Yêu cầu
- Python **3.10+**
- `cloudflared` trong `PATH` *(chỉ cần khi muốn mở tunnel kết nối Gemini web)*

### Windows
```powershell
py -m venv venv2
venv2\Scripts\pip install -r requirements.txt
# Nhấp đúp start_gemini_fan.bat hoặc chạy:
venv2\Scripts\python.exe gemini_fan.py ui
```

### Linux / macOS
```bash
python3 -m venv venv2
venv2/bin/pip install -r requirements.txt
venv2/bin/python gemini_fan.py ui
```

### Các lệnh CLI
```bash
python gemini_fan.py ui      # Mở Gemini Fan Studio tại http://127.0.0.1:8766
python gemini_fan.py serve   # Chạy trực tiếp MCP server tại http://127.0.0.1:8765/mcp
python gemini_fan.py test    # Chạy bộ unittest & kiểm thử bảo mật
```

## Quy trình kết hợp Gemini Fan + Antigravity (tối ưu token)

Copy [HANDOFF.example.md](HANDOFF.example.md) thành `HANDOFF.md` ở thư mục gốc dự án của bạn và lặp lại 4 bước ngắn gọn:

1. **Gemini web** *(khảo sát & ghi kế hoạch)*:
   ```text
   @Gemini_Fan đọc [THƯ_MỤC_DỰ_ÁN], phân tích task: [YÊU_CẦU]. Ghi kế hoạch gọn (<25 dòng: file, dòng, cách sửa, lệnh test) vào HANDOFF.md.
   ```
2. **Antigravity** *(mở chat mới)*:
   ```text
   Làm theo HANDOFF.md và chạy test.
   ```
3. **Gemini web** *(review chéo)*:
   ```text
   @Gemini_Fan đọc HANDOFF.md, review các file vừa sửa (bug, edge case, tối ưu) rồi ghi ngắn vào mục 5 HANDOFF.md.
   ```
4. **Antigravity** *(nếu mục 5 có điểm cần sửa)*:
   ```text
   Sửa theo mục 5 HANDOFF.md và test lại.
   ```

## Mô hình bảo mật

- **Sandbox tuyệt đối**: mọi đường dẫn đều được `resolve()` chuẩn hóa trước khi kiểm tra; symlink trỏ ra ngoài `Workspaces` hoặc trỏ tới file nhạy cảm đều bị chặn.
- **Chặn file & thư mục nhạy cảm**: `.env`, `.env.*`, `*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.jks`, `*.keystore`, `id_rsa*`, `id_ed25519*`, `.npmrc`, `.netrc`, `.pypirc`, `.htpasswd`, `.ssh/`, `.aws/`, `.gnupg/`, `*secret*`, `*credentials*`.
- **Chống ghi đè `.git/`**: `apply_patches` từ chối mọi thao tác ghi vào `.git/` và `.gemini_fan_snapshots/`.
- **Bảo vệ `exec_shell`**: mặc định **TẮT**, lọc sạch biến môi trường nhạy cảm khỏi tiến trình con, khóa chạy đơn và giới hạn `shell_allowlist`.
- **Studio chỉ chạy cục bộ**: `Gemini Fan Studio` chỉ bind `127.0.0.1:8766`, có middleware chặn `Host`/`Origin` lạ để chống CSRF & DNS-rebinding — không bao giờ mở port này ra tunnel.

## Cấu trúc dự án

```
├── gemini_fan.py              # CLI hợp nhất (ui / serve / test)
├── pyproject.toml             # Metadata gói Python
├── requirements.txt           # mcp>=2,<3
├── start_gemini_fan.bat       # Mở nhanh Gemini Fan Studio trên Windows
├── start_gemini_fan.ps1       # PowerShell launcher
├── HANDOFF.example.md         # Mẫu bàn giao Gemini Fan <-> Antigravity
├── .env.example               # Tham chiếu biến môi trường
├── src/gemini_fan/
│   ├── settings.py            # Cấu hình & giới hạn tài nguyên
│   ├── policy.py              # WorkspaceSandbox & ShellPolicy
│   ├── journal.py             # Nhật ký hoạt động JSONL
│   ├── workspace.py           # 5 công cụ MCP
│   ├── mcp_entry.py           # Streamable-HTTP MCP server
│   ├── dashboard.py           # Backend Gemini Fan Studio
│   └── ui/dashboard.html      # Giao diện web Gemini Fan Studio
├── demo_workspace/            # Dự án mẫu để thử nghiệm
└── tests/test_gemini_fan.py   # Bộ kiểm thử unittest
```

## Giấy phép

MIT License — xem chi tiết tại [LICENSE](LICENSE).
