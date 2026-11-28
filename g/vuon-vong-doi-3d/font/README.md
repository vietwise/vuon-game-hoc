# Font tự chứa (K5 · 0.6)

Game dùng hai font chữ theo bộ nhận diện Vườn Game-học: **Quicksand** (tiêu đề) và **Nunito** (thân bài), cả hai đều giấy phép SIL Open Font License, có bộ chữ tiếng Việt.

`index.html` khai báo `@font-face` trỏ vào bốn tên tệp sau (có tệp nào dùng tệp đó, ưu tiên woff2):

| Tệp | Lấy ở đâu |
|---|---|
| `Quicksand[wght].woff2` hoặc `Quicksand[wght].ttf` | https://fonts.google.com/specimen/Quicksand → Get font → Download all, lấy tệp biến thiên `Quicksand-VariableFont_wght.ttf`, đổi tên |
| `Nunito[wght].woff2` hoặc `Nunito[wght].ttf` | https://fonts.google.com/specimen/Nunito → tệp `Nunito-VariableFont_wght.ttf`, đổi tên |

Chưa có tệp trong thư mục này thì game vẫn chạy: có mạng sẽ lấy font từ Google Fonts, không mạng dùng font hệ thống (Trebuchet MS / Segoe UI). Phiên đám mây 20/10/2026 không tải được từ Google Fonts và GitHub nên chưa chép sẵn; chị (hoặc phiên cục bộ) chép hai tệp vào đây rồi commit là xong K5 trọn vẹn.
