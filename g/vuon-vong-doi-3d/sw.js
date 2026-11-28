// Service worker Vườn Vòng Đời (K7, lộ trình 0.6). Cất sẵn phần nền (trang, lib, font, mô hình, ảnh, danh sách giọng);
// giọng mp3 cất dần khi phát hoặc khi trang nhờ cất theo màn. Đổi VERSION khi đổi tệp nền để máy cũ nhận bản mới.
const VERSION = 'vvd-0.8.11';
const NEN = VERSION + '-nen', GIONG = 'vvd-giong';
const CORE = ['./', './index.html', './manifest.webmanifest', './lib/three.module.js', './lib/loaders/GLTFLoader.js', './lib/utils/BufferGeometryUtils.js',
  './nam-nho.glb', './nam-nho-3d.webp', './nam-nho-kinh.webp', './logo-vuon-game-hoc.jpg', './bieu-tuong-192.png', './bieu-tuong-512.png', './giong/danh-sach.json'];
const FONT = ['./font/Quicksand[wght].woff2', './font/Nunito[wght].woff2', './font/Quicksand[wght].ttf', './font/Nunito[wght].ttf'];
self.addEventListener('install', e => {
  e.waitUntil((async () => {
    const c = await caches.open(NEN);
    await c.addAll(CORE);
    for (const f of FONT) { try { const r = await fetch(f); if (r.ok) await c.put(f, r) } catch {} }   // font có thì cất, chưa có cũng không hỏng
    self.skipWaiting();
  })());
});
self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== NEN && k !== GIONG) await caches.delete(k);
    await self.clients.claim();
  })());
});
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  if (u.pathname.includes('/giong/') && u.pathname.endsWith('.mp3')) {
    e.respondWith((async () => {
      const c = await caches.open(GIONG); const hit = await c.match(e.request); if (hit) return hit;
      const r = await fetch(e.request); if (r.ok) c.put(e.request, r.clone()); return r;
    })());
    return;
  }
  e.respondWith((async () => {
    const hit = await caches.match(e.request, { ignoreSearch: true }); if (hit) return hit;
    try { const r = await fetch(e.request); if (r.ok && (u.pathname.includes('/font/') || u.pathname.includes('/lib/'))) (await caches.open(NEN)).put(e.request, r.clone()); return r }
    catch (err) { if (e.request.mode === 'navigate') { const p = await caches.match('./index.html'); if (p) return p } throw err }
  })());
});
// Trang nhờ cất giọng của một màn: {cat:[url,...]}
self.addEventListener('message', e => {
  const d = e.data || {}; if (!Array.isArray(d.cat)) return;
  e.waitUntil((async () => { const c = await caches.open(GIONG); for (const u of d.cat) { try { if (!(await c.match(u))) { const r = await fetch(u); if (r.ok) await c.put(u, r) } } catch {} } })());
});
