// 手機推播通知（2026-12-13 使用者要的：朋友發題目、邀請當朋友時，手機像 App 一樣跳通知）。
//
// 用標準的 Web Push（RFC 8030／8291／8292），沒有用第三方套件：
//   VAPID：伺服器自己的一組 P-256 金鑰。第一次用到時 worker 自己產生，存在 D1 的 progress 表 id = "k:vapid"
//          （公開金鑰給網頁訂閱用；私密金鑰只在 D1，不在 repo、不用另外設定 secret）。
//          要換金鑰：刪掉那一列，所有人要在設定裡重新打開一次推播。
//   訂閱：網頁（public/sw.js 的 service worker）跟瀏覽器拿到 endpoint 和兩把金鑰，送到 POST /api/push 存進 push_subs。
//          每一列記著是哪一台登入的裝置（sess＝登入狀態那一列的 id），登出時一起刪掉。
//   發送：內容用 aes128gcm 加密（RFC 8291），送到 endpoint；回 404／410＝那個訂閱已經失效，刪掉。
//
// iPhone／iPad：要先把網站「加入主畫面」，從主畫面打開才能訂閱（iOS 16.4 起）。

const KEY_ROW = "k:vapid";
const PUSH_HOSTS = /(^|\.)(googleapis\.com|push\.apple\.com|mozilla\.com|mozaws\.net|windows\.com)$/;
const SUB_MAX = 10;                                       // 一個帳號最多幾台裝置收推播
const SUB_SQL = [
  "CREATE TABLE IF NOT EXISTS push_subs (endpoint TEXT PRIMARY KEY, uid TEXT NOT NULL, sess TEXT, p256dh TEXT NOT NULL, auth TEXT NOT NULL, created_at INTEGER NOT NULL)",
  "CREATE INDEX IF NOT EXISTS push_subs_uid ON push_subs (uid)",
  "CREATE INDEX IF NOT EXISTS push_subs_sess ON push_subs (sess)",
];
let subTables = false;
export async function ensurePushTables(env) {
  if (subTables) return;
  await env.DB.batch(SUB_SQL.map((q) => env.DB.prepare(q)));
  subTables = true;
}

const enc = new TextEncoder();
function b64u(bytes) {
  let s = "";
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function unb64u(s) {
  const bin = atob(String(s).replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function concat(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let i = 0;
  for (const p of parts) { out.set(p, i); i += p.length; }
  return out;
}
async function hmac(key, data) {
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, data));
}

// VAPID 金鑰：{pub: 未壓縮公開金鑰 65 bytes 的 base64url, jwk: 私密金鑰的 JWK}
let vapidCache = null;
export async function vapidKeys(env) {
  if (vapidCache) return vapidCache;
  const row = await env.DB.prepare("SELECT data FROM progress WHERE id = ?1").bind(KEY_ROW).first();
  if (row) {
    try { const v = JSON.parse(row.data); if (v && v.pub && v.jwk) return (vapidCache = v); } catch {}
  }
  const kp = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const jwk = await crypto.subtle.exportKey("jwk", kp.privateKey);
  const pub = b64u(await crypto.subtle.exportKey("raw", kp.publicKey));
  const v = { pub, jwk: { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, d: jwk.d } };
  // 兩個請求同時第一次產生：先寫進去的贏，大家都用那一組
  await env.DB.prepare("INSERT INTO progress (id, data, updated_at) VALUES (?1, ?2, ?3) ON CONFLICT(id) DO NOTHING")
    .bind(KEY_ROW, JSON.stringify(v), Date.now()).run();
  const again = await env.DB.prepare("SELECT data FROM progress WHERE id = ?1").bind(KEY_ROW).first();
  return (vapidCache = JSON.parse(again.data));
}

async function vapidAuth(env, endpoint) {
  const v = await vapidKeys(env);
  const aud = new URL(endpoint).origin;
  const head = b64u(enc.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const body = b64u(enc.encode(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: "https://jplt.scottlee.app" })));
  const key = await crypto.subtle.importKey("jwk", { ...v.jwk, ext: true }, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, enc.encode(head + "." + body));
  return `vapid t=${head}.${body}.${b64u(sig)}, k=${v.pub}`;
}

// RFC 8291：用瀏覽器給的 p256dh、auth 把內容加密成 aes128gcm 的一個 record
async function encrypt(p256dh, authSecret, payload) {
  const uaPub = unb64u(p256dh), auth = unb64u(authSecret);
  const local = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const asPub = new Uint8Array(await crypto.subtle.exportKey("raw", local.publicKey));
  const uaKey = await crypto.subtle.importKey("raw", uaPub, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey }, local.privateKey, 256));
  const prkKey = await hmac(auth, shared);
  const ikm = await hmac(prkKey, concat(enc.encode("WebPush: info\0"), uaPub, asPub, new Uint8Array([1])));
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const prk = await hmac(salt, ikm);
  const cek = (await hmac(prk, enc.encode("Content-Encoding: aes128gcm\0\x01"))).slice(0, 16);
  const nonce = (await hmac(prk, enc.encode("Content-Encoding: nonce\0\x01"))).slice(0, 12);
  const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const plain = concat(enc.encode(payload), new Uint8Array([2]));   // 2＝最後一個 record
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, key, plain));
  const rs = new Uint8Array([0, 0, 16, 0]);                          // record size 4096
  return concat(salt, rs, new Uint8Array([asPub.length]), asPub, ct);
}

async function sendOne(env, sub, payload) {
  try {
    const res = await fetch(sub.endpoint, {
      method: "POST",
      headers: {
        Authorization: await vapidAuth(env, sub.endpoint),
        "Content-Encoding": "aes128gcm",
        "Content-Type": "application/octet-stream",
        TTL: String(3 * 86400),
        Urgency: "normal",
      },
      body: await encrypt(sub.p256dh, sub.auth, payload),
    });
    if (res.status === 404 || res.status === 410) {
      await env.DB.prepare("DELETE FROM push_subs WHERE endpoint = ?1").bind(sub.endpoint).run();
    }
  } catch {}
}

// 發推播給這些帳號的每一台裝置。msg = {title, body, tag}。失敗不影響原本的動作（呼叫的人用 waitUntil 背景跑）
export async function pushTo(env, uids, msg) {
  try {
    if (!uids.length) return;
    await ensurePushTables(env);
    const qs = uids.map((_, i) => "?" + (i + 1)).join(",");
    const subs = (await env.DB.prepare(`SELECT endpoint, p256dh, auth FROM push_subs WHERE uid IN (${qs})`).bind(...uids).all()).results || [];
    const payload = JSON.stringify(msg);
    await Promise.all(subs.map((s) => sendOne(env, s, payload)));
  } catch {}
}

// GET /api/push → {key: VAPID 公開金鑰}
// POST /api/push {op:"sub", sub:{endpoint, keys:{p256dh, auth}}} 訂閱｜{op:"unsub", endpoint} 取消
export async function pushApi(request, env, s, uid) {
  await ensurePushTables(env);
  if (request.method === "GET") return { key: (await vapidKeys(env)).pub };
  const text = await request.text();
  if (text.length > 4096) return { error: "too_large", status: 413 };
  let body;
  try { body = JSON.parse(text); } catch { return { error: "bad_json", status: 400 }; }
  const ep = String((body && (body.op === "sub" ? body.sub && body.sub.endpoint : body.endpoint)) || "");
  let u;
  try { u = new URL(ep); } catch { return { error: "bad_endpoint", status: 400 }; }
  if (u.protocol !== "https:" || ep.length > 1024) return { error: "bad_endpoint", status: 400 };
  // 只收瀏覽器推播服務的網址（Chrome／Android、iPhone／Safari、Firefox、Edge），免得有人填別的網址讓伺服器幫他發請求
  if (body.op === "sub" && !PUSH_HOSTS.test(u.hostname)) return { error: "bad_endpoint", status: 400 };
  if (body.op === "unsub") {
    await env.DB.prepare("DELETE FROM push_subs WHERE endpoint = ?1 AND uid = ?2").bind(ep, uid).run();
    return { ok: true };
  }
  if (body.op !== "sub") return { error: "bad_op", status: 400 };
  const k = body.sub.keys || {};
  const p256dh = String(k.p256dh || ""), auth = String(k.auth || "");
  if (!/^[A-Za-z0-9_-]{80,100}$/.test(p256dh) || !/^[A-Za-z0-9_-]{16,32}$/.test(auth)) return { error: "bad_keys", status: 400 };
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO push_subs (endpoint, uid, sess, p256dh, auth, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
      ON CONFLICT(endpoint) DO UPDATE SET uid = ?2, sess = ?3, p256dh = ?4, auth = ?5, created_at = ?6`).bind(ep, uid, s.key, p256dh, auth, Date.now()),
    env.DB.prepare(`DELETE FROM push_subs WHERE uid = ?1 AND endpoint NOT IN
      (SELECT endpoint FROM push_subs WHERE uid = ?1 ORDER BY created_at DESC LIMIT ?2)`).bind(uid, SUB_MAX),
  ]);
  return { ok: true };
}

export async function pushLogout(env, sessKey) {
  try {
    await ensurePushTables(env);
    await env.DB.prepare("DELETE FROM push_subs WHERE sess = ?1").bind(sessKey).run();
  } catch {}
}
