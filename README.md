# Reef IDE (`v1.5.5`)

**Reef IDE** là phần mềm lập trình tích hợp trợ lý AI chạy độc lập trên **Windows 10/11 (64-bit)**. Bạn chỉ cần tải 1 file `.exe` về bấm cài là dùng ngay — **không cần cài VS Code trước**, không cần quyền quản trị (Admin).

> Nói đơn giản: Reef giống như một trình soạn thảo code quen thuộc (bên trái là thư mục file, ở giữa là khung xem/sửa code) có gắn sẵn một trợ lý AI ở khung bên phải để đọc file, sửa code, chạy lệnh, kiểm tra lỗi và làm việc trực tiếp trên máy cho bạn.

---

## 1. Tải về & Cài đặt (3 bước bấm chuột)

- **[Tải Reef-Setup-1.5.5-x64.exe (Bộ cài Windows 64-bit)](https://github.com/TheHilichurl/Reef/releases/latest/download/Reef-Setup-1.5.5-x64.exe)**
- [Xem tất cả phiên bản & ghi chú phát hành (Releases)](https://github.com/TheHilichurl/Reef/releases/latest)

**Cách cài lần đầu:**
1. Tải file `Reef-Setup-1.5.5-x64.exe` ở link trên.
2. Nhấp đúp chuột vào file vừa tải.
   - *Lưu ý:* Nếu Windows hiện bảng xanh **Windows protected your PC (SmartScreen)** do file chưa mua chứng chỉ ký số thương mại, bấm **More info** -> bấm **Run anyway**.
3. Bấm **Install** và chờ xong -> Reef IDE tự động mở lên (có sẵn biểu tượng trên Desktop, Start Menu và menu chuột phải **Open with Reef** khi bấm vào thư mục).

**Cách cập nhật khi có bản mới:**
- Chỉ cần tải file `Reef-Setup-<version>-x64.exe` mới và nhấp đúp cài đè lên.
- Bộ cài tự đóng Reef cũ, cập nhật bản mới và mở lại — **giữ nguyên 100% cài đặt, theme, API Key, MCP và lịch sử chat cũ của bạn**.

**Bộ cài đã gói sẵn tất cả (không cần cài thêm gì để chạy cơ bản):**
- Phần mềm IDE độc lập (`Reef.exe`) và lõi AI daemon chạy cục bộ bằng Rust (`bin/reef.exe`).
- Bộ đọc chữ trên màn hình offline (`OCR/ReefOCR.exe`, hỗ trợ tiếng Việt / tiếng Anh).
- Bộ chuyển giọng nói thành chữ offline (`Whisper-Small` chạy thẳng trên máy).

---

## 2. Giao diện thực tế

![Giao diện khung làm việc Reef IDE](docs/images/reef-workbench.png)

![Giao diện cài đặt Reef Settings](docs/images/reef-settings.png)

---

## 3. Hướng dẫn sử dụng từ A đến Z (Cho người chưa dùng bao giờ)

Chỉ cần làm đúng **5 bước** sau là bạn dùng thành thạo Reef ngay trong 2 phút:

### Bước 1: Mở thư mục dự án muốn làm việc
- **Cách 1 (nhanh nhất):** Ra màn hình Windows, bấm chuột phải vào thư mục code của bạn -> chọn **Open with Reef**.
- **Cách 2:** Trong Reef, bấm menu **File -> Open Folder...** rồi chọn thư mục dự án.
- *Nếu bạn chưa mở thư mục nào (cửa sổ trống):* Reef vẫn chat bình thường và tự dùng thư mục nháp riêng ở `%APPDATA%\Reef\scratch` để không làm bẩn thư mục cài đặt.

### Bước 2: Gắn API Key (chìa khóa để AI hoạt động)
> **API Key là gì?** Reef là phần mềm chạy trên máy bạn, không tự bán gói AI. Bạn lấy một mã khóa (API Key) từ nhà cung cấp AI bạn đang dùng (OpenAI, Anthropic Claude, Google Gemini, DeepSeek, Zhipu GLM, MeoAI, hoặc Ollama miễn phí chạy trên máy) rồi dán vào Reef.

1. Nhìn lên góc trên cùng bên phải của khung chat AI, bấm vào **biểu tượng bánh răng** (mở tab **Reef Settings**).
2. Ở cột menu bên trái, bấm **API Keys**.
3. Ở ô **Provider Gateway Preset**, chọn nhà cung cấp bạn có key (hoặc chọn **Custom Gateway URL** nếu dùng địa chỉ riêng).
4. Dán mã khóa vào ô **API Key**, rồi bấm nút **Connect & Discover**.
5. Khi thấy báo số model sẵn sàng là xong. Key của bạn được Windows DPAPI mã hóa và lưu riêng trên máy bạn, không gửi đi đâu khác.

### Bước 3: Chọn Model AI & Mức độ suy nghĩ (Effort)
1. Nhìn xuống góc dưới bên trái ô nhập chat, bấm vào nút hiển thị tên model (**Select model**).
2. Chọn model bạn muốn dùng. Reef tự nhớ model này cho lần mở app sau (không bị nhảy về model khác).
3. Nếu model có hỗ trợ suy nghĩ sâu, bạn chọn mức **Effort** ngay bên cạnh:
   - **Auto**: Để mặc định của model.
   - **Off / Low**: Trả lời nhanh, tốn ít token (hợp hỏi đáp đơn giản, sửa nhỏ).
   - **Medium / High / Max**: Suy nghĩ kỹ hơn cho bài khó, sửa nhiều file, gỡ lỗi phức tạp.

### Bước 4: Chọn quyền hạn & chế độ làm việc
Nhìn xuống góc dưới bên phải ô nhập chat, bấm vào **nút hình cái khiên** (mặc định là **Turbo**):

| Nhóm | Tùy chọn | Nghĩa là gì? (Nên chọn khi nào?) |
| :--- | :--- | :--- |
| **Quyền chạy lệnh** | **Request Review** | Hỏi xác nhận trước khi sửa file hoặc chạy lệnh nguy hiểm (an toàn nhất cho người mới). |
| | **Auto** | Tự quyết định các lệnh cơ bản, hỏi khi cần thiết. |
| | **Turbo** | Cho phép AI tự sửa file và chạy lệnh luôn không hỏi lại (nhanh nhất). |
| **Chế độ việc** | **Standard** | Làm mọi việc: viết code, sửa file, chạy lệnh kiểm tra. |
| | **Plan** | Chỉ đọc code và viết bản kế hoạch để bạn duyệt, **không tự sửa file**. |
| | **PC-Ops** | Tập trung chụp màn hình đọc chữ (OCR) và thao tác ứng dụng Windows. |
| | **Debug** | Gỡ lỗi bằng breakpoint/debugger. |
| | **Research** | Chỉ đọc mã nguồn và tra cứu phân tích sâu, không sửa file. |

### Bước 5: Gõ yêu cầu và gửi
1. Gõ yêu cầu bằng **tiếng Việt hoặc tiếng Anh** vào ô `Ask anything, @ to mention, / for commands`.
2. **Đính kèm file hoặc ảnh cực dễ:**
   - Bấm nút **`+`** góc dưới trái ô chat để chọn file/ảnh; **hoặc**
   - **Kéo thả** trực tiếp file/ảnh từ Windows Explorer vào khung chat; **hoặc**
   - **Copy file hoặc chụp màn hình rồi bấm `Ctrl+V`** thẳng vào ô chat.
3. **Nói bằng giọng nói (Voice):** Bấm nút **Micro** ở góc dưới phải ô chat để nói, bấm lần nữa để dừng — máy tự chuyển giọng nói thành chữ hoàn toàn offline.
4. Bấm **Enter** (hoặc nút mũi tên gửi) để AI làm việc. (Dùng `Shift + Enter` để xuống dòng khi đang gõ).

---

## 4. Mẹo dùng hàng ngày (Cực dễ nhớ)

### Xem lại và duyệt code AI vừa sửa (Keep / Discard)
- Sau khi AI tạo hoặc sửa file, phía trên ô nhập chat hiện thanh **`X files changed (+dòng thêm / -dòng xóa)`**.
- Bấm nút **Review** -> Reef mở file ra và hiện nút **Keep** (giữ lại) hoặc **Discard** (bỏ đi) ngay trên từng đoạn code sửa đổi.
- Muốn giữ hết: bấm dấu **tích xanh** (`Keep All`). Muốn hoàn tác toàn bộ lượt sửa đó: bấm **mũi tên quay lại** (`Discard All` / hoặc gõ `/undo`).

### Dừng AI giữa chừng & Nhắn thêm khi AI đang bận
- **Muốn dừng ngay:** Bấm nút **Stop** (ô vuông màu đỏ). Nếu AI đang chạy lệnh bị kẹt, bấm **Stop** thêm lần thứ 2 để ngắt cưỡng bức ngay lập tức. Nếu AI chưa kịp sửa file nào, lượt bị dừng sẽ bị xóa sạch để không làm rối câu hỏi sau.
- **Muốn dặn thêm khi AI đang chạy:** Cứ gõ tiếp và bấm Enter:
  - Mặc định (**Queue**): Tin nhắn xếp vào hàng đợi phía trên ô chat. Bạn có thể bấm **Send now** để đẩy thẳng tin đó vào cho AI biết ngay giữa chừng mà không làm AI quên việc đang làm, hoặc bấm sửa/xóa tin trong hàng đợi.
  - Nếu muốn mỗi lần gõ khi bận là gửi thẳng vào luôn, vào **Reef Settings -> General -> When sending while busy** đổi sang **Direct**.

### Sửa câu hỏi cũ hoặc chạy lại (Edit & Retry)
- **Sửa câu hỏi cũ:** Di chuột vào tin nhắn của bạn -> bấm biểu tượng **cây bút** -> sửa nội dung rồi bấm **Save & Resend** (có thể tích thêm ô hoàn tác các file đã sửa sau lượt đó).
- **Làm lại câu trả lời của AI:** Bấm nút **xoay vòng (Retry)** dưới câu trả lời của AI để xóa lượt trả lời cũ và chạy lại đúng câu hỏi đó (không bị nhân đôi tin nhắn).

### Lịch sử chat toàn cục (Đổi thư mục không mất)
- Bấm vào tên cuộc trò chuyện ở **góc trên trái khung chat** để mở danh sách **History**.
- Có 2 tab: **All** (tất cả cuộc trò chuyện từ mọi thư mục) và **This Workspace** (chỉ thư mục đang mở).
- Bạn có thể **Ghim (Pin)**, **Đổi tên**, **Xuất ra file `.md`** hoặc **Xóa** từng cuộc trò chuyện.
- Khi mở lại một thư mục cũ, Reef tự mở lại cuộc trò chuyện gần nhất của thư mục đó. Nếu bạn mở một cuộc trò chuyện từ thư mục khác, phía trên chat sẽ hiện thanh thông báo kèm nút **Open Folder** để chuyển sang thư mục đó bằng 1 cú bấm.
- Muốn bắt đầu cuộc trò chuyện mới hoàn toàn: bấm nút **`+`** ở góc trên phải khung chat.

### Gọi nhanh file bằng `@` và Lệnh tắt bằng `/`
Gõ **`@`** trong ô chat để đính kèm ngữ cảnh chuẩn xác (đỡ tốn token):

| Gõ trong ô chat | Tác dụng |
| :--- | :--- |
| `@ten_file` | Tìm và đính kèm nhanh 1 file trong dự án |
| `@folder:ten_thu_muc` | Đính kèm danh sách cây file của 1 thư mục |
| `@symbol:ten_ham` | Tìm nhanh tên hàm/class/struct trong code |
| `@git` | Đính kèm trạng thái `git status` và `git diff` hiện tại |
| `@problems` | Đính kèm toàn bộ lỗi đỏ / cảnh báo đang có trong trình soạn thảo |

Gõ **`/`** ở đầu ô chat để chạy lệnh nhanh:

| Lệnh | Tác dụng |
| :--- | :--- |
| `/plan`, `/research`, `/pc`, `/debug` | Chuyển nhanh chế độ làm việc |
| `/effort low` (hoặc `medium`, `high`, `max`, `off`, `default`) | Đổi nhanh mức suy nghĩ của model hiện tại |
| `/review` | Nhờ AI kiểm tra và nhận xét toàn bộ code vừa sửa trong Git |
| `/compact` | Nén bớt bộ nhớ cuộc trò chuyện khi chat quá dài (vòng tròn % ở góc dưới phải đầy) |
| `/undo` | Hoàn tác lượt sửa file gần nhất từ bản sao lưu |
| `/clear` | Bắt đầu cuộc trò chuyện mới |
| `/theme` | Mở nhanh bảng đổi màu giao diện |
| `/bugreport` | Copy log chẩn đoán lỗi giao diện vào clipboard (không chứa code/prompt/API key) |

### Đổi giao diện, bật/tắt Reefy & Thông báo trên máy tính
Mở **Reef Settings** (biểu tượng bánh răng góc trên phải khung chat):
- **General (Cài đặt chung):** Mọi thay đổi đều tự động lưu. Tại đây bạn chỉnh:
  - **When sending while busy:** Chế độ `Queue` hay `Direct`.
  - **Daily budget guard (USD):** Giới hạn chi tiêu API mỗi ngày (`0` = không giới hạn).
  - **Voice Input Language:** Ngôn ngữ nhận dạng giọng nói (`Auto`, `Tiếng Việt`, `English`).
  - **Inline Code Suggestions:** Gợi ý code mờ khi đang gõ — **mặc định TẮT (0 token)**, chỉ chạy khi bạn tự bật và có cảnh báo khi dùng từ 200K token/ngày.
  - **Desktop Completion Notification & Completion Sound:** Bật thông báo Windows góc màn hình máy tính khi AI làm xong hoặc cần hỏi bạn (có nút **Test Notification** để thử ngay, click vào thông báo sẽ tự bật cửa sổ Reef lên).
  - **Custom Agent Rules:** Luật riêng cho AI luôn nhớ ở mọi cuộc trò chuyện (`config/rules.md`).
- **Appearance (Giao diện):** Đổi qua lại phong cách **Standard** (hiện đại) và **Pixel 2D** (cổ điển), chọn theme Sáng/Tối, tự chọn màu nền bất kỳ và thanh trượt màu nhấn **Coral RGB**.
- **Reefy Mascot (Nhân vật đồng hành):**
  - Chuột trái vào Reefy để chọc, chuột phải để cho ăn / xoa đầu, giữ chuột kéo để dời chỗ.
  - Có nút bật/tắt hẳn Reefy, tắt/bật đi dạo, đổi kích thước (64px–240px), ngôn ngữ thoại (`Auto / Tiếng Việt / English`), trang phục và kiểu tóc.
- **Tools & MCP:** Gắn thêm các máy chủ MCP bên ngoài (có nút Test kiểm tra sống/chết và nhập biến môi trường ENV), tạo/chạy **Skills** (`.md`), **Recipes** và **Schedules** (lịch tự chạy).

---

## 5. Gặp sự cố thường gặp thì xử lý thế nào?

| Tình huống | Cách xử lý nhanh |
| :--- | :--- |
| Mở lên chưa thấy model nào để chọn | Bấm bánh răng -> **API Keys** -> dán API Key của bạn -> bấm **Connect & Discover**. |
| AI không sửa file mà chỉ nói kế hoạch | Kiểm tra nút hình cái khiên góc dưới phải ô chat xem có đang ở chế độ **Plan** hoặc **Research** không; đổi lại về **Standard**. |
| Bấm nút Micro không ra tiếng Việt chuẩn | Vào **Reef Settings -> General -> Voice Input Language** chọn cứng **Tiếng Việt (vi)**. |
| Không thấy thông báo Windows khi AI xong việc | Vào **Reef Settings -> General** bấm **Test Notification**; kiểm tra xem Windows **Do Not Disturb / Focus Assist** có đang bật tắt thông báo không. |
| Gặp lỗi giao diện lạ muốn báo tác giả | Gõ `/bugreport` trong khung chat (hoặc bấm **Copy Diagnostics** trong **Settings -> General**) rồi dán vào GitHub Issues. File log này chỉ chứa sự kiện kỹ thuật, hoàn toàn không có nội dung chat, mã nguồn hay API Key. |

---

## 6. Phạm vi thực tế & Giới hạn cần biết

- **Hệ điều hành:** Chỉ hỗ trợ **Windows 10/11 64-bit (`x86_64`)**. Không hỗ trợ Linux/macOS do lớp Win32 GUI/OCR/DPAPI viết riêng cho Windows.
- **Tự dùng API Key (BYOK):** Reef không cung cấp sẵn hạn mức AI miễn phí; tốc độ, chất lượng trả lời và chi phí phụ thuộc hoàn toàn vào nhà cung cấp/model bạn gắn vào.
- **Công cụ tùy chọn trên máy:** Các tính năng lõi (soạn thảo, tìm kiếm code cục bộ, OCR, giọng nói, SQLite) chạy được ngay trên máy Windows trắng. Một số tính năng mở rộng chỉ cần thêm công cụ phổ thông nếu bạn dùng tới: `git` (cho `@git`/git diff), `Node.js` hoặc `Python` (nếu tự gắn thêm MCP server bên ngoài hoặc debug Python), `Python + playwright` (cho công cụ duyệt web tự động).
- **Yêu cầu CPU cho OCR:** `OCR/ReefOCR.exe` biên dịch với tập lệnh AVX2/FMA (có trên hầu hết CPU Intel đời 2013+ / AMD Ryzen). Trên CPU quá cũ không có AVX2, tính năng chụp màn hình vẫn chạy nhưng bỏ qua bước OCR cục bộ.
- **Mức dùng RAM:** Do chạy trên nhân Electron IDE + daemon Rust cục bộ, RAM khi mở rỗi vào khoảng ~350–600 MB (tương đương VS Code), tăng tạm thời khi bật OCR/STT offline rồi tự giải phóng khi rảnh.

---

## 7. Dành cho Lập trình viên (Fork, Build & Kiểm thử từ mã nguồn)

Repository này sạch hoàn toàn dữ liệu cá nhân: bạn có thể fork/clone về bất kỳ máy Windows trắng nào để sửa đổi và build lại.

### Cấu trúc thư mục chính

| Thư mục / Tệp | Vai trò |
| :--- | :--- |
| `crates/harness-core` | CRUD file có khóa nguyên tử, bộ lập chỉ mục code cục bộ (0 token), Win32/SQLite tools, MCP client, DAP client, cầu nối OCR/STT, trình nạp Skills |
| `crates/patch-engine` | Áp dụng V4A patch, tự sao lưu trước khi sửa (`agent-workspace/backups/`), hoàn tác |
| `crates/llm-client` | Giao tiếp streaming Anthropic / OpenAI-compat / Gemini, két khóa DPAPI, schema công cụ |
| `crates/agent-engine` | Vòng lặp ReAct, nén ngữ cảnh phiên dài (50–100+ lượt), subagent, steering, scheduler |
| `crates/mcp-server` | Server JSON-RPC 2.0 qua Windows Named Pipe (`\\.\pipe\reef_mcp`) và `stdio` |
| `crates/desktop-app` | `reef.exe` (CLI + daemon) và `reef-ide.exe` / `Reef.exe` (GUI launcher không hiện cửa sổ đen) |
| `ide-extensions/reef-workbench` | Giao diện Chat, Reef Settings, Inline Hunk Review, FIM, Reefy companion |
| `ide-extensions/reef-theme-pack` | Bộ giao diện Sáng / Tối tích hợp |
| `config/*.default.*` | Mẫu cấu hình mặc định sạch (tự copy sang file cục bộ gitignored ở lần chạy đầu) |
| `OCR/` | `ReefOCR.exe`, mã nguồn C++ (`OCR/src/`), ONNX Runtime DLL và model PP-OCRv6 / Vi-En |
| `installer/reef_setup.iss` | Kịch bản Inno Setup 6 tạo bộ cài `dist/Reef-Setup-<version>-x64.exe` |
| `scripts/` | Script tải runtime, tải model STT, chạy kiểm thử UX Matrix và đóng gói phát hành |

### Yêu cầu môi trường build
- [Rust toolchain](https://rustup.rs/) (`cargo`, `rustc`)
- PowerShell 5.1+ (có sẵn trên Windows)
- [Node.js 20+](https://nodejs.org/)
- Tùy chọn: Python 3 + `playwright` (nếu chạy tầng kiểm thử giao diện thật `qa_ux_browser.py`)
- Tùy chọn: [Inno Setup 6](https://jrsoftware.org/isinfo.php) (`winget install --id JRSoftware.InnoSetup -e`) nếu muốn biên dịch file `.exe` bộ cài

### Các bước build & kiểm thử

```powershell
# 1. Clone repo
git clone https://github.com/TheHilichurl/Reef.git
cd Reef

# 2. Tải portable IDE runtime vào ide-runtime/ (chỉ cần chạy lần đầu)
powershell -ExecutionPolicy Bypass -File scripts\install_ide_runtime.ps1

# 3. (Tùy chọn) Tải model Whisper-Small INT8 ONNX offline vào STT/models/whisper-small/
powershell -ExecutionPolicy Bypass -File scripts\install_stt_models.ps1

# 4. Chạy bộ kiểm thử Rust + Extension + UX Matrix tự động (0 chi phí API)
powershell -ExecutionPolicy Bypass -File scripts\verify_workspace.ps1
node scripts\qa_ux_matrix.mjs --skip-rust

# 5. Build bản release (target/release/reef.exe & target/release/reef-ide.exe)
cargo build --release -p desktop-app

# 6. Chạy thử Reef IDE trực tiếp từ repo
.\Launch-Reef.cmd
```

### Đóng gói bộ cài phát hành

```powershell
# Biên dịch bộ cài 1-click dist/Reef-Setup-1.5.5-x64.exe (và tùy chọn ZIP)
powershell -ExecutionPolicy Bypass -File scripts\package_release.ps1 -Version 1.5.5 -BuildInstaller
```

## Bảo mật & Quyền riêng tư

- Các file cấu hình theo dõi trong Git (`config/*.default.*`) không chứa mật khẩu, API Key hay đường dẫn máy cá nhân. Các cấu hình cục bộ (`config/system.toml`, `config/providers.toml`, `config/mcp_servers.json`, `config/rules.md`) đều được đưa vào `.gitignore`.
- Mọi API Key nhập trong **Reef Settings -> API Keys** (hoặc qua `reef auth add --stdin`) được mã hóa theo từng tài khoản Windows bằng **Windows DPAPI** tại `%APPDATA%\Reef\vault.dpapi`.
