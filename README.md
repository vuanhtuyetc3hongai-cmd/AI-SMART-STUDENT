> Góc chia sẻ: bài đăng hiện ngay, không cần duyệt (REQUIRE_APPROVAL = 0).
> 🌐 Website: https://ai-smart-student.pages.dev

# AI SMART STUDENT: hướng dẫn đưa web lên mạng

Website chạy trên **Cloudflare Pages** (miễn phí). Học sinh vào bằng một đường link thường và **không cần tài khoản** để học, chơi thử thách hay đăng bài (kèm video) trong Góc chia sẻ.

```
ai-smart-student-web/
├── public/index.html          ← giao diện website
└── functions/api/[[path]].js  ← máy chủ: bài đăng, video, bình luận, duyệt bài
```

Bạn cần:
1. Một tài khoản **GitHub** (miễn phí): github.com
2. Một tài khoản **Cloudflare** (miễn phí): dash.cloudflare.com

Phiên bản này không còn khung chat AI, nên **không cần khóa API AI** và không tốn phí AI.

---

## Bước 1: Đưa mã nguồn lên GitHub

1. Đăng nhập GitHub, bấm **New repository**, đặt tên ví dụ `ai-smart-student`, chọn **Private**, rồi bấm **Create repository**.
2. Bấm **uploading an existing file**.
3. Giải nén file zip, **kéo cả thư mục `public`, thư mục `functions` và file README.md** vào trang, rồi bấm **Commit changes**.
   Kiểm tra lại: trong repository phải thấy `functions/api/[[path]].js` đúng vị trí đó.

## Bước 2: Tạo cơ sở dữ liệu (lưu bài đăng)

1. Vào dash.cloudflare.com, chọn **Storage & Databases → D1 SQL Database → Create**.
2. Đặt tên `ai-smart-student-db` rồi bấm **Create**. Các bảng sẽ được tự tạo trong lần chạy đầu.

## Bước 3: Tạo kho lưu video (để học sinh tải video lên)

Bỏ qua bước này nếu chỉ cần đăng link YouTube. Khi đó nút tải video sẽ tự ẩn đi.

1. Chọn **Storage & Databases → R2 Object Storage**. Lần đầu dùng, Cloudflare có thể yêu cầu bạn thêm phương thức thanh toán. R2 có hạn mức miễn phí (khoảng 10 GB lưu trữ mỗi tháng); bạn chỉ bị tính tiền nếu vượt hạn mức.
2. Bấm **Create bucket**, đặt tên `ai-smart-student-media`, rồi bấm **Create**.
   Không cần bật chế độ công khai cho bucket: video được phát qua máy chủ của web.

## Bước 4: Tạo website trên Cloudflare Pages

1. Vào **Workers & Pages → Create → Pages → Connect to Git**.
2. Kết nối GitHub và chọn repository `ai-smart-student`.
3. Ở phần cài đặt build, điền:
   - **Framework preset:** None
   - **Build command:** để trống
   - **Build output directory:** `public`
4. Bấm **Save and Deploy**. Bạn sẽ nhận được đường link dạng `ai-smart-student.pages.dev`.

## Bước 5: Gắn cơ sở dữ liệu, kho video và mã quản trị

Vào project vừa tạo, chọn **Settings**:

**a) Bindings:** bấm **Add**.
- **D1 database:** Variable name `DB`, chọn `ai-smart-student-db`.
- **R2 bucket** (nếu đã làm Bước 3): Variable name `MEDIA`, chọn `ai-smart-student-media`.

**b) Variables and Secrets:** bấm **Add** cho từng dòng.

| Tên | Loại | Giá trị |
|---|---|---|
| `ADMIN_KEY` | **Secret** | mã quản trị do bạn tự đặt, dài và khó đoán (ví dụ `QuanTri-2026-xY7#kP`) |
| `REQUIRE_APPROVAL` | Text | *(không bắt buộc)* `1` = bài mới chờ duyệt (mặc định), `0` = bài hiện ngay |
| `MAX_VIDEO_MB` | Text | *(không bắt buộc)* dung lượng video tối đa, mặc định `50` (tối đa `95`) |

**c) Áp dụng thay đổi:** vào tab **Deployments**, ở lần triển khai mới nhất bấm **⋯ → Retry deployment**.

Xong! Mở đường link `.pages.dev` và thử đăng một bài.

---

## Quản trị và duyệt bài

- Vì ai cũng đăng được mà không cần tài khoản, **chế độ duyệt bài được bật sẵn**. Bài mới (kể cả video) chỉ hiện với mọi người sau khi quản trị viên duyệt. Người đăng vẫn thấy bài của mình kèm nhãn "đang chờ duyệt".
- Để duyệt bài: bấm nút **Quản trị** ở cuối trang và nhập `ADMIN_KEY`. Bài chờ duyệt có viền vàng, kèm nút **Duyệt bài** và **Xóa bài**. Quản trị viên cũng xóa được mọi bình luận.
- Muốn bài hiện ngay không cần duyệt thì đặt `REQUIRE_APPROVAL` = `0`. Cách này không được khuyến khích cho trang của học sinh.
- Mỗi học sinh xóa được bài và bình luận của mình, trên đúng trình duyệt đã dùng để đăng.

## Giới hạn chống spam

Mỗi địa chỉ mạng được đăng tối đa 10 bài, 40 bình luận và tải lên 6 video mỗi giờ. Cả lớp dùng chung wifi trường có thể bị tính là một địa chỉ mạng.

## Về video

- Định dạng nhận: MP4 (khuyến nghị), WebM, MOV. Video quay trên iPhone (MOV) có thể không phát được trên một số máy Windows hoặc Android. Nếu gặp lỗi đó, nên xuất video ra MP4.
- Học sinh cũng có thể dán link YouTube vào ô Liên kết, video sẽ hiện ngay trong bài.
- Xóa bài thì video đi kèm cũng bị xóa khỏi kho lưu trữ.

## Cập nhật nội dung sau này

Sửa file trên GitHub (bấm vào file, chọn biểu tượng bút chì, sửa xong bấm **Commit**). Cloudflare sẽ tự cập nhật web sau khoảng 1 phút.

## Tên miền riêng (không bắt buộc)

Trong project Pages, chọn **Custom domains → Set up a domain**.

---

### Dành cho người quen dùng dòng lệnh

```bash
npm i -g wrangler
wrangler login
wrangler d1 create ai-smart-student-db
wrangler r2 bucket create ai-smart-student-media
wrangler pages project create ai-smart-student
wrangler pages deploy public --project-name ai-smart-student   # chạy tại thư mục gốc, có thư mục functions
```

Sau đó gắn binding `DB`, `MEDIA` và biến `ADMIN_KEY` như ở Bước 5.

### Lưu ý về dữ liệu

- Tiến độ học (XP, huy hiệu, Ikigai, kế hoạch 7 ngày) lưu trên trình duyệt của từng học sinh.
- Bài đăng, bình luận và video lưu trên tài khoản Cloudflare của bạn.
- Nên nhắc học sinh không đăng thông tin cá nhân và không đăng video có người khác khi chưa được đồng ý.
