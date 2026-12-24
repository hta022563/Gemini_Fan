# Danh sách Công việc (Task Checklist)

## Pha 1: Lập kế hoạch & Kiểm tra Hiện trạng
- [x] Khảo sát thư mục workspace và đọc cấu trúc `index.html`
- [x] Xác định các tệp còn thiếu (`style.css`, `script.js`) và lập kế hoạch triển khai chi tiết

## Pha 2: Triển khai Giao diện & Logic (Chờ duyệt kế hoạch)
- [ ] Tạo tệp `style.css` hoàn chỉnh (nền trời đêm, đường chân trời `.skyline`, đếm ngược, modal Lì Xì, thanh điều khiển responsive, ẩn/hiện UI)
- [ ] Tạo tệp `script.js` hoàn chỉnh:
  - [ ] Động cơ Canvas 2D 60 FPS (khóa DPR, sao trời, vệt sáng, giới hạn hạt tối ưu hiệu năng)
  - [ ] Đủ 6 kiểu pháo hoa (`random`, `chrysanthemum`, `willow`, `ring`, `heart`, `double`) và hiệu ứng pháo chữ `2027`
  - [ ] Điều khiển chuột/cảm ứng (chạm & kéo bắn pháo) và phím tắt cơ bản
  - [ ] Đồng hồ đếm ngược Tết Đinh Mùi `06/02/2027` và chế độ Thử Giao Thừa 5s (`#bigCountdownOverlay`)
  - [ ] Chế độ Tự động bắn và Đại Tiệc Pháo Hoa
  - [ ] Hộp thoại Rút Lì Xì 2027 (`#wishModal`) kèm bắn pháo mừng
  - [ ] Bộ tổng hợp âm thanh Web Audio API (phóng, nổ, lách tách, đếm ngược, mở lộc) và nút bật/tắt âm thanh
  - [ ] Nút Ẩn/Hiện giao diện (`#hideUiBtn` / `#showUiBtn`)

## Pha 3: Kiểm thử & Nghiệm thu
- [ ] Kiểm tra cú pháp `script.js` bằng `node --check script.js`
- [ ] Chạy `<inspect_runtime entry="index.html" duration_ms="2500" />` xác nhận 0 lỗi runtime và 0 thiếu tài nguyên
- [ ] Cập nhật `walkthrough` tóm tắt kết quả bàn giao