// GACN - Giáo án cá nhân: chạy offline. Mỗi lần sửa app, tăng số phiên bản cache.
var CACHE = 'gacn-v21';
var FILES = ['./', './index.html', './manifest.webmanifest', './icon-192.png', './icon-512.png', './icon-maskable-512.png', './apple-touch-icon.png', './favicon-64.png', './logo-vuon-game-hoc.jpg', './be-nam-guong.webp', './guong-than.webp'];
self.addEventListener('install', function (e) { e.waitUntil(caches.open(CACHE).then(function (c) { return c.addAll(FILES); }).then(function () { return self.skipWaiting(); })); });
self.addEventListener('activate', function (e) { e.waitUntil(caches.keys().then(function (ks) { return Promise.all(ks.filter(function (k) { return k !== CACHE; }).map(function (k) { return caches.delete(k); })); }).then(function () { return self.clients.claim(); })); });
self.addEventListener('fetch', function (e) {
  if (e.request.method !== 'GET') return;
  var u = new URL(e.request.url);
  // phông chữ Google: lấy bản đã lưu trước, chưa có thì tải rồi lưu
  if (u.hostname === 'fonts.googleapis.com' || u.hostname === 'fonts.gstatic.com') { e.respondWith(caches.match(e.request).then(function (m) { return m || fetch(e.request).then(function (r) { var c = r.clone(); caches.open(CACHE).then(function (ca) { ca.put(e.request, c); }); return r; }); })); return; }
  if (u.origin !== location.origin) return;
  // hỏi máy chủ trước (bỏ qua HTTP cache của điện thoại), mất mạng thì lấy bản đã lưu
  e.respondWith(fetch(new Request(e.request.url, { cache: 'no-cache' })).then(function (r) { var c = r.clone(); caches.open(CACHE).then(function (ca) { ca.put(e.request, c); }); return r; }).catch(function () { return caches.match(e.request, { ignoreSearch: true }).then(function (m) { return m || caches.match('./index.html'); }); }));
});
