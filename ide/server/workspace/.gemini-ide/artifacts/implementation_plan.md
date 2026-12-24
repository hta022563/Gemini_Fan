# Kế hoạch Triển khai: Web Pháo Hoa Tết Đinh Mùi 2027

## 1. Phân tích Hiện trạng Workspace
- Qua kiểm tra thư mục gốc (`.`), dự án hiện chỉ có 1 tệp là `index.html` (77 dòng, 3.1 KB).
- `index.html` đã có cấu trúc DOM hoàn chỉnh cho ứng dụng bắn pháo hoa đón Giao Thừa Tết Đinh Mùi (`06/02/2027`), gồm:
  - Canvas toàn màn hình `#fireworksCanvas` và lớp đường chân trời `.skyline`.
  - Cụm đếm ngược `#countdownBox` (`#days`, `#hours`, `#minutes`, `#seconds`) và `#countdownStatus`.
  - Lớp đếm ngược lớn `#bigCountdownOverlay` phục vụ chế độ thử Giao Thừa 5 giây.
  - Hộp thoại Rút Lì Xì `#wishModal` (`#wishText`, `#closeWishBtn`).
  - Thanh điều khiển `.control-dock` gồm: `#toggleAutoBtn`, `#finaleBtn`, `#demoCountdownBtn`, `#shapeSelect` (`random`, `chrysanthemum`, `willow`, `ring`, `heart`, `double`), `#wishBtn`, `#soundBtn`, `#hideUiBtn`, và nút nổi `#showUiBtn`.
- **Vấn đề cần khắc phục ngay:** Hai tệp tài nguyên bắt buộc được tham chiếu trong `index.html` là `style.css` (dòng 7) và `script.js` (dòng 75) hiện **chưa tồn tại**, gây lỗi thiếu tài nguyên (404) và trang chưa có giao diện hay hiệu ứng pháo hoa.

## 2. Kiến trúc & Các Tệp Sẽ Tạo / Cập nhật

### A. Tạo mới `style.css`
- **Bố cục & Chủ đề Xuân Đinh Mùi 2027:**
  - Nền trời đêm chuyển sắc sâu (`#040611` -> `#0b1026` -> `#181330`), điểm nhấn vàng kim (`#f6c958`), đỏ lì xì (`#c62828`) và kính mờ (`backdrop-filter: blur`) giúp bầu trời pháo hoa luôn nổi bật.
  - `#fireworksCanvas`: cố định toàn màn hình (`position: fixed; inset: 0; width: 100%; height: 100%; touch-action: none;`).
  - `.skyline`: dựng đường chân trời thành phố kết hợp mái chùa cổ ở mép dưới bằng CSS/SVG nội tuyến (không phụ thuộc ảnh ngoài, `pointer-events: none`) tạo chiều sâu bối cảnh.
- **Thành phần giao diện:**
  - `.hero-header` & `.countdown-box`: căn giữa gọn gàng phía trên, dùng `font-variant-numeric: tabular-nums` để đồng hồ không bị rung khi nhảy giây.
  - `.big-countdown`: chữ số phóng to giữa màn hình kèm hiệu ứng xung nhịp (`@keyframes`) khi đếm ngược 5 giây.
  - `.wish-modal` & `.wish-card`: thẻ lì xì đỏ viền vàng, ấn triện `.wish-seal`, chuyển cảnh mượt mà.
  - `.control-dock`: thanh công cụ nổi phía dưới, tự xuống dòng gọn đẹp trên màn hình nhỏ (responsive mobile & desktop), trạng thái `.btn-active`, `.btn-gold`, `.btn-red`, `.btn-ghost` rõ ràng.
  - `.hidden` và `.show-ui-btn`: đảm bảo ẩn/hiện giao diện tức thì không cản thao tác chạm bắn pháo hoa.

### B. Tạo mới `script.js`
- **Động cơ Pháo Hoa 60 FPS (Canvas 2D):**
  - Khóa `devicePixelRatio` tối đa `2` (`Math.min(window.devicePixelRatio || 1, 2)`) và tự cập nhật kích thước khi `resize`.
  - Bầu trời sao lấp lánh nhẹ và lớp phủ tạo đuôi sáng mượt (`rgba` fade) kèm `globalCompositeOperation = 'lighter'` cho hiệu ứng rực sáng tự nhiên.
  - Giới hạn trần số lượng hạt (`MAX_PARTICLES`) để đảm bảo khung hình luôn mượt kể cả trong chế độ Đại Tiệc.
- **6 Kiểu Pháo Hoa khớp `#shapeSelect` + Hiệu ứng Chữ `2027`:**
  - `chrysanthemum`: Hoa Cúc Vàng bung cầu đều, tia dài lấp lánh.
  - `willow`: Liễu Rủ Ngân Hà lực cản lớn, tia rủ mềm dài ánh vàng đồng.
  - `ring`: Vòng Tròn Ánh Sáng xoay góc nghiêng 3D giả lập.
  - `heart`: Trái Tim Xuân theo phương trình tham số.
  - `double`: Pháo Nổ Kép (vòng ngoài lớn kết hợp lõi trong tương phản màu / nổ phụ).
  - `random`: Chọn ngẫu nhiên các kiểu trên.
  - Bổ sung hàm bắn pháo xếp chữ **`2027`** tự động kích hoạt khi kết thúc đếm ngược Giao Thừa / Thử Giao Thừa 5s và trong cao trào Đại Tiệc.
- **Tương tác Người dùng:**
  - Click / chạm hoặc kéo (có tiết lưu khoảng cách/thời gian) trên `#fireworksCanvas` để bắn pháo tới đúng tọa độ con trỏ.
  - Hỗ trợ phím tắt tiện lợi: `Space` (bắn pháo ngẫu nhiên), `Escape` (đóng modal Lì Xì).
- **Đếm ngược Tết Nguyên Đán 2027 & Chế độ Thử Giao Thừa 5s:**
  - Tính chính xác thời gian còn lại tới `2027-02-06T00:00:00+07:00` (Giao Thừa Tết Đinh Mùi). Khi về 0, cập nhật `#countdownStatus` sang lời chúc năm mới và tự động khai hỏa Đại Tiệc.
  - Nút `#demoCountdownBtn` chạy đếm ngược trực quan `5 -> 4 -> 3 -> 2 -> 1 -> 2027!` trên `#bigCountdownOverlay`, phát âm báo nhịp và bắn Đại Tiệc + pháo chữ `2027`.
- **Đại Tiệc Pháo Hoa (`#finaleBtn`) & Tự Động Bắn (`#toggleAutoBtn`):**
  - Tự động bắn nhịp nhàng ở chế độ mặc định (`BẬT`), có thể bật/tắt tức thì.
  - Đại Tiệc bắn loạt phối hợp nhiều đợt theo hình quạt và đồng loạt trong ~6 giây.
- **Rút Lì Xì (`#wishBtn`, `#wishModal`, `#closeWishBtn`):**
  - Kho 15+ lời chúc Tết Đinh Mùi 2027 ý nghĩa, rút ngẫu nhiên không lặp liền kề; bấm `#closeWishBtn` sẽ đóng hộp thoại và bắn một loạt pháo chúc mừng.
- **Âm Thanh Pháo Hoa Tổng Hợp 100% Web Audio API (`#soundBtn`):**
  - Không dùng tệp âm thanh rời (tránh lỗi 404). Tự tổng hợp tiếng rít phóng pháo, tiếng nổ trầm có bộ lọc thông thấp, tiếng lách tách tia lửa, tiếng bíp đếm ngược và chuông rút lì xì.
  - Tự động mở khóa `AudioContext` ở lần tương tác đầu tiên, bật/tắt gọn qua `#soundBtn`.

### C. Kiểm tra `index.html`
- Giữ nguyên toàn bộ ID và cấu trúc giao diện đã có trong `index.html` để bảo toàn tính tương thích. (Chỉ tinh chỉnh nhỏ nếu phát hiện thiếu thuộc tính accessibility hoặc bổ sung tùy chọn `Chữ 2027` vào `#shapeSelect` khi người dùng yêu cầu).

## 3. Kế hoạch Kiểm chứng & Nghiệm thu
1. Kiểm tra cú pháp JavaScript bằng `node --check script.js` qua `<run_command>`.
2. Chạy kiểm định runtime thực tế bằng `<inspect_runtime entry="index.html" duration_ms="2500" />` để xác nhận:
   - Không có lỗi console (`console.error` / `pageerror`).
   - Không có tài nguyên thiếu (HTTP 404).
   - Canvas khởi chạy, hoạt ảnh render ổn định và các nút điều khiển phản hồi đúng.