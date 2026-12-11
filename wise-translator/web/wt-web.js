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
  // Có ?w=<mã nhóm>: mở trang nhóm. Không có: mở trang "Nhóm của tôi" (sau khi đăng nhập).
  var WS = params.get("w");
  if (!WS || !/^[A-Za-z0-9_-]{8,40}$/.test(WS)) WS = null;
  var OLD = ls("wt-ws"); // nhóm cũ từng mở trên máy này (trước khi có đăng nhập)
  if (!OLD || !/^[A-Za-z0-9_-]{8,40}$/.test(OLD)) OLD = null;
  var HOME = location.origin + location.pathname;
  window.WT_WEB = { ws: WS, api: API, home: HOME, old: OLD, acct: null, grp: null };
  window.WT_LINK = WS ? HOME + "?w=" + WS : HOME;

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
  var WS_COLLS = { members: 1, messages: 1, threads: 1, groups: 1, meta: 1, minutes: 1 };
  var removed = false, cache = new Map(), maxTs = 0, sock = null, ready = false, everReady = false, queue = [], acks = {}, seq = 0, listeners = [], backoff = 1000;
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
    if (!API || !WS || removed) return;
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
    sock.onclose = function (ev) {
      ready = false; sock = null;
      if (ev && ev.code === 4003) { removed = true; notice("Bạn không còn ở trong nhóm này. / You are no longer in this group."); setTimeout(function () { location.href = HOME; }, 2500); return; }
      setTimeout(connect, backoff); backoff = Math.min(backoff * 2, 15000);
    };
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
    else if (c === "login_required" || c === "locked") t = "Bạn cần đăng nhập lại. / Please sign in again.";
    if (t && !warned[c]) { warned[c] = 1; setTimeout(function () { warned[c] = 0; }, 60000); notice(t); }
    throw e;
  }
  function sampleJson(prompt, opts) {
    opts = opts || {};
    var input = typeof prompt === "string" ? prompt : (Array.isArray(prompt) ? prompt.filter(function (m) { return m.role === "user"; }).map(function (m) { return m.content; }).join("\n\n") : String(prompt));
    var img = opts.images && opts.images[0];
    var p = img ? blobB64(img).then(function (d) { return { type: img.type || "image/jpeg", data: d }; }) : Promise.resolve(null);
    return p.then(function (image) { return post("ai", { prompt: input, tier: opts.modelTier === "default" || opts.modelTier === "complex" ? "default" : "quick", image: image, w: WS || undefined }); })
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
    var IOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    var fp = [], ff = [], fs = [], rec = null, stopRes = null, dog = null;
    function st(s, why) { fs.forEach(function (f) { try { f({ state: s, reason: why }); } catch (e) {} }); }
    // iPhone: nút Listen đặt phiên âm thanh sang "playback" (chỉ phát), trong phiên đó iOS không cho thu micro nên nhận giọng nói đứng im.
    // Trước khi nghe: dừng giọng đọc, chuyển phiên sang "play-and-record"; nghe xong trả về "auto".
    function sess(t) { try { if (navigator.audioSession && navigator.audioSession.type !== t) navigator.audioSession.type = t; } catch (e) {} }
    function done() { if (dog) { clearTimeout(dog); dog = null; } sess("auto"); }
    var ERR = { "not-allowed": "not_granted", "service-not-allowed": "not_granted", "language-not-supported": "unavailable", "audio-capture": "no_mic", "network": "network", "no-speech": "no_speech" };
    return {
      onPartial: function (f) { fp.push(f); return function () {}; },
      onFinal: function (f) { ff.push(f); return function () {}; },
      onState: function (f) { fs.push(f); return function () {}; },
      start: function (o) {
        if (rec) { try { rec.abort(); } catch (e) {} rec = null; }
        return new Promise(function (res, rej) {
          var settled = false, r;
          function ok() { if (!settled) { settled = true; res(); } }
          function fail(c) { if (!settled) { settled = true; rej({ code: c }); } }
          try { if (window.speechSynthesis && (speechSynthesis.speaking || speechSynthesis.pending)) speechSynthesis.cancel(); } catch (e) {}
          sess("play-and-record");
          try { r = rec = new R(); } catch (e) { done(); fail("unavailable"); return; }
          r._seen = {}; r.lang = (o && o.language) || navigator.language || "en-US"; r.interimResults = true;
          r.continuous = !IOS; // Safari iPhone hay kẹt khi nghe liên tục: nghe từng câu, nói xong tự dừng.
          r.onstart = function () { if (dog) { clearTimeout(dog); dog = null; } st("listening"); ok(); };
          r.onresult = function (e) {
            var part = "";
            for (var i = e.resultIndex; i < e.results.length; i++) { var x = e.results[i]; if (x.isFinal) { if (r._seen[i]) continue; r._seen[i] = 1; var t = x[0].transcript; ff.forEach(function (f) { f({ text: t }); }); } else part += x[0].transcript; }
            fp.forEach(function (f) { f({ text: part }); });
          };
          r.onerror = function (e) { var c = ERR[e.error] || (e.error === "aborted" ? "stopped" : "failed"); r._why = c; fail(c); };
          r.onend = function () { if (r._ended) return; r._ended = 1; if (rec === r) rec = null; done(); fail(r._why || "failed"); st("idle", r._why || "stopped"); if (stopRes) { stopRes(); stopRes = null; } };
          // Máy không mở được micro sau 7 giây thì thôi, báo cho người dùng thay vì đứng chờ.
          dog = setTimeout(function () { dog = null; if (settled) return; r._why = "timeout"; r._ended = 1; try { r.abort(); } catch (e) {} if (rec === r) rec = null; sess("auto"); fail("timeout"); st("idle", "timeout"); }, 7000);
          try { r.start(); } catch (e) { if (rec === r) rec = null; done(); fail("unavailable"); }
        });
      },
      stop: function () { return new Promise(function (res) { if (!rec) { res(); return; } stopRes = res; var r = rec; try { r.stop(); } catch (e) { res(); } setTimeout(function () { if (stopRes === res) { stopRes = null; try { r.abort(); } catch (e) {} if (rec === r) rec = null; done(); st("idle", "stopped"); res(); } }, 2500); }); },
    };
  }

  /* ---------- Khởi động ---------- */
  var ME = { uid: null, owner: false };
  function hello() {
    return post("hello", {}).then(function (j) {
      window.WT_PUB = j.pub || null;
      if (!j.acct) return whenDom().then(loginScreen).then(hello);
      ME.uid = j.uid; ME.owner = !!j.owner; window.WT_T0 = j.t0 || null; window.WT_WEB.acct = j.acct;
      if (!WS) return true;
      // Mở link nhóm: xem nhóm, tự vào nhóm nếu chưa là thành viên.
      return post("grp", { op: "info", id: WS }).then(function (g) {
        window.WT_WEB.grp = g;
        if (g.member) return true;
        return post("grp", { op: "join", id: WS }).then(function () { g.member = true; g.joinedNow = true; return true; });
      }, function (e) {
        if (e && e.code === "not_found") { window.WT_WEB.grp = { id: WS, legacy: true, name: "", mine: false, member: true }; return true; }
        throw e;
      });
    });
  }
  var boot = (API ? hello() : Promise.reject({ code: "unavailable" })).then(function () { connect(); return true; }, function () { return false; });
  window.WT_WEB.ready = boot;
  window.WT_WEB.call = function (route, body) { return post(route, body || {}); };
  window.WT_WEB.logout = function () { return post("auth", { op: "logout" }).catch(function () {}).then(function () { location.href = HOME; }); };
  function whenDom() { return new Promise(function (r) { if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", function () { r(); }); else r(); }); }

  /* ---------- Màn đăng nhập: hiện đầu tiên khi máy này chưa đăng nhập ---------- */
  function loginScreen() {
    return new Promise(function (done) {
      var langs = window.WT_LANGS || [{ c: "en", nat: "English" }, { c: "vi", nat: "Tiếng Việt" }];
      var guess = String(navigator.language || "en").slice(0, 2).toLowerCase();
      var bg = document.createElement("div"); bg.className = "lg-bg"; bg.setAttribute("data-notr", "");
      var logo = document.querySelector("#naoHead"); var src = logo && logo.getAttribute("src");
      bg.innerHTML =
        '<form class="lg" autocomplete="on" novalidate>' +
        (src ? '<img class="lg-logo" alt="" src="' + src + '">' : "") +
        '<h1>Wise-Translator</h1><p class="lg-sub">Dịch tức thời cho cả nhóm · Instant translation for your team</p>' +
        '<div class="lg-inv" hidden></div>' +
        '<div class="lg-tabs" role="tablist"><button type="button" data-m="login" aria-pressed="true">Đăng nhập · Sign in</button><button type="button" data-m="reg" aria-pressed="false">Tạo tài khoản · Sign up</button></div>' +
        '<label class="lg-r">Tên hiển thị · Display name<input name="name" maxlength="40" autocomplete="name"></label>' +
        '<label>Email<input name="email" type="email" inputmode="email" autocomplete="username" required></label>' +
        '<label>Mật khẩu · Password<input name="pass" type="password" autocomplete="current-password" minlength="8" required></label>' +
        '<label class="lg-r">Tôi đọc và nghe bằng · I read and listen in<select name="lang"></select></label>' +
        '<button type="submit" class="lg-go">Đăng nhập · Sign in</button>' +
        '<div class="lg-msg" role="alert"></div>' +
        '<p class="lg-help">Quên mật khẩu? Nhắn chủ nhóm hoặc vietwise.vn@gmail.com để được đặt lại.<br>Forgot your password? Ask your group owner or vietwise.vn@gmail.com to reset it.</p>' +
        "</form>";
      // Dải logo chuẩn Vietwise (Vườn Game-học + We Are One) ở đầu và chân màn đăng nhập: chép từ dải của trang.
      var top = document.querySelector(".brand:not(.bot)"), bot = document.querySelector("footer.brand.bot");
      if (top) bg.insertBefore(top.cloneNode(true), bg.firstChild);
      if (bot) { var c = bot.cloneNode(true); [].forEach.call(c.querySelectorAll("button"), function (x) { x.remove(); }); bg.appendChild(c); }
      document.body.appendChild(bg);
      var f = bg.querySelector("form"), msg = bg.querySelector(".lg-msg"), mode = "login";
      var sel = f.querySelector("select");
      langs.forEach(function (l) { var o = document.createElement("option"); o.value = l.c; o.textContent = l.nat + (l.en && l.en !== l.nat ? " · " + l.en.replace(/ \(.*\)$/, "") : ""); sel.appendChild(o); });
      sel.value = langs.some(function (l) { return l.c === guess; }) ? guess : "en";
      function setMode(m) {
        mode = m; msg.textContent = "";
        [].forEach.call(f.querySelectorAll(".lg-tabs button"), function (b) { b.setAttribute("aria-pressed", b.getAttribute("data-m") === m ? "true" : "false"); });
        [].forEach.call(f.querySelectorAll(".lg-r"), function (x) { x.hidden = m !== "reg"; });
        f.pass.setAttribute("autocomplete", m === "reg" ? "new-password" : "current-password");
        f.querySelector(".lg-go").textContent = m === "reg" ? "Tạo tài khoản · Create account" : "Đăng nhập · Sign in";
      }
      f.querySelector(".lg-tabs").onclick = function (e) { var b = e.target.closest("button"); if (b) setMode(b.getAttribute("data-m")); };
      setMode(WS ? "reg" : "login");
      if (WS) post("peek", { id: WS }).then(function (g) {
        var iv = f.querySelector(".lg-inv"); iv.hidden = false;
        iv.textContent = "Bạn được mời vào nhóm “" + g.name + "”" + (g.ownerName ? " của " + g.ownerName : "") + ". Tạo tài khoản hoặc đăng nhập để vào nhóm. · You are invited to “" + g.name + "”. Sign up or sign in to join.";
      }, function () {});
      var ERR = {
        bad_email: "Email chưa đúng. · Please check your email.",
        weak_pass: "Mật khẩu cần ít nhất 8 ký tự. · Password needs at least 8 characters.",
        email_taken: "Email này đã có tài khoản. Hãy đăng nhập. · This email already has an account. Please sign in.",
        bad_login: "Email hoặc mật khẩu chưa đúng. · Wrong email or password.",
        locked: "Tài khoản đang bị khoá. Liên hệ vietwise.vn@gmail.com. · This account is locked.",
        rate_limited: "Thử sai nhiều lần. Đợi 15 phút rồi thử lại. · Too many tries. Wait 15 minutes.",
      };
      f.onsubmit = function (e) {
        e.preventDefault(); msg.textContent = "";
        var go = f.querySelector(".lg-go"); go.disabled = true;
        post("auth", { op: mode === "reg" ? "register" : "login", email: f.email.value, pass: f.pass.value, name: f.name.value, lang: sel.value })
          .then(function () { bg.remove(); done(); }, function (er) { msg.textContent = ERR[er && er.code] || "Chưa nối được máy chủ. Thử lại sau. · Cannot reach the server."; })
          .then(function () { go.disabled = false; });
      };
      setTimeout(function () { (mode === "reg" ? f.name : f.email).focus(); }, 50);
    });
  }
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
    box.innerHTML = '<div style="font-weight:800;font-size:19px;margin-bottom:8px">Chủ app đăng nhập</div><div style="font-size:14px;margin-bottom:12px;color:#55556a">Nhập mật khẩu chủ app đã đặt trong Cloudflare (OWNER_PASS). Chỉ cần làm một lần: tài khoản đang đăng nhập sẽ thành tài khoản chủ app.</div><input id="wtOwnPass" type="password" autocomplete="current-password" style="width:100%;font-size:16px;padding:10px 12px;border:1.5px solid #ccc;border-radius:10px;box-sizing:border-box"><div style="display:flex;gap:8px;margin-top:14px"><button id="wtOwnGo" type="submit" style="flex:1;background:#F26419;color:#fff;border:0;border-radius:999px;padding:10px;font-weight:800;font-size:16px">Đăng nhập</button><button type="button" style="background:#eee;border:0;border-radius:999px;padding:10px 16px;font-size:16px">Huỷ</button></div><div class="m" style="font-size:14px;margin-top:10px;color:#b42318"></div>';
    bg.appendChild(box); document.body.appendChild(bg);
    var inp = box.querySelector("input"), msg = box.querySelector(".m"); inp.focus();
    function done() { params.delete("owner"); location.replace(location.pathname + "?" + params.toString()); }
    box.querySelector("button[type=button]").onclick = function () { bg.remove(); done(); };
    box.onsubmit = function (e) {
      e.preventDefault(); msg.textContent = "";
      post("owner", { pass: inp.value }).then(function () { done(); }, function (er) { msg.textContent = er && er.code === "rate_limited" ? "Sai nhiều lần, thử lại sau 1 giờ." : "Mật khẩu chưa đúng."; });
    };
  }

  function onReady() {
    if (params.has("owner")) boot.then(function (ok) { if (ok) ownerLogin(); });
    boot.then(function (ok) { if (!ok) notice(API ? "Chưa nối được máy chủ Wise-Translator. Kiểm tra mạng rồi tải lại trang." : "App chưa được gắn máy chủ."); });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", onReady); else onReady();
})();
