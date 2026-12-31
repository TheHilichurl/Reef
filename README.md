# Reef IDE (`v1.5.6`)

**Reef IDE** là trình soạn thảo lập trình tích hợp trợ lý AI chạy độc lập trên **Windows 10/11 (64-bit)**. Tải 1 file `.exe` bấm cài là chạy ngay — không cần cài VS Code trước, không cần quyền Admin.

## Tải về & Cài đặt

- **[Tải Reef-Setup-1.5.6-x64.exe (Windows x64)](https://github.com/TheHilichurl/Reef/releases/latest/download/Reef-Setup-1.5.6-x64.exe)**
- [Trang Releases & mã kiểm tra SHA-256](https://github.com/TheHilichurl/Reef/releases/latest)

1. Nhấp đúp `Reef-Setup-1.5.6-x64.exe`. Nếu Windows hiện bảng xanh **SmartScreen**, bấm **More info -> Run anyway**.
2. Bấm **Install** -> xong là app tự mở (có sẵn icon Desktop, Start Menu và chuột phải **Open with Reef** trên thư mục).
3. **Cập nhật bản mới:** Chạy file `.exe` mới đè thẳng lên — tự đóng bản cũ và **giữ nguyên 100% cài đặt, theme, API Key, MCP và lịch sử chat**.

![Giao diện khung làm việc Reef IDE](docs/images/reef-workbench.png)

![Giao diện cài đặt Reef Settings](docs/images/reef-settings.png)

---

## Hướng dẫn sử dụng nhanh (5 bước cho người mới)

1. **Mở thư mục dự án:** Chuột phải vào thư mục code trên Windows chọn **Open with Reef** (hoặc trong app bấm **File -> Open Folder...**). Nếu mở cửa sổ trống, Reef tự dùng thư mục nháp `%APPDATA%\Reef\scratch`.
2. **Gắn API Key (chìa khóa để AI trả lời):** Bấm biểu tượng **bánh răng** (góc trên phải khung chat) -> **API Keys** -> chọn nhà cung cấp (`MeoAI`, `DeepSeek`, `GLM`, `OpenAI`, `Anthropic`, `Gemini`, `Ollama`, hoặc `Custom`) -> dán key -> bấm **Connect & Discover**. Key được mã hóa cục bộ bằng Windows DPAPI.
3. **Chọn Model & mức suy nghĩ (Effort):** Bấm ô tên model góc dưới trái khung chat. Reef tự nhớ model bạn chọn qua các lần khởi động lại. Mức **Effort**: `Off / Low` (nhanh, tiết kiệm) đến `Medium / High / Max` (suy nghĩ sâu cho bài khó).
4. **Chọn quyền & chế độ làm việc:** Bấm biểu tượng **khiên** góc dưới phải khung chat:
   - **Quyền:** `Request Review` (hỏi trước khi sửa/chạy lệnh) | `Auto` (tự quyết lệnh cơ bản) | `Turbo` (chạy thẳng không hỏi).
   - **Chế độ:** `Standard` (code đầy đủ) | `Plan` (chỉ lập kế hoạch, không sửa file) | `PC-Ops` (OCR & điều khiển Windows) | `Debug` (gỡ lỗi) | `Research` (chỉ đọc phân tích).
5. **Gõ yêu cầu & gửi:** Gõ tiếng Việt/tiếng Anh bình thường và bấm **Enter** (`Shift+Enter` để xuống dòng).
   - **Đính kèm file/ảnh:** Bấm nút `+`, kéo thả trực tiếp từ Windows Explorer, hoặc `Ctrl+V` ảnh/file vào ô chat.
   - **Nói bằng giọng nói:** Bấm nút **Micro** (nhận dạng offline ngay trên máy, chỉnh ngôn ngữ tại **Settings -> General**).

### Thao tác dùng hằng ngày

| Muốn làm gì? | Bấm ở đâu? |
| :--- | :--- |
| **Duyệt code AI vừa sửa** | Bấm **Review** trên thanh `X files changed` -> chọn **Keep** (giữ) hoặc **Discard** (bỏ) từng đoạn / cả file, hoặc gõ `/undo`. |
| **Dừng AI đang chạy** | Bấm nút **Stop** (bấm lần 2 để ngắt cưỡng bức ngay lập tức). Nếu chưa sửa file nào, lượt hủy bị xóa sạch khỏi ngữ cảnh AI. |
| **Nhắn thêm khi AI đang bận** | Cứ gõ và Enter -> tin vào hàng đợi (**Queue**), bấm **Send now** để chen vào giữa lượt mà AI không quên việc cũ (hoặc đổi sang **Direct** trong **Settings -> General**). |
| **Sửa câu hỏi / làm lại** | Di chuột vào tin của bạn bấm **cây bút** để sửa & tua lại; bấm **Retry** dưới tin AI để chạy lại đúng lượt đó không nhân đôi tin nhắn. |
| **Mở lại chat cũ / đổi thư mục** | Bấm tiêu đề ở góc trên trái khung chat -> tab **All** (mọi thư mục) hoặc **This Workspace**. Hỗ trợ Ghim, Đổi tên, Xuất `.md`, và nút **Open Folder** khi xem chat từ thư mục khác. |
| **Đính kèm nhanh bằng `@`** | `@ten_file`, `@folder:thu_muc`, `@symbol:ten_ham`, `@git` (status + diff), `@problems` (lỗi đỏ hiện tại). |
| **Lệnh tắt bằng `/`** | `/plan`, `/research`, `/pc`, `/debug`, `/effort <mức>`, `/review`, `/compact`, `/undo`, `/theme`, `/clear`, `/bugreport`. |
| **Tùy biến giao diện & Reefy** | **Settings -> Appearance** (Sáng/Tối, màu nền tự chọn, Coral RGB, phong cách **Pixel 2D**); **Settings -> Reefy Mascot** (bật/tắt, đổi kích thước/ngôn ngữ; chuột trái chọc, chuột phải cho ăn/xoa đầu, kéo thả dời vị trí). |
| **Thông báo & Mở rộng** | Xong việc hiện **Windows Desktop Notification** góc màn hình (test tại **Settings -> General**). Quản lý MCP trực quan tại **Settings -> Tools & MCP** (hiển thị đầy đủ MCP đang kết nối + danh sách tools, tạo/sửa bằng **Form** hoặc dán trực tiếp JSON không cần tạo file sẵn). Gợi ý code mờ (FIM) mặc định **TẮT (0 token)**, bật thủ công trong **Settings -> General**. |

---

## Số liệu kỹ thuật thực đo (`v1.5.6`)

| Hạng mục | Số liệu thực tế |
| :--- | :--- |
| **Kiến trúc lõi** | 6 crates Rust (`harness-core`, `patch-engine`, `llm-client`, `agent-engine`, `mcp-server`, `desktop-app`) + Electron IDE runtime độc lập |
| **Giới hạn Tool Turns** | **Không giới hạn lượt gọi tool** (mặc định chạy tới khi hoàn tất, chạm ngân sách ngày hoặc bạn bấm Stop) |
| **Dung lượng đóng gói** | Bộ cài full: ~**`458 MB`** (gồm IDE + `bin/reef.exe` + `Reef.exe` + `ReefOCR.exe` PP-OCRv6 Vi/En + `Whisper-Small` INT8 ONNX) |
| **Lập chỉ mục & Tìm kiếm code** | Rust BM25 + symbol index cục bộ (`.reef/index/`) — **`0` API token** |
| **KV Prompt Cache** | Kiến trúc prefix tĩnh 2 tầng + nén phiên dài 50–100+ lượt, đạt **`>= 95%`** (thực đo `97–98.4%` trên gateway hỗ trợ cache) |
| **Tốc độ ngắt (`Stop`)** | Ngắt shell bị treo + cây tiến trình con (`taskkill /T /F`) trong **`< 50 ms`**, **`0`** zombie process, watchdog cưỡng bức cứng `1.5s` |
| **Ổn định giao diện** | **`0 px`** nhảy cuộn trên 40 lượt chat; vùng thinking thu gọn cuộn mượt (`<= 176 px`); ô nhập prompt tự giãn tối đa **`35%`** chiều cao khung chat; Reefy hỗ trợ **35 hoạt ảnh** (gồm `scripting`, `testing`, `debugging`, `analyzing`) |
| **Độ phủ kiểm thử tự động** | **`137/137`** Rust tests + **`28`** cụm JS Workbench VM tests + **`16/16`** Real-Browser Playwright tests (5 theme WCAG + Pixel 2D + `320px`/`780px`) + **`12/12`** Live `reef.exe` E2E tests (`0` chi phí API) |
| **Mức RAM thực tế** | ~**350–600 MB** khi rỗi (tương đương VS Code); tăng tạm thời khi chạy OCR/STT ONNX và tự giải phóng khi nhàn rỗi |
| **Giới hạn hệ thống** | Chỉ hỗ trợ **Windows 10/11 x64**; tự dùng API Key (BYOK); `ReefOCR.exe` cần CPU có AVX2/FMA (CPU cũ tự fallback bỏ OCR); các công cụ tùy chọn như `git`, `Node.js`, `Python` chỉ cần nếu dùng tính năng tương ứng |

---

## Build & Kiểm thử từ mã nguồn (Dành cho Dev)

Yêu cầu trên máy Windows trắng: [Rust](https://rustup.rs/), PowerShell 5.1+, [Node.js 20+](https://nodejs.org/) (tùy chọn: Python + `playwright` cho browser QA, [Inno Setup 6](https://jrsoftware.org/isinfo.php) để biên dịch `.exe`).

```powershell
git clone https://github.com/TheHilichurl/Reef.git
cd Reef

# Tải runtime IDE độc lập (lần đầu) & tùy chọn model giọng nói offline
powershell -ExecutionPolicy Bypass -File scripts\install_ide_runtime.ps1
powershell -ExecutionPolicy Bypass -File scripts\install_stt_models.ps1

# Chạy toàn bộ bộ test Rust + Extension + Real-Browser + Daemon E2E (0 chi phí API)
powershell -ExecutionPolicy Bypass -File scripts\verify_workspace.ps1
node scripts\qa_ux_matrix.mjs --skip-rust

# Build release & chạy thử hoặc đóng gói bộ cài 1-click
cargo build --release -p desktop-app
.\Launch-Reef.cmd
powershell -ExecutionPolicy Bypass -File scripts\package_release.ps1 -Version 1.5.6 -BuildInstaller
```

- **Bảo mật:** File theo dõi trong Git (`config/*.default.*`) không chứa mật khẩu, API Key hay đường dẫn cá nhân. Toàn bộ cấu hình riêng nằm trong `.gitignore`; API Key lưu mã hóa theo user Windows tại `%APPDATA%\Reef\vault.dpapi`.

---

## Điều khoản sử dụng & Bản quyền

Copyright (c) 2026 **TheHilichurl (Reef IDE)**.

- **Được phép:** Bạn được quyền **fork**, tải mã nguồn, chỉnh sửa (**mod**), tùy biến tính năng và chia sẻ lại bản mod cho cá nhân hoặc cộng đồng.
- **Bắt buộc khi Fork / Mod:** Phải **giữ nguyên thông tin bản quyền tác giả gốc (`TheHilichurl / Reef IDE`)** và **ghi rõ liên kết về repository gốc** (`https://github.com/TheHilichurl/Reef`).
- **Nghiêm cấm:** Tuyệt đối **không được ăn cắp mã nguồn**, không xóa/ẩn thông tin tác giả gốc, không đổi tên thương hiệu rồi mạo nhận là sản phẩm do mình tự phát triển, và không đóng gói kinh doanh/bán lại trái phép khi chưa có sự đồng ý bằng văn bản của tác giả.
