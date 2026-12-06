// Wise-Translator API: máy chủ nhỏ giữ khoá Claude của chủ app.
// - Workspace (Durable Object, một cái cho mỗi nhóm/link mời): lưu thành viên, tin nhắn, hội thoại; đẩy thay đổi qua WebSocket.
// - Global (Durable Object duy nhất): mã kích hoạt, dữ liệu riêng từng người, hạn mức, dịch bằng Claude.
// Khoá ANTHROPIC_API_KEY và OWNER_PASS là secret đặt trong Cloudflare, không bao giờ nằm trong mã hay trong app.
import Anthropic from "@anthropic-ai/sdk";
import { DurableObject } from "cloudflare:workers";

const WS_COLLS = new Set(["members", "messages", "threads", "groups", "meta"]);
const enc = new TextEncoder();

function cors(req, env) {
  const o = req.headers.get("Origin") || "";
  const allow = String(env.ALLOWED_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean);
  const ok = allow.includes(o) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(o);
  return ok
    ? { "Access-Control-Allow-Origin": o, "Access-Control-Allow-Methods": "POST, GET, OPTIONS", "Access-Control-Allow-Headers": "Content-Type", "Access-Control-Max-Age": "86400", Vary: "Origin" }
    : {};
}
function json(obj, status, h) {
  return new Response(JSON.stringify(obj), { status: status || 200, headers: { "Content-Type": "application/json", ...(h || {}) } });
}
async function uidOf(token) {
  if (typeof token !== "string" || token.length < 20 || token.length > 200) return null;
  const h = new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode("wt:" + token)));
  return "w" + [...h.slice(0, 10)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function okWs(w) {
  return typeof w === "string" && /^[A-Za-z0-9_-]{8,40}$/.test(w);
}
function segs(p) {
  if (typeof p !== "string" || p.length > 300) return null;
  const s = p.split("/");
  if (s.some((x) => !x || x.length > 120)) return null;
  return s;
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const h = cors(req, env);
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: h });
    if (url.pathname === "/" || url.pathname === "/v1/ping") return json({ ok: true, app: "wise-translator-api" }, 200, h);

    if (url.pathname === "/v1/ws") {
      if (req.headers.get("Upgrade") !== "websocket") return json({ error: { code: "invalid" } }, 400, h);
      const w = url.searchParams.get("w");
      const uid = await uidOf(url.searchParams.get("t"));
      if (!okWs(w) || !uid) return json({ error: { code: "invalid" } }, 400, h);
      const stub = env.WS.get(env.WS.idFromName(w));
      const fwd = new Request("https://do/ws?uid=" + uid, req);
      return stub.fetch(fwd);
    }

    if (req.method !== "POST") return json({ error: { code: "invalid" } }, 404, h);
    let body;
    try {
      const txt = await req.text();
      if (txt.length > 6_000_000) return json({ error: { code: "invalid", message: "too large" } }, 413, h);
      body = JSON.parse(txt);
    } catch (e) {
      return json({ error: { code: "invalid" } }, 400, h);
    }
    const uid = await uidOf(body.t);
    if (!uid) return json({ error: { code: "invalid", message: "token" } }, 400, h);
    const ip = req.headers.get("CF-Connecting-IP") || "0.0.0.0";
    const g = env.G.get(env.G.idFromName("global"));
    const route = url.pathname.replace(/^\/v1\//, "");
    if (!["hello", "owner", "g", "ai"].includes(route)) return json({ error: { code: "invalid" } }, 404, h);
    try {
      const out = await g.call(route, uid, ip, body);
      return json(out, out && out.error ? out.status || 400 : 200, h);
    } catch (e) {
      return json({ error: { code: "upstream_error", message: String((e && e.message) || e).slice(0, 200) } }, 500, h);
    }
  },
};

// ---------------- Workspace: dữ liệu của một nhóm ----------------
export class Workspace extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec("CREATE TABLE IF NOT EXISTS docs(path TEXT PRIMARY KEY, coll TEXT, data TEXT, ts INTEGER, del INTEGER DEFAULT 0)");
    this.sql.exec("CREATE INDEX IF NOT EXISTS docs_ts ON docs(ts)");
    this.last = 0;
  }
  now() {
    let t = Date.now();
    if (t <= this.last) t = this.last + 1;
    this.last = t;
    return t;
  }
  async fetch(req) {
    const url = new URL(req.url);
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1], [url.searchParams.get("uid") || ""]);
    return new Response(null, { status: 101, webSocket: pair[0] });
  }
  send(ws, o) {
    try { ws.send(JSON.stringify(o)); } catch (e) {}
  }
  rows(since) {
    const out = [];
    let cur;
    if (since > 0) cur = this.sql.exec("SELECT path,data,ts,del FROM docs WHERE ts>? ORDER BY ts", since);
    else
      cur = this.sql.exec(
        "SELECT path,data,ts,del FROM docs WHERE del=0 AND (coll!='messages' OR path IN (SELECT path FROM docs WHERE coll='messages' AND del=0 ORDER BY ts DESC LIMIT 800)) ORDER BY ts"
      );
    for (const r of cur) out.push({ p: r.path, d: r.del ? null : JSON.parse(r.data), ts: r.ts });
    return out;
  }
  async webSocketMessage(ws, raw) {
    let m;
    try { m = JSON.parse(typeof raw === "string" ? raw : new TextDecoder().decode(raw)); } catch (e) { return; }
    if (m.op === "hello") {
      const docs = this.rows(Number(m.since) || 0);
      for (let i = 0; i < docs.length; i += 300) this.send(ws, { t: "chg", docs: docs.slice(i, i + 300) });
      this.send(ws, { t: "ready", now: this.last || Date.now() });
      return;
    }
    if (m.op === "ping") { this.send(ws, { t: "pong" }); return; }
    const reply = (ok, extra) => this.send(ws, { t: "ack", id: m.id, ok, ...(extra || {}) });
    const s = segs(m.path);
    if (!s || s.length !== 2 || !WS_COLLS.has(s[0])) return reply(false, { code: "invalid" });
    const path = s.join("/");
    let data = null;
    if (m.op === "set" || m.op === "update") {
      if (!m.data || typeof m.data !== "object" || Array.isArray(m.data)) return reply(false, { code: "invalid" });
      const str = JSON.stringify(m.data);
      if (str.length > 400_000) return reply(false, { code: "invalid", message: "too large" });
      if (m.op === "update") {
        const cur = [...this.sql.exec("SELECT data,del FROM docs WHERE path=?", path)][0];
        if (!cur || cur.del) return reply(false, { code: "not_found" });
        data = Object.assign(JSON.parse(cur.data), m.data);
      } else data = m.data;
    } else if (m.op !== "delete") return reply(false, { code: "invalid" });
    const ts = this.now();
    if (m.op === "delete") this.sql.exec("INSERT OR REPLACE INTO docs(path,coll,data,ts,del) VALUES(?,?,?,?,1)", path, s[0], "{}", ts);
    else this.sql.exec("INSERT OR REPLACE INTO docs(path,coll,data,ts,del) VALUES(?,?,?,?,0)", path, s[0], JSON.stringify(data), ts);
    reply(true, { ts });
    const msg = JSON.stringify({ t: "chg", docs: [{ p: path, d: m.op === "delete" ? null : data, ts }] });
    for (const c of this.ctx.getWebSockets()) { try { c.send(msg); } catch (e) {} }
  }
  async webSocketClose(ws, code) {
    try { ws.close(code, "bye"); } catch (e) {}
  }
}

// ---------------- Global: mã, dữ liệu riêng, hạn mức, Claude ----------------
const today = () => new Date().toISOString().slice(0, 10);
const month = () => new Date().toISOString().slice(0, 7);
function b64uDec(x) {
  x = x.replace(/-/g, "+").replace(/_/g, "/");
  while (x.length % 4) x += "=";
  const b = atob(x), u = new Uint8Array(b.length);
  for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i);
  return u;
}

export class Global extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    const q = (s) => ctx.storage.sql.exec(s);
    this.sql = ctx.storage.sql;
    q("CREATE TABLE IF NOT EXISTS docs(path TEXT PRIMARY KEY, coll TEXT, data TEXT, ts INTEGER)");
    q("CREATE TABLE IF NOT EXISTS users(uid TEXT PRIMARY KEY, t0 INTEGER, owner INTEGER DEFAULT 0, mon TEXT, calls INTEGER DEFAULT 0, usd REAL DEFAULT 0)");
    q("CREATE TABLE IF NOT EXISTS seats(s TEXT, uid TEXT, PRIMARY KEY(s,uid))");
    q("CREATE TABLE IF NOT EXISTS spend(day TEXT PRIMARY KEY, usd REAL, calls INTEGER)");
    q("CREATE TABLE IF NOT EXISTS iplog(ip TEXT, day TEXT, n INTEGER, PRIMARY KEY(ip,day))");
    q("CREATE TABLE IF NOT EXISTS fails(ip TEXT PRIMARY KEY, n INTEGER, ts INTEGER)");
  }
  one(sql, ...a) { return [...this.sql.exec(sql, ...a)][0]; }
  user(uid, ip) {
    let u = this.one("SELECT * FROM users WHERE uid=?", uid);
    if (!u) {
      const d = today();
      const r = this.one("SELECT n FROM iplog WHERE ip=? AND day=?", ip, d);
      const n = r ? r.n : 0;
      this.sql.exec("INSERT OR REPLACE INTO iplog(ip,day,n) VALUES(?,?,?)", ip, d, n + 1);
      // Quá nhiều máy mới từ một địa chỉ trong một ngày: không cho thêm lượt dùng thử.
      const t0 = n >= Number(this.env.TRIAL_PER_IP || 10) ? 1 : Date.now();
      this.sql.exec("INSERT INTO users(uid,t0,owner,mon,calls,usd) VALUES(?,?,0,?,0,0)", uid, t0, month());
      u = this.one("SELECT * FROM users WHERE uid=?", uid);
    }
    return u;
  }
  getDoc(path) {
    const r = this.one("SELECT data FROM docs WHERE path=?", path);
    return r ? JSON.parse(r.data) : null;
  }
  pub() {
    const c = this.getDoc("cfg/licpub");
    return c && c.jwk && c.jwk.x && c.jwk.y ? { kty: "EC", crv: "P-256", x: c.jwk.x, y: c.jwk.y } : null;
  }

  async call(route, uid, ip, body) {
    let u = this.user(uid, ip);
    // Chủ app dùng một danh tính cố định trên mọi máy, để khoá cấp mã và sổ thu luôn theo chị.
    if (u.owner) u = Object.assign({}, u, { uid: "wowner", realUid: u.uid });
    if (route === "hello") return { uid: u.uid, owner: !!u.owner, t0: u.t0, pub: this.pub() };
    if (route === "owner") return this.owner(uid, ip, body);
    if (route === "g") return this.dbop(u, body);
    if (route === "ai") return this.ai(u, body);
    return { error: { code: "invalid" }, status: 404 };
  }

  owner(uid, ip, body) {
    const f = this.one("SELECT n,ts FROM fails WHERE ip=?", ip);
    if (f && f.n >= 5 && Date.now() - f.ts < 3600_000) return { error: { code: "rate_limited" }, status: 429 };
    const pass = String(this.env.OWNER_PASS || "");
    if (pass.length < 8 || String(body.pass || "") !== pass) {
      this.sql.exec("INSERT OR REPLACE INTO fails(ip,n,ts) VALUES(?,?,?)", ip, (f && Date.now() - f.ts < 3600_000 ? f.n : 0) + 1, Date.now());
      return { error: { code: "not_granted" }, status: 403 };
    }
    this.sql.exec("UPDATE users SET owner=1 WHERE uid=?", uid);
    return { ok: true, uid, owner: true };
  }

  // Quy tắc: data/users/<uid>/* chỉ chính người đó; codes/*, cfg/* chỉ chủ app ghi; uitr/*, lic_seats/* ai cũng ghi.
  allowed(u, op, s) {
    const top = s[0];
    if (top === "data") return s[1] === "users" && s[2] === u.uid && s.length >= 3;
    const isDoc = s.length === 2;
    if (top === "codes" || top === "cfg") return isDoc && (op === "get" || !!u.owner);
    if (top === "uitr" || top === "lic_seats") return isDoc;
    return false;
  }
  dbop(u, b) {
    const s = segs(b.path);
    const op = b.op;
    if (!s || !["get", "list", "set", "update", "delete"].includes(op)) return { error: { code: "invalid" }, status: 400 };
    if (!this.allowed(u, op, s)) return { error: { code: "not_granted" }, status: 403 };
    const path = s.join("/");
    if (op === "list") {
      if (s.length % 2 !== 1) return { error: { code: "invalid" }, status: 400 };
      const docs = [];
      for (const r of this.sql.exec("SELECT path,data FROM docs WHERE coll=? ORDER BY path LIMIT 2000", path))
        docs.push({ id: r.path.slice(path.length + 1), d: JSON.parse(r.data) });
      return { docs };
    }
    if (s.length % 2 !== 0) return { error: { code: "invalid" }, status: 400 };
    const coll = s.slice(0, -1).join("/");
    if (op === "get") return { d: this.getDoc(path) };
    if (op === "delete") { this.sql.exec("DELETE FROM docs WHERE path=?", path); return { ok: true }; }
    if (!b.data || typeof b.data !== "object" || Array.isArray(b.data)) return { error: { code: "invalid" }, status: 400 };
    let data = b.data;
    if (op === "update") {
      const cur = this.getDoc(path);
      if (!cur) return { error: { code: "not_found" }, status: 404 };
      data = Object.assign(cur, b.data);
    }
    const str = JSON.stringify(data);
    if (str.length > 300_000) return { error: { code: "invalid", message: "too large" }, status: 413 };
    this.sql.exec("INSERT OR REPLACE INTO docs(path,coll,data,ts) VALUES(?,?,?,?)", path, coll, str, Date.now());
    return { ok: true };
  }

  async verify(code) {
    const pub = this.pub();
    const m = String(code || "").replace(/\s+/g, "").match(/^WT-([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/);
    if (!pub || !m) return null;
    try {
      const k = await crypto.subtle.importKey("jwk", pub, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
      const ok = await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, k, b64uDec(m[2]), enc.encode(m[1]));
      if (!ok) return null;
      const p = JSON.parse(new TextDecoder().decode(b64uDec(m[1])));
      return p && p.k === "wt" ? p : null;
    } catch (e) { return null; }
  }
  // Trả về null nếu được dùng, hoặc mã lỗi.
  async licensed(u) {
    if (u.owner) return null;
    const rec = this.getDoc("data/users/" + u.uid + "/wt_lic");
    if (rec && rec.code) {
      const p = await this.verify(rec.code);
      if (p && p.u) {
        const end = new Date(p.u + "T23:59:59Z").getTime() + Number(this.env.GRACE_D || 7) * 864e5;
        const forMe = p.i === u.uid || p.i === "*";
        if (forMe && Date.now() <= end) {
          if (p.i === u.uid) return null;
          const s = String(p.s || "");
          if (this.one("SELECT 1 AS x FROM seats WHERE s=? AND uid=?", s, u.uid)) return null;
          const n = this.one("SELECT COUNT(*) AS c FROM seats WHERE s=?", s).c;
          if (n < Number(p.n || 1)) { this.sql.exec("INSERT INTO seats(s,uid) VALUES(?,?)", s, u.uid); return null; }
          return "seats_full";
        }
      }
    }
    const trialMs = Number(this.env.TRIAL_H || 72) * 3600_000;
    if (u.t0 > 1 && Date.now() - u.t0 < trialMs) return null;
    return "not_licensed";
  }

  async ai(u, b) {
    const prompt = String(b.prompt || "");
    if (!prompt || prompt.length > 40_000) return { error: { code: "invalid" }, status: 400 };
    if (!this.env.ANTHROPIC_API_KEY) return { error: { code: "unavailable", message: "no key" }, status: 503 };
    const why = await this.licensed(u);
    if (why) return { error: { code: why }, status: 402 };
    const mon = month(), d = today();
    if (u.mon !== mon) { this.sql.exec("UPDATE users SET mon=?, calls=0, usd=0 WHERE uid=?", mon, u.realUid || u.uid); u.calls = 0; }
    if (!u.owner && u.calls >= Number(this.env.QUOTA_CALLS || 4000)) return { error: { code: "quota" }, status: 429 };
    const sp = this.one("SELECT usd FROM spend WHERE day=?", d);
    if (!u.owner && sp && sp.usd >= Number(this.env.DAILY_USD || 15)) return { error: { code: "rate_limited", message: "daily cap" }, status: 429 };

    const content = [];
    if (b.image && typeof b.image === "object" && typeof b.image.data === "string") {
      const mt = ["image/jpeg", "image/png", "image/webp", "image/gif"].includes(b.image.type) ? b.image.type : "image/jpeg";
      if (b.image.data.length > 5_000_000) return { error: { code: "invalid", message: "image too large" }, status: 413 };
      content.push({ type: "image", source: { type: "base64", media_type: mt, data: b.image.data } });
    }
    content.push({ type: "text", text: prompt });
    const tier = b.tier === "default" ? "default" : "quick";
    const model = tier === "default" ? this.env.MODEL_DEFAULT || "claude-haiku-5-5" : this.env.MODEL_QUICK || "claude-haiku-5-5";
    const client = new Anthropic({ apiKey: this.env.ANTHROPIC_API_KEY, ...(this.env.ANTHROPIC_BASE_URL ? { baseURL: this.env.ANTHROPIC_BASE_URL } : {}) });
    let res;
    try {
      res = await client.messages.create({
        model,
        max_tokens: 16000,
        system: "You are the translation engine of the Wise-Translator app. Follow the user's instructions exactly. Reply with only the JSON value they ask for: no prose, no code fences.",
        messages: [{ role: "user", content }],
        output_config: { effort: tier === "default" ? "medium" : "low" },
      });
    } catch (e) {
      if (e instanceof Anthropic.RateLimitError) return { error: { code: "rate_limited" }, status: 429 };
      if (e instanceof Anthropic.APIError) return { error: { code: "upstream_error", message: String(e.message).slice(0, 200) }, status: 502 };
      throw e;
    }
    const us = res.usage || {};
    const inT = (us.input_tokens || 0) + (us.cache_creation_input_tokens || 0) * 1.25 + (us.cache_read_input_tokens || 0) * 0.1;
    const pIn = Number(this.env.PRICE_IN || 0.1), pOut = Number(this.env.PRICE_OUT || 0.5);
    const usd = (inT * pIn + (us.output_tokens || 0) * pOut) / 1e6;
    this.sql.exec("UPDATE users SET calls=calls+1, usd=usd+? WHERE uid=?", usd, u.realUid || u.uid);
    this.sql.exec("INSERT INTO spend(day,usd,calls) VALUES(?,?,1) ON CONFLICT(day) DO UPDATE SET usd=usd+excluded.usd, calls=calls+1", d, usd);
    if (res.stop_reason === "refusal") return { error: { code: "refused" }, status: 422 };
    const text = (res.content || []).filter((c) => c.type === "text").map((c) => c.text).join("");
    let value = null;
    const t = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
    try { value = JSON.parse(t); } catch (e) {
      const a = t.search(/[{[]/), z = Math.max(t.lastIndexOf("}"), t.lastIndexOf("]"));
      if (a >= 0 && z > a) { try { value = JSON.parse(t.slice(a, z + 1)); } catch (e2) {} }
    }
    if (value === null) return { error: { code: "bad_output", text: text.slice(0, 500) }, status: 502 };
    return { value, truncated: res.stop_reason === "max_tokens" };
  }
}
