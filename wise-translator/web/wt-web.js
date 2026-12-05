/* Wise-Translator bản web: thay phần "Claude" của artifact bằng máy chủ riêng của chủ app.
   Người dùng không cần tài khoản Claude. window.claude.use(name) trả về các phần giống artifact:
   db (kho dữ liệu nhóm qua WebSocket + dữ liệu riêng qua HTTP), user, sample (dịch bằng Claude của chủ app),
   downloads, dictation (giọng nói của trình duyệt). tts và mcp trả null (app tự dùng giọng của máy). */
(function () {
  "use strict";
  var API = (function () {
    var q = new URLSearchParams(location.search).get("api");
    try { if (q) localStorage.setItem("wt-api", q); } catch (e) {}
    var s = null; try { s = localStorage.getItem("wt-api"); } catch (e) {}
    return String(q || s || window.WT_API_DEFAULT || "").replace(/\/+$/, "");
  })();
  function ls(k, v) { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch (e) { return null; } }
  function rid(n) { var a = new Uint8Array(n), s = "", A = "abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789"; crypto.getRandomValues(a); for (var i = 0; i < n; i++) s += A[a[i] % A.length]; return s; }
  var TOKEN = ls("wt-token"); if (!TOKEN || TOKEN.length < 20) { TOKEN = "t" + rid(40); ls("wt-token", TOKEN); }
  var params = new URLSearchParams(location.search);
  var WS = params.get("w");
  if (!WS || !/^[A-Za-z0-9_-]{8,40}$/.test(WS)) WS = ls("wt-ws");
  if (!WS || !/^[A-Za-z0-9_-]{8,40}$/.test(WS)) WS = rid(14);
  ls("wt-ws", WS);
  if (params.get("w") !== WS) { params.set("w", WS); try { history.replaceState(null, "", location.pathname + "?" + params.toString() + location.hash); } catch (e) {} }
  window.WT_WEB = { ws: WS, api: API };
  window.WT_LINK = location.origin + location.pathname + "?w=" + WS;

  function clone(o) { return o == null ? o : JSON.parse(JSON.stringify(o)); }
  function post(route, body) {
    body = body || {}; body.t = TOKEN;
    return fetch(API + "/v1/" + route, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
      .then(function (r) { return r.json().catch(function () { return { error: { code: "upstream_error" } }; }); }, function () { return { error: { code: "unavailable", message: "network" } }; })
      .then(function (j) { if (j && j.error) throw j.error; return j; });
  }
  function notice(t) {
    var x = document.createElement("div"); x.className = "toast"; x.textContent = t; document.body.appendChild(x);
    setTimeout(function () { x.remove(); }, 4200);
  }

  /* ---------- Kho dữ liệu nhóm: WebSocket tới máy chủ ---------- */
  var WS_COLLS = { members: 1, messages: 1, threads: 1, groups: 1, meta: 1 };
  var cache = new Map(), maxTs = 0, sock = null, ready = false, everReady = false, queue = [], acks = {}, seq = 0, listeners = [], backoff = 1000;
  function isWs(path) { return !!WS_COLLS[String(path).split("/")[0]]; }
  function emit(changed) {
    listeners.slice().forEach(function (l) { if (l.match(changed)) { try { l.fire(); } catch (e) { console.error(e); } } });
  }
  var pendingChanged = null;
  function changedSoon(paths) {
    if (!pendingChanged) { pendingChanged = new Set(); setTimeout(function () { var c = pendingChanged; pendingChanged = null; emit(c); }, 0); }
    paths.forEach(function (p) { pendingChanged.add(p); });
  }
  function connect() {
    if (!API) return;
    var u = API.replace(/^http/, "ws") + "/v1/ws?w=" + encodeURIComponent(WS) + "&t=" + encodeURIComponent(TOKEN);
    try { sock = new WebSocket(u); } catch (e) { setTimeout(connect, backoff); return; }
    sock.onopen = function () { backoff = 1000; sock.send(JSON.stringify({ op: "hello", since: maxTs })); };
    sock.onmessage = function (ev) {
      var m; try { m = JSON.parse(ev.data); } catch (e) { return; }
      if (m.t === "chg") {
        var ps = [];
        m.docs.forEach(function (d) { if (d.d == null) cache.delete(d.p); else cache.set(d.p, d.d); if (d.ts > maxTs) maxTs = d.ts; ps.push(d.p); });
        changedSoon(ps);
      } else if (m.t === "ready") {
        ready = true; everReady = true; changedSoon(["*"]);
        var q = queue; queue = []; q.forEach(function (x) { sock.send(x); });
      } else if (m.t === "ack") {
        var a = acks[m.id]; delete acks[m.id];
        if (a) { if (m.ok) a.res(); else a.rej({ code: m.code || "upstream_error", message: m.message }); }
      }
    };
    sock.onclose = function () { ready = false; sock = null; setTimeout(connect, backoff); backoff = Math.min(backoff * 2, 15000); };
    sock.onerror = function () { try { sock.close(); } catch (e) {} };
  }
  setInterval(function () { if (sock && ready) try { sock.send('{"op":"ping"}'); } catch (e) {} }, 45000);
  document.addEventListener("visibilitychange", function () { if (!document.hidden && !sock) connect(); });
  function wsWrite(op, path, data) {
    return new Promise(function (res, rej) {
      var id = ++seq; acks[id] = { res: res, rej: rej };
      var msg = JSON.stringify({ id: id, op: op, path: path, data: data });
      if (sock && ready) sock.send(msg); else queue.push(msg);
      setTimeout(function () { if (acks[id]) { delete acks[id]; rej({ code: "unavailable", message: "timeout" }); } }, 20000);
    });
  }

  /* ---------- Ảnh chụp dữ liệu giống db của artifact ---------- */
  function docSnap(path, d) {
    var id = path.split("/").pop();
    return { id: id, ref: docRef(path), exists: d != null, data: function () { return d == null ? undefined : clone(d); }, get: function (k) { return d ? clone(d[k]) : undefined; } };
  }
  function querySnap(arr) {
    return { docs: arr, size: arr.length, empty: !arr.length, forEach: function (f) { arr.forEach(f); }, docChanges: function () { return []; } };
  }
  function wsQuery(coll, q) {
    var out = [];
    cache.forEach(function (d, p) { var i = p.lastIndexOf("/"); if (p.slice(0, i) === coll) out.push([p, d]); });
    (q.where || []).forEach(function (w) {
      out = out.filter(function (x) { var v = x[1][w[0]]; switch (w[1]) { case "==": return v === w[2]; case "!=": return v !== w[2]; case "<": return v < w[2]; case "<=": return v <= w[2]; case ">": return v > w[2]; case ">=": return v >= w[2]; case "in": return (w[2] || []).indexOf(v) >= 0; case "array-contains": return Array.isArray(v) && v.indexOf(w[2]) >= 0; default: return true; } });
    });
    if (q.order) { var f = q.order[0], dir = q.order[1] === "desc" ? -1 : 1; out.sort(function (a, b) { var x = a[1][f], y = b[1][f]; return x === y ? (a[0] < b[0] ? -1 : 1) : (x == null ? -1 : y == null ? 1 : x < y ? -dir : dir); }); }
    else out.sort(function (a, b) { return a[0] < b[0] ? -1 : 1; });
    // Giới hạn lấy các bản mới nhất khi xếp tăng dần (hội thoại dài vẫn thấy tin mới).
    if (q.limit && out.length > q.limit) out = q.order && q.order[1] !== "desc" ? out.slice(out.length - q.limit) : out.slice(0, q.limit);
    return querySnap(out.map(function (x) { return docSnap(x[0], x[1]); }));
  }

  /* dữ liệu dùng chung toàn app (mã, dữ liệu riêng từng người, bản dịch giao diện): HTTP */
  var gSubs = [];
  function gRefresh(prefix) { gSubs.forEach(function (s) { if (!prefix || s.path.indexOf(prefix) === 0 || prefix.indexOf(s.path) === 0) s.run(); }); }
  setInterval(function () { if (!document.hidden) gRefresh(); }, 60000);

  function docRef(path) {
    var r = {
      id: path.split("/").pop(), path: path,
      get: function () {
        if (isWs(path)) return Promise.resolve(docSnap(path, cache.has(path) ? cache.get(path) : null));
        return post("g", { op: "get", path: path }).then(function (j) { return docSnap(path, j.d); });
      },
      set: function (data) {
        data = clone(data);
        if (isWs(path)) { cache.set(path, data); changedSoon([path]); return wsWrite("set", path, data); }
        return post("g", { op: "set", path: path, data: data }).then(function () { gRefresh(path); });
      },
      update: function (data) {
        data = clone(data);
        if (isWs(path)) {
          if (!cache.has(path)) return Promise.reject({ code: "not_found" });
          cache.set(path, Object.assign(clone(cache.get(path)), data)); changedSoon([path]);
          return wsWrite("update", path, data);
        }
        return post("g", { op: "update", path: path, data: data }).then(function () { gRefresh(path); });
      },
      delete: function () {
        if (isWs(path)) { cache.delete(path); changedSoon([path]); return wsWrite("delete", path); }
        return post("g", { op: "delete", path: path }).then(function () { gRefresh(path); });
      },
      onSnapshot: function (cb, err) {
        if (isWs(path)) {
          var l = { match: function (c) { return everReady && (c.has("*") || c.has(path)); }, fire: function () { cb(docSnap(path, cache.has(path) ? cache.get(path) : null)); } };
          listeners.push(l); if (everReady) setTimeout(l.fire, 0);
          return function () { listeners = listeners.filter(function (x) { return x !== l; }); };
        }
        var s = { path: path, run: function () { r.get().then(cb, function (e) { if (err) err(e); }); } };
        gSubs.push(s); s.run();
        return function () { gSubs = gSubs.filter(function (x) { return x !== s; }); };
      },
    };
    return r;
  }
  function collRef(path, q) {
    q = q || {};
    var c = {
      id: path.split("/").pop(), path: path,
      doc: function (id) { return docRef(path + "/" + (id || rid(20))); },
      add: function (data) { var d = c.doc(); return d.set(data).then(function () { return d; }); },
      where: function (f, op, v) { return collRef(path, Object.assign({}, q, { where: (q.where || []).concat([[f, op, v]]) })); },
      orderBy: function (f, dir) { return collRef(path, Object.assign({}, q, { order: [f, dir || "asc"] })); },
      limit: function (n) { return collRef(path, Object.assign({}, q, { limit: n })); },
      get: function () {
        if (isWs(path)) return Promise.resolve(wsQuery(path, q));
        return post("g", { op: "list", path: path }).then(function (j) { return querySnap((j.docs || []).map(function (x) { return docSnap(path + "/" + x.id, x.d); })); });
      },
      onSnapshot: function (cb, err) {
        if (isWs(path)) {
          var l = { match: function (ch) { if (!everReady) return false; if (ch.has("*")) return true; var hit = false; ch.forEach(function (p) { if (p.slice(0, p.lastIndexOf("/")) === path) hit = true; }); return hit; }, fire: function () { cb(wsQuery(path, q)); } };
          listeners.push(l); if (everReady) setTimeout(l.fire, 0);
          return function () { listeners = listeners.filter(function (x) { return x !== l; }); };
        }
        var s = { path: path, run: function () { c.get().then(cb, function (e) { if (err) err(e); }); } };
        gSubs.push(s); s.run();
        return function () { gSubs = gSubs.filter(function (x) { return x !== s; }); };
      },
    };
    return c;
  }
  var db = {
    collection: function (p) { return collRef(String(p).replace(/^\/|\/$/g, "")); },
    doc: function (p) { return docRef(String(p).replace(/^\/|\/$/g, "")); },
  };

  /* ---------- Dịch bằng Claude của chủ app ---------- */
  function blobB64(b) {
    return new Promise(function (res, rej) { var fr = new FileReader(); fr.onload = function () { res(String(fr.result).split(",")[1] || ""); }; fr.onerror = rej; fr.readAsDataURL(b); });
  }
  var warned = {};
  function aiErr(e) {
    var c = e && e.code, t = null;
    if (c === "not_licensed") t = "Hết thời gian dùng thử. Kích hoạt để tiếp tục dịch. / Your free trial has ended. Activate to keep translating.";
    else if (c === "seats_full") t = "Gói của nhóm đã đủ người. / Your group plan has no seats left.";
    else if (c === "quota") t = "Bạn đã dùng hết hạn mức tháng này. Liên hệ vietwise.vn@gmail.com. / Monthly limit reached.";
    else if (c === "rate_limited") t = "Máy dịch đang bận, thử lại sau ít phút. / Translator is busy, try again shortly.";
    else if (c === "unavailable") t = "Chưa nối được máy dịch. Kiểm tra mạng rồi thử lại. / Cannot reach the translator.";
    if (t && !warned[c]) { warned[c] = 1; setTimeout(function () { warned[c] = 0; }, 60000); notice(t); }
    throw e;
  }
  function sampleJson(prompt, opts) {
    opts = opts || {};
    var input = typeof prompt === "string" ? prompt : (Array.isArray(prompt) ? prompt.filter(function (m) { return m.role === "user"; }).map(function (m) { return m.content; }).join("\n\n") : String(prompt));
    var img = opts.images && opts.images[0];
    var p = img ? blobB64(img).then(function (d) { return { type: img.type || "image/jpeg", data: d }; }) : Promise.resolve(null);
    return p.then(function (image) { return post("ai", { prompt: input, tier: opts.modelTier === "default" || opts.modelTier === "complex" ? "default" : "quick", image: image, w: WS }); })
      .then(function (j) { return j.value; }, aiErr);
  }
  var sample = function (input, opts) { return sampleJson(input, opts).then(function (v) { var t = typeof v === "string" ? v : JSON.stringify(v); return { text: t, truncated: false }; }); };
  sample.json = sampleJson;
  sample.limits = function () { return Promise.resolve({ images: true }); };

  /* ---------- Tải file ---------- */
  var downloads = {
    save: function (o) {
      var b = o.data instanceof Blob ? o.data : new Blob([o.data], { type: "text/plain;charset=utf-8" });
      var a = document.createElement("a"); a.href = URL.createObjectURL(b); a.download = o.filename || "wise-translator.txt";
      document.body.appendChild(a); a.click(); setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
      return Promise.resolve({ ok: true });
    },
  };

  /* ---------- Nói để nhập: nhận dạng giọng nói của trình duyệt ---------- */
  function makeDictation() {
    var R = window.SpeechRecognition || window.webkitSpeechRecognition; if (!R) return null;
    var fp = [], ff = [], fs = [], rec = null, stopRes = null;
    function st(s, why) { fs.forEach(function (f) { f({ state: s, reason: why }); }); }
    return {
      onPartial: function (f) { fp.push(f); return function () {}; },
      onFinal: function (f) { ff.push(f); return function () {}; },
      onState: function (f) { fs.push(f); return function () {}; },
      start: function (o) {
        return new Promise(function (res, rej) {
          try { rec = new R(); } catch (e) { rej({ code: "unavailable" }); return; }
          rec.lang = (o && o.language) || navigator.language || "en-US"; rec.interimResults = true; rec.continuous = true;
          rec.onstart = function () { st("listening"); res(); };
          rec.onresult = function (e) {
            var part = "";
            for (var i = e.resultIndex; i < e.results.length; i++) { var r = e.results[i]; if (r.isFinal) { var t = r[0].transcript; ff.forEach(function (f) { f({ text: t }); }); } else part += r[0].transcript; }
            fp.forEach(function (f) { f({ text: part }); });
          };
          rec.onerror = function (e) { var c = e.error === "not-allowed" || e.error === "service-not-allowed" ? "not_granted" : e.error === "language-not-supported" ? "unavailable" : null; if (c) { st("idle", c); rej({ code: c }); } };
          rec.onend = function () { st("idle", "stopped"); rec = null; if (stopRes) { stopRes(); stopRes = null; } };
          try { rec.start(); } catch (e) { rej({ code: "unavailable" }); }
        });
      },
      stop: function () { return new Promise(function (res) { if (!rec) { res(); return; } stopRes = res; try { rec.stop(); } catch (e) { res(); } }); },
    };
  }

  /* ---------- Khởi động ---------- */
  var ME = { uid: null, owner: false };
  var boot = (API ? post("hello", {}) : Promise.reject({ code: "unavailable" })).then(function (j) {
    ME.uid = j.uid; ME.owner = !!j.owner; window.WT_PUB = j.pub || null; window.WT_T0 = j.t0 || null; connect(); return true;
  }, function () { return false; });
  window.WT_WEB.setPub = function (jwk) {
    var pub = { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y };
    return post("g", { op: "set", path: "cfg/licpub", data: { jwk: pub, ts: Date.now() } }).then(function () { window.WT_PUB = pub; });
  };
  var user = {
    id: function () { return Promise.resolve(ME.uid); },
    isOwner: function () { return Promise.resolve(ME.owner); },
    canEdit: function () { return Promise.resolve(ME.owner); },
    can: function () { return Promise.resolve(null); },
    me: function () { return Promise.resolve({ id: ME.uid, name: "" }); },
    profiles: function () { return Promise.resolve({}); },
    search: function () { return Promise.resolve([]); },
  };
  var dict = makeDictation();
  window.claude = {
    use: function (name) {
      return boot.then(function (ok) {
        if (name === "downloads") return downloads;
        if (name === "dictation") return dict;
        if (!ok) return null;
        if (name === "db") return db;
        if (name === "user") return user;
        if (name === "sample") return sample;
        return null;
      });
    },
  };

  /* ---------- Chủ app đăng nhập: thêm ?owner vào link ---------- */
  function ownerLogin() {
    var bg = document.createElement("div");
    bg.setAttribute("style", "position:fixed;inset:0;background:rgba(20,20,40,.45);z-index:9999;display:flex;align-items:center;justify-content:center;padding:16px");
    var box = document.createElement("form");
    box.setAttribute("style", "background:#fff;border-radius:18px;padding:22px;max-width:360px;width:100%;font:16px Nunito,system-ui,sans-serif;color:#1b1b2b;box-shadow:0 10px 40px rgba(0,0,0,.25)");
    box.innerHTML = '<div style="font-weight:800;font-size:19px;margin-bottom:8px">Chủ app đăng nhập</div><div style="font-size:14px;margin-bottom:12px;color:#55556a">Nhập mật khẩu chủ app đã đặt trong Cloudflare (OWNER_PASS). Chỉ cần làm một lần trên máy này.</div><input id="wtOwnPass" type="password" autocomplete="current-password" style="width:100%;font-size:16px;padding:10px 12px;border:1.5px solid #ccc;border-radius:10px;box-sizing:border-box"><div style="display:flex;gap:8px;margin-top:14px"><button id="wtOwnGo" type="submit" style="flex:1;background:#F26419;color:#fff;border:0;border-radius:999px;padding:10px;font-weight:800;font-size:16px">Đăng nhập</button><button type="button" style="background:#eee;border:0;border-radius:999px;padding:10px 16px;font-size:16px">Huỷ</button></div><div class="m" style="font-size:14px;margin-top:10px;color:#b42318"></div>';
    bg.appendChild(box); document.body.appendChild(bg);
    var inp = box.querySelector("input"), msg = box.querySelector(".m"); inp.focus();
    function done() { params.delete("owner"); location.replace(location.pathname + "?" + params.toString()); }
    box.querySelector("button[type=button]").onclick = function () { bg.remove(); done(); };
    box.onsubmit = function (e) {
      e.preventDefault(); msg.textContent = "";
      post("owner", { pass: inp.value }).then(function () { done(); }, function (er) { msg.textContent = er && er.code === "rate_limited" ? "Sai nhiều lần, thử lại sau 1 giờ." : "Mật khẩu chưa đúng."; });
    };
  }

  /* ---------- Link mời nhóm ---------- */
  function inviteRow() {
    var ul = document.getElementById("mlist"); if (!ul || document.getElementById("wtInvite")) return;
    var row = document.createElement("div"); row.id = "wtInvite";
    row.setAttribute("style", "display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:4px 0 12px;font-size:15px");
    var t = document.createElement("span"); t.textContent = "Gửi link này để mời người khác vào cùng nhóm:"; row.appendChild(t);
    var b = document.createElement("button"); b.type = "button"; b.className = "mini"; b.textContent = "Chép link mời";
    b.setAttribute("style", "border:1.5px solid #4CA51E;color:#2f7a12;background:#fff;border-radius:999px;padding:6px 14px;font-weight:700;cursor:pointer");
    b.onclick = function () { var v = window.WT_LINK; (navigator.clipboard ? navigator.clipboard.writeText(v) : Promise.reject()).then(function () { notice("Đã chép link mời / Invite link copied"); }, function () { window.prompt("Link mời", v); }); };
    row.appendChild(b); ul.parentNode.insertBefore(row, ul);
  }
  function onReady() {
    inviteRow();
    if (params.has("owner")) ownerLogin();
    boot.then(function (ok) { if (!ok) notice(API ? "Chưa nối được máy chủ Wise-Translator. Kiểm tra mạng rồi tải lại trang." : "App chưa được gắn máy chủ."); });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", onReady); else onReady();
})();
