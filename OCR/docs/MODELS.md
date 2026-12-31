# Model & pipeline kỹ thuật (đọc để hiểu sâu / tự sửa / thay model)

Tài liệu này giải thích từng bước ReefOCR xử lý một ảnh, dữ liệu vào/ra của từng model, và cách bạn có thể thay/tinh chỉnh.

## 1. Tổng quan pipeline

```
ảnh màn hình / file ảnh (RGB24, pixel vật lý)
   │
   ├─ [1] DETECTOR  models\det.onnx  (PP-OCRv6 det, DBNet, Paddle PIR export)
   │        input : float32 [N, 3, H, W]  (RGB, resize giữ tỉ lệ, cạnh dài ≤ det_max_side=1600, /255, mean/std ImageNet)
   │        output: probability map [N, 1, H, W] (xác suất pixel là chữ)
   │        post  : bitmap→ connected components (label 4/8 hướng) trên map ≥ det_thresh
   │                → unclip box, lọc score ≥ box_thresh → DetBox { x1,y1,x2,y2, quad[4], score }
   │
   ├─ [2] RECOGNIZER  models\vi_en_rec.onnx  (hoặc ppocrv6_medium_rec.onnx cho zh/ja)
   │        mỗi box → crop RGB → resize cao 48px giữ tỉ lệ → pad phải tới bội số 160
   │        normalize px/127.5 - 1.0 (BGR planar CHW), batch ≤16 theo băng width
   │        input : x float32 [B, 3, 48, Wpad]
   │                (vi_en_rec có thêm seg int32 [B, Wpad/8] = toàn 0)
   │        output: logits/prob [B, T, C]   (T = Wpad/8; C = 222 với vi_en_rec, 18.710 với PP-OCRv6 medium)
   │        decode: CTC greedy — argmax theo từng bước T, bỏ blank=0, gộp lớp lặp liên tiếp,
   │                ghép ký tự từ từ điển; confidence = trung bình xác suất các ký tự được phát
   │
   └─ [3] HẬU XỬ LÝ
            - lọc block rỗng / conf < min_conf
            - gom dòng thị giác (chồng dọc > 55% chiều cao min) → sort trái→phải → row 0..n
            - text = các block trong row nối bằng dấu cách, các row nối bằng '\n'
            - tọa độ: cộng offset gốc capture (origin_x, origin_y) → pixel vật lý tuyệt đối
            - tuỳ chọn --find: lowercase Unicode (LCMapStringEx) rồi substring; best = dòng khớp ngắn nhất
```

File source tương ứng:
- Capture + CLI + JSON + luồng tổng: `src\reef_ocr.cpp`
- Detector runner, resize/normalize, load ONNX Runtime động: `src\tpv_ocr_ort.hpp`
- DBNet connected-components + polygon + WIC PNG encode: `src\tpv_db_postproc.hpp`
- Recognizer, CTC AVX2, dictionary: `src\tpv_recognizer.hpp`, `src\tpv_rec_dicts_enc.hpp`

## 2. Các model trong gói

| File | Kích thước | Kiến trúc / nhiệm vụ | Input → Output | Vocab |
|---|---|---|---|---|
| `det.onnx` | 9,880,512 B | PP-OCRv6 detector (DBNet, Paddle PIR), model gốc `model_9880512.onnx` | `[N,3,H,W]` float → prob map `[N,1,H,W]` | — |
| `vi_en_rec.onnx` | 12,219,481 B | Vi/En CTC recognizer — tiếng Việt có dấu + Latin/Anh | `x [N,3,48,W]` + `seg [N,W/8]` int32 zeros → `[N,T,222]` softmax | 222 lớp: 0 blank, 1..93 upper, 94..186 lower, 187..196 số 0–9, 197..220 dấu câu/ký hiệu, 221 space |
| `ppocrv6_medium_rec.onnx` | 76,554,979 B | PP-OCRv6 medium rec — zh / ja / en / Latin | `x [N,3,48,W]` → `[N,T,18710]` softmax | 18.710 lớp (kèm `ppocrv6_medium_rec.dict.txt`) |
| `ppocrv6_medium_rec.json` / `vi_en_rec.json` | nhỏ | metadata cấu hình (pad, norm, input/output names) | — | — |
| `vi_en_dict.txt` | 664 B | danh sách ký tự Vi/En để tham khảo | — | — |

### Vì sao có 2 recognizer?

- `vi_en_rec` (12 MB, 222 lớp): rất nhẹ, nhanh, **chính xác tiếng Việt có dấu** (trường hợp test thực tế độ chính xác rất cao), nhưng **không có chữ Trung/Nhật/Hàn**.
- `ppocrv6_medium_rec` (76.5 MB, 18.710 lớp): đa ngôn ngữ zh/ja/en, chậm hơn ~2–4× và nặng RAM hơn; nhận tiếng Việt kém hơn vì vocab/trọng số thiên về CJK.
- ReefOCR chọn model theo `--lang`: mặc định `vie+eng` → `vi_en_rec`; nếu chuỗi lang chứa `zh`/`chi`/`ja`/`jpn` → medium.
- Bạn có thể thay file `models\vi_en_rec.onnx` bằng model khác cùng interface (input x + seg, output [N,T,C]) nhưng phải sửa bảng ký tự `kViEnDictMasked` trong `src\tpv_rec_dicts_enc.hpp` cho khớp vocab (hàm `load_embedded_dict`).

## 3. Chi tiết tiền xử lý Detector (trong `tpv_ocr_ort.hpp`)

- Ảnh RGB24 (gốc từ BitBlt/PrintWindow BGRx → đổi sang RGB).
- Resize giữ tỉ lệ sao cho cạnh dài ≤ `max_side` (mặc định 1600, có thể đổi bằng `--det-max-side`); cạnh được làm tròn lên bội số 32 (đúng theo yêu cầu stride của DBNet).
- Chuẩn hoá theo mean/std ImageNet: `(px/255 - mean)/std` với mean [0.485,0.456,0.406], std [0.229,0.224,0.225] (kênh RGB).
- Chạy ONNX session; lấy map xác suất; gọi `extract_db_boxes` trong `tpv_db_postproc.hpp`:
  - nhị phân hoá map theo `det_thresh` (mặc định 0.25),
  - connected components (union-find/BFS) → mỗi cụm lấy bbox + min-area rect → quad,
  - tính score trung bình trong box, lọc `score ≥ box_thresh` (0.50),
  - box nhỏ hơn 4px bị bỏ; box rộng >4000px bị cắt.
- Hàm `detect_batch` hỗ trợ nhiều ảnh cùng kích thước (dùng cho pipeline video của TPV); ReefOCR gọi `detect` 1 ảnh.

Tinh chỉnh thực dụng:
- Muốn nhanh hơn: `--det-max-side 1280` hoặc `960` (mất chữ rất nhỏ).
- Muốn bắt chữ mờ/nền tối: `--det-thresh 0.20 --box-thresh 0.40`.
- Chữ nhỏ li ti (toolbar, status bar): `--det-max-side 1920` và/hoặc cắt `--region` quanh vùng đó (detector resize vùng nhỏ ít bị thu nhỏ hơn → nét hơn).

## 4. Chi tiết Recognizer & CTC (trong `tpv_recognizer.hpp`)

- Với mỗi box: crop ảnh RGB (nới thêm 1px mỗi phía, clamp biên).
- Resize về cao `h = 48` giữ tỉ lệ; `w = ceil(crop_w * 48 / crop_h)`, clamp [1, 1536]; pad phải lên bội số `160` (để `W/8` chia hết cho bước CTC, và để mọi crop cùng batch có cùng W).
- Chuẩn hoá: `px / 127.5 - 1.0` (khoảng [-1, 1]), xếp kênh theo BGR planar (channel 0 = B) đúng theo model `vi_en_rec`/PP-OCRv6.
- **Batching theo băng width**: các crop được sort theo padded width, gom các crop cùng padded width thành batch ≤16; fill phần pad bằng 0. Nhờ vậy một box dài không kéo cả batch phải pad theo (đây là lý do rec full-screen giảm từ ~9.8s xuống ~1.5s).
- `vi_en_rec` cần input thứ hai `seg` int32 `[B, W/8]` toàn 0 (zero-init).
- Output `[B, T, C]` (softmax). Giải mã CTC greedy:
  - `argmax` mỗi bước T (hàm `fast_argmax_avx2`: xử lý 8 lớp/lần bằng AVX2 + phần dư scalar),
  - bỏ qua `id == 0` (blank), bỏ lặp liên tiếp cùng id,
  - `id` ánh xạ sang `keys[id]` (keys[0] = blank, các ký tự UTF-8 còn lại),
  - `confidence` = trung bình xác suất tại các vị trí được phát (không tính blank).
- Giới hạn `W ≤ 1536` ⇒ box rất dài (dòng chữ > ~32:1) bị thu nhỏ chữ theo chiều rộng; nếu gặp text dài một dòng, cắt `--region` hoặc chunk ảnh.

## 5. Hệ tọa độ & DPI

- Process bật `PerMonitorV2` bằng cả manifest lẫn `SetProcessDpiAwarenessContext(-4)` lúc đầu `main`.
- `GetSystemMetrics(SM_CXSCREEN/CYSCREEN)`, `DwmGetWindowAttribute(DWMWA_EXTENDED_FRAME_BOUNDS)` (fallback `GetWindowRect`), `PrintWindow`, `BitBlt` đều trả/ nhận **pixel vật lý**.
- Khi chuột/`gui_action` của bạn cũng bật DPI-aware (như bản Reef hiện tại dùng `SetProcessDPIAware`), tọa độ `click` dùng trực tiếp không cần quy đổi. Nếu app automation của bạn **không** DPI-aware, phải nhân tọa độ với DPI scale hoặc bật DPI awareness cho process đó.
- `--window` dùng `DwmGetWindowAttribute(DWMWA_EXTENDED_FRAME_BOUNDS)` để lấy rect không gồm bóng đổ; `PrintWindow(PW_RENDERFULLCONTENT)` vẽ đúng nội dung cửa sổ (kể cả bị che), fallback BitBlt nếu toàn đen.
- `region` tương đối theo rect cửa sổ; response `capture.rect` luôn là tọa độ tuyệt đối: `origin = window.rect.x/y + region.x/y`.

## 6. Thử nghiệm / tự đánh giá

- Test nhanh 1 ảnh: `ReefOCR.exe --image test.png --mode ocr --format blocks` rồi đối chiếu text với ảnh.
- Muốn đo ảnh hưởng của model/ngưỡng: chạy cùng ảnh với các tổ hợp `--det-max-side`, `--det-thresh`, `--box-thresh`, `--lang`, so sánh `count`, text và thời gian trong JSON.
- CER/WER: tự viết script so sánh `ocr.text` với ground truth (chuẩn hoá khoảng trắng); bộ dữ liệu nên gồm ảnh chụp thật ở 100%/125%/150% DPI, nền sáng/tối, tiếng Việt có dấu, tiếng Anh, số/tiền tệ.
- Nếu bạn thay model: giữ nguyên tên file/interface là chạy ngay; nếu đổi vocab phải cập nhật bảng ký tự tương ứng trong `tpv_rec_dicts_enc.hpp` (xem `kViEnDictMasked`, `kPpocrv6RecDictMasked`) hoặc viết hàm đọc dict từ file rời.
