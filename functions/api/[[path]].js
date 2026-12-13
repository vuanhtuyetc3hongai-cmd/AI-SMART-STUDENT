// Máy chủ của AI SMART STUDENT (Cloudflare Pages Functions).
// Xử lý mọi đường dẫn /api/*: bài đăng, video, thích, bình luận, duyệt bài, quản trị.
// Không cần tài khoản: mỗi trình duyệt có một mã thiết bị ngẫu nhiên để nhận biết bài của mình.
//
// Cấu hình trong Cloudflare (xem README.md):
//   Liên kết D1:   DB      - cơ sở dữ liệu lưu bài đăng (bắt buộc)
//   Liên kết KV:   MEDIA_KV - kho lưu video bằng Workers KV (miễn phí, video tối đa 25 MB)
//   Liên kết R2:   MEDIA    - hoặc kho R2 (video lớn hơn, tối đa 95 MB). Không có cả hai thì chỉ đăng được link YouTube.
//   Biến bí mật:   ADMIN_KEY        - mã quản trị để duyệt và gỡ bài
//   Biến thường:   REQUIRE_APPROVAL - "1" (mặc định): bài mới chờ quản trị viên duyệt; "0": hiện ngay
//                  MAX_VIDEO_MB     - dung lượng video tối đa, mặc định 50 (R2 tối đa 95, KV tối đa 25)

const CATS = ['Sản phẩm học tập', 'Kinh nghiệm dùng AI', 'Prompt hay', 'Câu hỏi thảo luận', 'Hướng nghiệp'];
const VIDEO_TYPES = { 'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov' };

let ready = false;
async function init(db) {
  if (ready) return;
  await db.batch([
    db.prepare('CREATE TABLE IF NOT EXISTS posts(id TEXT PRIMARY KEY, device TEXT, alias TEXT, title TEXT, body TEXT, cat TEXT, link TEXT, ai TEXT, t INTEGER)'),
    db.prepare('CREATE TABLE IF NOT EXISTS likes(post_id TEXT, device TEXT, PRIMARY KEY(post_id, device))'),
    db.prepare('CREATE TABLE IF NOT EXISTS comments(id TEXT PRIMARY KEY, post_id TEXT, device TEXT, alias TEXT, text TEXT, t INTEGER)'),
    db.prepare('CREATE TABLE IF NOT EXISTS uploads(k TEXT PRIMARY KEY, device TEXT, t INTEGER)'),
    db.prepare('CREATE TABLE IF NOT EXISTS rate(k TEXT PRIMARY KEY, hour INTEGER, n INTEGER)'),
    db.prepare('CREATE INDEX IF NOT EXISTS comments_post ON comments(post_id)'),
    db.prepare('CREATE INDEX IF NOT EXISTS posts_t ON posts(t)'),
  ]);
  // Thêm cột mới cho cơ sở dữ liệu tạo từ phiên bản cũ (bỏ qua nếu đã có).
  for (const sql of ['ALTER TABLE posts ADD COLUMN video TEXT', 'ALTER TABLE posts ADD COLUMN approved INTEGER DEFAULT 1']) {
    try { await db.prepare(sql).run(); } catch { /* cột đã tồn tại */ }
  }
  ready = true;
}

const json = (d, s = 200) => new Response(JSON.stringify(d), {
  status: s,
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
});
const fail = (msg, s = 400) => json({ error: msg }, s);
const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const newId = () => Date.now().toString(36) + crypto.randomUUID().replace(/-/g, '').slice(0, 10);
const hasPhone = (t) => /(?<!\d)(\+?84|0)\d{9}(?!\d)/.test(t.replace(/[\s.\-]/g, ''));
const approvalOn = (env) => String(env.REQUIRE_APPROVAL ?? '1') !== '0';
const hasStore = (env) => !!(env.MEDIA || env.MEDIA_KV);
const maxBytes = (env) => Math.min(+env.MAX_VIDEO_MB || 50, env.MEDIA ? 95 : 25) * 1024 * 1024;

async function sha(s) {
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
}

// Đếm số lần dùng trong một khung giờ; trả về false nếu vượt giới hạn.
async function allow(db, key, bucket, max) {
  const r = await db.prepare('INSERT INTO rate(k, hour, n) VALUES(?, ?, 1) ON CONFLICT(k) DO UPDATE SET n = n + 1 RETURNING n')
    .bind(key, bucket).first();
  if (Math.random() < 0.02) await db.prepare('DELETE FROM rate WHERE hour < ?').bind(bucket - 72).run();
  return (r ? r.n : 1) <= max;
}

async function readBody(request) {
  try { return await request.json(); } catch { return {}; }
}

// Phát video từ R2, hỗ trợ tua (Range) để trình duyệt phát mượt.
async function serveMedia(env, key, request) {
  if (!env.MEDIA && env.MEDIA_KV) return serveKV(env, key, request);
  if (!env.MEDIA) return new Response('Not found', { status: 404 });
  const obj = await env.MEDIA.get(key, { range: request.headers, onlyIf: request.headers });
  if (!obj) return new Response('Not found', { status: 404 });
  const h = new Headers();
  obj.writeHttpMetadata(h);
  h.set('etag', obj.httpEtag);
  h.set('accept-ranges', 'bytes');
  h.set('cache-control', 'public, max-age=31536000, immutable');
  h.set('x-content-type-options', 'nosniff');
  if (!('body' in obj) || !obj.body) return new Response(null, { status: 304, headers: h });
  let status = 200;
  if (obj.range && request.headers.has('range')) {
    let offset = obj.range.offset ?? 0;
    let length = obj.range.length ?? obj.size - offset;
    if (obj.range.suffix != null) { length = Math.min(obj.range.suffix, obj.size); offset = obj.size - length; }
    h.set('content-range', `bytes ${offset}-${offset + length - 1}/${obj.size}`);
    h.set('content-length', String(length));
    status = 206;
  } else {
    h.set('content-length', String(obj.size));
  }
  return new Response(obj.body, { status, headers: h });
}

// Phát video từ Workers KV (cắt theo Range ngay trên máy chủ).
async function serveKV(env, key, request) {
  const { value, metadata } = await env.MEDIA_KV.getWithMetadata(key, { type: 'arrayBuffer', cacheTtl: 3600 });
  if (!value) return new Response('Not found', { status: 404 });
  const size = value.byteLength;
  const h = new Headers({
    'content-type': (metadata && metadata.type) || 'video/mp4',
    'accept-ranges': 'bytes',
    'cache-control': 'public, max-age=31536000, immutable',
    'x-content-type-options': 'nosniff',
  });
  const m = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get('range') || '');
  if (m && (m[1] || m[2])) {
    let start, end;
    if (m[1]) { start = +m[1]; end = m[2] ? Math.min(+m[2], size - 1) : size - 1; }
    else { start = Math.max(size - +m[2], 0); end = size - 1; }
    if (start >= size || start > end) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${size}` } });
    h.set('content-range', `bytes ${start}-${end}/${size}`);
    h.set('content-length', String(end - start + 1));
    return new Response(request.method === 'HEAD' ? null : value.slice(start, end + 1), { status: 206, headers: h });
  }
  h.set('content-length', String(size));
  return new Response(request.method === 'HEAD' ? null : value, { status: 200, headers: h });
}

export async function onRequest({ request, env, params }) {
  const parts = Array.isArray(params.path) ? params.path : [params.path].filter(Boolean);
  const method = request.method;
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  const db = env.DB;
  const hour = Math.floor(Date.now() / 3600000);

  // Phát video không cần cơ sở dữ liệu.
  if (parts[0] === 'media' && parts.length === 3 && parts[1] === 'v' && /^[a-z0-9]+\.(mp4|webm|mov)$/.test(parts[2]) && (method === 'GET' || method === 'HEAD')) {
    return serveMedia(env, 'v/' + parts[2], request);
  }

  if (!db) return fail('Máy chủ chưa được kết nối cơ sở dữ liệu (DB).', 500);
  await init(db);

  const dev = request.headers.get('x-device') || '';
  const devOk = /^[a-f0-9]{32}$/.test(dev);
  const me = devOk ? await sha('device:' + dev) : '';
  const isAdmin = !!env.ADMIN_KEY && request.headers.get('x-admin-key') === env.ADMIN_KEY;

  try {
    // ---- Cấu hình cho giao diện ----
    if (parts[0] === 'config' && method === 'GET') {
      return json({ upload: hasStore(env), maxMB: Math.round(maxBytes(env) / 1048576), approval: approvalOn(env) });
    }
    if (parts[0] === 'admin' && method === 'GET') return json({ admin: isAdmin });

    // ---- Danh sách bài ----
    if (parts[0] === 'posts' && parts.length === 1 && method === 'GET') {
      const { results: posts } = await db.prepare(
        isAdmin ? 'SELECT * FROM posts ORDER BY t DESC LIMIT 300'
          : 'SELECT * FROM posts WHERE approved IS NOT 0 OR device = ? ORDER BY t DESC LIMIT 300',
      ).bind(...(isAdmin ? [] : [me])).all();
      if (!posts.length) return json({ posts: [] });
      const ids = posts.map((p) => p.id);
      const q = ids.map(() => '?').join(',');
      const [lc, ml, cm] = await db.batch([
        db.prepare(`SELECT post_id, COUNT(*) n FROM likes WHERE post_id IN (${q}) GROUP BY post_id`).bind(...ids),
        db.prepare(`SELECT post_id FROM likes WHERE device = ? AND post_id IN (${q})`).bind(me, ...ids),
        db.prepare(`SELECT * FROM comments WHERE post_id IN (${q}) ORDER BY t ASC`).bind(...ids),
      ]);
      const likes = new Map(lc.results.map((r) => [r.post_id, r.n]));
      const mine = new Set(ml.results.map((r) => r.post_id));
      const cmts = new Map();
      for (const c of cm.results) {
        const a = cmts.get(c.post_id) || [];
        a.push({ id: c.id, alias: c.alias, text: c.text, t: c.t, mine: !!me && c.device === me });
        cmts.set(c.post_id, a);
      }
      return json({
        posts: posts.map((p) => ({
          id: p.id, alias: p.alias, title: p.title, body: p.body, cat: p.cat, link: p.link, ai: p.ai, t: p.t,
          video: p.video || '', pending: p.approved === 0,
          likes: likes.get(p.id) || 0, liked: mine.has(p.id), mine: !!me && p.device === me, comments: cmts.get(p.id) || [],
        })),
      });
    }

    // Mọi thao tác ghi bên dưới cần mã thiết bị.
    if (!devOk) return fail('Thiếu mã thiết bị, hãy tải lại trang.');

    // ---- Tải video lên ----
    if (parts[0] === 'upload' && method === 'POST') {
      if (!hasStore(env)) return fail('Trang này chưa bật tính năng tải video. Bạn có thể dán link YouTube thay thế.', 400);
      const type = (request.headers.get('content-type') || '').split(';')[0].trim();
      const ext = VIDEO_TYPES[type];
      if (!ext) return fail('Chỉ nhận video MP4, WebM hoặc MOV.');
      const size = +request.headers.get('content-length') || 0;
      if (!size) return fail('Không đọc được dung lượng video, hãy thử lại.');
      if (size > maxBytes(env)) return fail(`Video quá lớn. Dung lượng tối đa là ${Math.round(maxBytes(env) / 1048576)} MB.`, 413);
      if (!(await allow(db, 'up:' + hour + ':' + ip, hour, 6))) return fail('Bạn tải video hơi nhiều trong giờ này, hãy thử lại sau.', 429);
      const key = `v/${newId()}.${ext}`;
      if (env.MEDIA) {
        await env.MEDIA.put(key, request.body, { httpMetadata: { contentType: type } });
      } else {
        const buf = await request.arrayBuffer();
        if (buf.byteLength > maxBytes(env)) return fail('Video quá lớn.', 413);
        await env.MEDIA_KV.put(key, buf, { metadata: { type } });
      }
      await db.prepare('INSERT INTO uploads(k, device, t) VALUES(?, ?, ?)').bind(key, me, Date.now()).run();
      return json({ key });
    }

    // ---- Đăng bài ----
    if (parts[0] === 'posts' && parts.length === 1 && method === 'POST') {
      const b = await readBody(request);
      const alias = str(b.alias, 40), title = str(b.title, 120), body = str(b.body, 3000), link = str(b.link, 500), ai = str(b.ai, 150);
      const video = str(b.video, 80);
      const cat = CATS.includes(b.cat) ? b.cat : CATS[0];
      if (!alias) return fail('Hãy nhập tên hiển thị.');
      if (title.length < 3) return fail('Tiêu đề cần ít nhất 3 ký tự.');
      if (body.length < 10) return fail('Nội dung cần ít nhất 10 ký tự.');
      if (link && !/^https:\/\/\S+$/.test(link)) return fail('Liên kết cần bắt đầu bằng https://');
      if (hasPhone(title + ' ' + body)) return fail('Bài viết có vẻ chứa số điện thoại. Hãy xóa thông tin cá nhân trước khi đăng.');
      if (video) {
        const up = await db.prepare('SELECT device FROM uploads WHERE k = ?').bind(video).first();
        if (!up || up.device !== me) return fail('Không tìm thấy video đã tải lên, hãy chọn lại video.');
      }
      if (!(await allow(db, 'post:' + hour + ':' + ip, hour, 10))) return fail('Bạn đăng hơi nhiều trong giờ này, hãy thử lại sau.', 429);
      const approved = approvalOn(env) && !isAdmin ? 0 : 1;
      await db.prepare('INSERT INTO posts(id, device, alias, title, body, cat, link, ai, t, video, approved) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
        .bind(newId(), me, alias, title, body, cat, link, ai, Date.now(), video || null, approved).run();
      return json({ ok: true, pending: approved === 0 });
    }

    // ---- Duyệt bài (quản trị) ----
    if (parts[0] === 'posts' && parts[2] === 'approve' && method === 'POST') {
      if (!isAdmin) return fail('Chỉ quản trị viên mới duyệt được bài.', 403);
      await db.prepare('UPDATE posts SET approved = 1 WHERE id = ?').bind(parts[1]).run();
      return json({ ok: true });
    }

    // ---- Xóa bài ----
    if (parts[0] === 'posts' && parts.length === 2 && method === 'DELETE') {
      const p = await db.prepare('SELECT device, video FROM posts WHERE id = ?').bind(parts[1]).first();
      if (!p) return json({ ok: true });
      if (p.device !== me && !isAdmin) return fail('Bạn chỉ có thể xóa bài của mình.', 403);
      await db.batch([
        db.prepare('DELETE FROM posts WHERE id = ?').bind(parts[1]),
        db.prepare('DELETE FROM likes WHERE post_id = ?').bind(parts[1]),
        db.prepare('DELETE FROM comments WHERE post_id = ?').bind(parts[1]),
      ]);
      if (p.video && hasStore(env)) {
        await (env.MEDIA || env.MEDIA_KV).delete(p.video);
        await db.prepare('DELETE FROM uploads WHERE k = ?').bind(p.video).run();
      }
      return json({ ok: true });
    }

    // ---- Thích / bỏ thích ----
    if (parts[0] === 'posts' && parts[2] === 'like' && method === 'POST') {
      const exists = await db.prepare('SELECT approved FROM posts WHERE id = ?').bind(parts[1]).first();
      if (!exists) return fail('Bài viết không còn tồn tại.', 404);
      if (exists.approved === 0) return fail('Bài viết đang chờ duyệt.');
      const had = await db.prepare('SELECT 1 FROM likes WHERE post_id = ? AND device = ?').bind(parts[1], me).first();
      if (had) await db.prepare('DELETE FROM likes WHERE post_id = ? AND device = ?').bind(parts[1], me).run();
      else await db.prepare('INSERT OR IGNORE INTO likes(post_id, device) VALUES(?, ?)').bind(parts[1], me).run();
      return json({ ok: true, liked: !had });
    }

    // ---- Bình luận ----
    if (parts[0] === 'posts' && parts[2] === 'comments' && method === 'POST') {
      const b = await readBody(request);
      const alias = str(b.alias, 40), text = str(b.text, 500);
      if (!alias) return fail('Hãy nhập tên hiển thị.');
      if (!text) return fail('Bình luận đang trống.');
      if (hasPhone(text)) return fail('Bình luận có vẻ chứa số điện thoại. Hãy xóa thông tin cá nhân.');
      const exists = await db.prepare('SELECT approved FROM posts WHERE id = ?').bind(parts[1]).first();
      if (!exists) return fail('Bài viết không còn tồn tại.', 404);
      if (exists.approved === 0) return fail('Bài viết đang chờ duyệt.');
      if (!(await allow(db, 'cmt:' + hour + ':' + ip, hour, 40))) return fail('Bạn bình luận hơi nhiều trong giờ này, hãy thử lại sau.', 429);
      await db.prepare('INSERT INTO comments(id, post_id, device, alias, text, t) VALUES(?,?,?,?,?,?)')
        .bind(newId(), parts[1], me, alias, text, Date.now()).run();
      return json({ ok: true });
    }

    // ---- Xóa bình luận ----
    if (parts[0] === 'comments' && parts.length === 2 && method === 'DELETE') {
      const c = await db.prepare('SELECT device FROM comments WHERE id = ?').bind(parts[1]).first();
      if (!c) return json({ ok: true });
      if (c.device !== me && !isAdmin) return fail('Bạn chỉ có thể xóa bình luận của mình.', 403);
      await db.prepare('DELETE FROM comments WHERE id = ?').bind(parts[1]).run();
      return json({ ok: true });
    }

    return fail('Không tìm thấy.', 404);
  } catch (e) {
    console.log('Server error', String(e && e.stack || e));
    return fail('Máy chủ đang gặp sự cố, bạn thử lại sau nhé.', 500);
  }
}
