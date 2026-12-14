// 靜態網頁（public/）由 Workers Assets 直接回應；這裡只處理 /api/*。
//
// GET  /api/version        → {"id": 這次部署的版本號}，網頁用來判斷要不要自動重新整理。
// GET  /api/me             → {"login": 有沒有設定 Google 登入, "user": {id,name,email} 或 null, "admin": 是不是管理者}
// GET  /api/admin/users     → 只有管理者（ADMIN_EMAIL_HASHES）：所有帳號的名單和人數，給 /admin.html 用（跟 eng-study 一樣，2026-12-13）
// GET  /api/auth/start     → 轉到 Google 的登入畫面
// POST /api/auth/callback  → Google 登入完把 id_token 送回這裡（form_post），建立登入狀態後轉回首頁
// POST /api/auth/logout    → 登出這台裝置
// GET  /api/friends       → 要先登入。一緒に勉強：{friends, requests: 別人的邀請, invites: 我送出的邀請, inbox: 還沒答的題目, got: 收到、答過的, sent: 送出的}
// POST /api/friends       → 要先登入。{"op":"add","email"}｜{"op":"accept"/"decline"/"cancel","id"}｜{"op":"remove","id"}｜{"op":"send","to":[id…],"item":{…}}｜{"op":"answer","id","pick"}｜{"op":"drop","id"}
// GET  /api/push          → 要先登入。{key: 推播用的 VAPID 公開金鑰}（見 src/push.js）
// POST /api/push          → 要先登入。{"op":"sub","sub":{…}} 訂閱｜{"op":"unsub","endpoint"} 取消
// POST /api/progress       → 要先登入。body {"marks":{…}, "fsrs":{…}, "vfsrs":{…}, "vmarks":{…}, "prefs":{…}, "stats":{e,r,w,ws}, "dev":"…", "nick":{v,t}, "pull":true, "since":rev}
//                            跟這個帳號在 D1 裡的紀錄合併；pull 是 true 就回傳合併後的整份紀錄（加上版本 rev），不然只回 {"ok":true,"rev","prev"}。
//                            pull 時帶 since＝網頁手上的版本：別的裝置沒改過就只回 {"ok":true,"same":true,"rev"}，所以網頁可以每分鐘問一次。
//
// 登入的做法跟 eng-study 一樣（2026-12-08 使用者指定「跟 TOEIC 一樣綁定 Google 帳號」）：
// 每個 Google 帳號一份紀錄，各自同步；沒登入的裝置不同步，紀錄只留在那台裝置的瀏覽器。
// 之前整個網站共用的 id = "shared" 那一列留著沒刪，但不再讀寫。
//
// 登入用 Google 的 OpenID Connect，整頁跳轉、不開新視窗（手機加到主畫面也能用），只拿 id_token：
//   /api/auth/start 產生 state 和 nonce（放在只給 /api/auth 的 cookie 裡）→ Google 登入 →
//   Google 用 form_post 把 id_token 送到 /api/auth/callback → 這裡用 Google 公開的金鑰驗簽章，
//   核對 aud（我們的用戶端 ID）、iss、exp、nonce，都對才建立登入狀態。
// 只需要「用戶端 ID」（公開的，放在 wrangler.toml 的 GOOGLE_CLIENT_ID）；沒有用到用戶端密鑰，也沒有任何 secret。
//
// D1 還是只有 progress 這張表（id, data, updated_at），用 id 的開頭分種類：
//   "u:<Google 的 sub>" → {"profile":{email,name}, "marks":{…}, "stats":{…}, "nick":{…}}   每個帳號一列
//   "s:<登入代碼的 SHA-256>" → {"sub","uid","name","email","exp","dt"}                        每台登入的裝置一列
// 登入代碼是亂數，只放在瀏覽器的 HttpOnly cookie（sid）裡；D1 只存它的雜湊，看得到 D1 也冒用不了。
//
// 每個帳號的紀錄：
//   marks：假名 -> {r: 答對, w: 答錯, c: 從加強練習移除時的 w, f: 按了愛心（1／0）, ft: 愛心最後改的時間（毫秒）}
//          網頁的加強練習清單＝w − c > 0 或 f＝1 的字。
//   pts：分數（網頁的 scoreFor）。{裝置代號: 那台拿到的總分}，畫面顯示全部加起來；只會變多，合併時每台取較大值
//   lr  ：上次「清除學習紀錄」的時間。網頁送來比較晚的 lr 加上 lrNew＝帳號的 marks、vmarks、fsrs、vfsrs 全部清掉；
//         送來的 lr 比帳號的舊＝那台還沒清，它送的這四份不收（等它拿到新的 lr 自己清掉）
//   ptsE：上次「分數歸零」的時間。比較新的把 pts 整個清掉；比較舊的分數不收
//   stats：測驗結果（選項下面的 ✗／✓／字數）。{e: 上次歸零的時間, d: {裝置代號: {r, w}}, ws: [答過的假名]}
//          每台裝置只管自己答的次數，網頁顯示的是所有裝置加起來。ws 是所有裝置合起來答過哪些（不重複），就是「字數」。
//   nick ：自己設定的名字 {v: 名字（最多 20 字，空字串＝用 Google 的名字）, t: 改的時間（毫秒）}
//   fsrs ：假名 -> [S, D, 上次作答時間（秒）]，起始狀態多一格到期日（見 public/index.html 的 seedFsrs）。跟 eng-study 一樣（2026-12-09）
//   vfsrs：JLPT 單詞（public/vocab.js）的 FSRS，「寫法|讀音」-> 跟 fsrs 一樣的格式。合併規則也跟 fsrs 一樣。
//   vmarks：JLPT 單詞的加強練習（2026-12-13，跟 eng-study 一樣按愛心加入），「寫法|讀音」-> 跟 marks 一樣的格式和合併規則。
//   prefs：{again: 剛答錯的字隔幾題, retention: 目標記憶保留率, fx: 連對幾題放特效（0＝關）, t: 改的時間（毫秒）}
// 合併規則（送舊資料上來不會讓紀錄倒退，兩台裝置各自練習後也能合在一起）：
//   marks：r、w、c 各取較大值（c 不超過 w）；f 看 ft，比較晚改的贏。
//   stats：e 比較新的整個取代（歸零過了，舊的不算）；e 一樣就各裝置各自取較大值，ws 取聯集；e 比較舊的不理。
//   nick ：比較晚改的贏。
//   fsrs ：真的答過的贏過起始狀態；兩邊都答過，上次作答時間比較晚的贏；兩邊都是起始狀態，留 D1 原本的。
//   prefs：改的時間比較晚的贏。

const USER = "u:", SESSION = "s:";
const KANA_KEY = /^[ぁ-ゖァ-ヶ]{1,3}$/;                  // 一個假名或拗音（平/片假名）
const MAX_BODY = 1024 * 1024;                          // JLPT 單詞全部答過也放得下
const MAX_KEYS = 400;                                 // 平假名＋片假名共 208 音，留餘裕
const MAX_COUNT = 1_000_000;
const DEV_ID = /^[a-z0-9]{8,32}$/;                     // 裝置代號：網頁自己產生的亂數
const MAX_DEVICES = 64;
const VOCAB_KEY = /^[^|\s]{1,24}\|[ぁ-ゖァ-ヶー]{1,24}$/;   // JLPT 單詞：「寫法|讀音」
const MAX_VKEYS = 12000;                              // N5–N1 全部約 8,000 個，留餘裕
const AGAINS = [5, 10, 20, 30], RETENTIONS = [0.85, 0.9, 0.95], FX_OPTS = [0, 3, 5, 10, 20], AUTO_OPTS = [0, 1, 1.5, 2, 2.5];
const S_MIN = 0.001, S_MAX = 36500;                   // FSRS 穩定度的範圍（跟網頁一樣）

const GOOGLE_AUTH = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_JWKS = "https://www.googleapis.com/oauth2/v3/certs";
const GOOGLE_ISS = ["https://accounts.google.com", "accounts.google.com"];
const DAY = 86400;
const SESSION_SEC = 400 * DAY;                          // 登入狀態留 400 天（瀏覽器 cookie 的上限）；有在用就會自動延長
const RENEW_AFTER_SEC = 30 * DAY;
const AUTH_SEC = 600;                                   // 按下登入到 Google 送回來，最多 10 分鐘

import { pushApi, pushTo, pushLogout } from "./push.js";

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const p = url.pathname;
    if (p === "/api/version") return json({ id: env.CF_VERSION_METADATA?.id || null });
    if (p === "/api/me") return me(request, env);
    if (p === "/api/auth/start") return authStart(request, env, url);
    if (p === "/api/auth/callback") return authCallback(request, env);
    if (p === "/api/auth/logout") return authLogout(request, env, url);
    if (p === "/api/progress") return progress(request, env, url);
    if (p === "/api/friends") return friendsApi(request, env, url, ctx);
    if (p === "/api/push") return push(request, env, url);
    if (p === "/api/admin/users") return adminUsers(request, env);
    if (p.startsWith("/api/")) return json({ error: "not_found" }, 404);
    return env.ASSETS.fetch(request);
  },
};

/* ---------- 登入 ---------- */

async function me(request, env) {
  const s = await session(request, env);
  const headers = {};
  // 有在用就延長：離上次延長超過 30 天，登入狀態和 cookie 都重新算 400 天
  const renew = s && s.exp - nowSec() < SESSION_SEC - RENEW_AFTER_SEC;
  // 裝置類型（手機／平板／電腦，給使用者統計用）：2026-12-13 以前登入的裝置沒記，下次打開網頁時補上；換了瀏覽器的也跟著改
  const dt = s ? devType(request) : "";
  if (renew) s.exp = nowSec() + SESSION_SEC;
  if (s && (renew || s.dt !== dt)) {
    await put(env, s.key, { sub: s.sub, uid: s.uid, name: s.name, email: s.email, exp: s.exp, dt });
    if (renew) headers["Set-Cookie"] = cookie("sid", s.sid, { maxAge: SESSION_SEC });
  }
  return json({ login: !!env.GOOGLE_CLIENT_ID, user: s ? { id: s.uid, name: s.name, email: s.email } : null, admin: await isAdmin(env, s) }, 200, headers);
}

/* ---------- 使用者統計（2026-12-13 使用者要的「跟 ENG 一樣」，只有管理者看得到） ----------
   管理者：wrangler.toml 的 ADMIN_EMAIL_HASHES（跟 eng-study 同一份，所以前綴也是 eng-study-admin:），逗號分開，每個是 SHA-256("eng-study-admin:" + 小寫 email)。
   放雜湊不放 email，因為這個 repo 是公開的。 */
async function isAdmin(env, s) {
  if (!s || !s.email || !env.ADMIN_EMAIL_HASHES) return false;
  const h = await sha256hex("eng-study-admin:" + s.email.trim().toLowerCase());
  return String(env.ADMIN_EMAIL_HASHES).split(",").map((x) => x.trim().toLowerCase()).includes(h);
}
// 從 User-Agent 猜裝置類型。iPad 的 Safari 預設自稱 Mac，會算成電腦
const DEV_TYPES = ["手機", "平板", "電腦"];
function devType(request) {
  const ua = request.headers.get("User-Agent") || "";
  if (/iPad|Tablet|PlayBook|Silk|Kindle/i.test(ua) || (/Android/i.test(ua) && !/Mobile/i.test(ua))) return "平板";
  if (/Mobi|iPhone|iPod|Android|Windows Phone/i.test(ua)) return "手機";
  return "電腦";
}
async function adminUsers(request, env) {
  if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405, { Allow: "GET" });
  const s = await session(request, env);
  if (!s) return json({ error: "login_required" }, 401);
  if (!(await isAdmin(env, s))) return json({ error: "forbidden" }, 403);
  const rows = (await env.DB.prepare(
    `SELECT id, updated_at,
       json_extract(data, '$.profile.email') AS email,
       json_extract(data, '$.profile.name') AS name,
       json_extract(data, '$.nick.v') AS nick,
       (SELECT COUNT(*) FROM json_each(data, '$.fsrs') WHERE json_array_length(value) = 3) AS kana,
       (SELECT COUNT(*) FROM json_each(data, '$.vfsrs') WHERE json_array_length(value) = 3) AS words
     FROM progress WHERE id LIKE 'u:%' ORDER BY updated_at DESC`).all()).results || [];
  // 每個帳號現在登入的是哪幾種裝置（沒過期的登入狀態）：手機、平板、電腦，重複的只寫一次（使用者 2026-12-13 指定只顯示類型、不算台數）
  const dev = {};
  const ss = (await env.DB.prepare(
    `SELECT DISTINCT json_extract(data, '$.sub') AS sub, json_extract(data, '$.dt') AS dt FROM progress
     WHERE id LIKE 's:%' AND json_extract(data, '$.exp') > ?1`).bind(nowSec()).all()).results || [];
  // 還沒記類型的裝置（2026-12-13 以前登入、之後還沒打開過網頁）不列出來（使用者 2026-12-13：「不明就不用寫了」）
  for (const r of ss) if (DEV_TYPES.includes(r.dt)) (dev[r.sub] = dev[r.sub] || new Set()).add(r.dt);
  const devList = (set) => set ? DEV_TYPES.filter((t) => set.has(t)) : [];
  const now = Date.now();
  const users = rows.map((r) => ({
    name: str(r.nick, 20) || str(r.name, 80), email: str(r.email, 254), last: Number(r.updated_at) || 0,
    kana: Number(r.kana) || 0, words: Number(r.words) || 0, devices: devList(dev[String(r.id).slice(USER.length)]),
  }));
  const since = (d) => users.filter((u) => now - u.last <= d * DAY * 1000).length;
  return json({ total: users.length, active7: since(7), active30: since(30), users }, 200, { "Cache-Control": "no-store" });
}

/* ---------- 朋友圈（2026-12-13 使用者要的）：加朋友、把題目發給朋友答 ----------
   資料表見 migrations/0002_friends.sql。第一次用到時這裡也會 CREATE TABLE IF NOT EXISTS，沒跑 migration 也能用。
   加朋友（使用者 2026-12-13 指定用 Gmail 帳號）：輸入對方登入用的 email → 對方收到邀請，按「接受」才變成朋友
   （不用接受的話，任何知道 email 的人都能把人加進來、一直發題目）。對方要先在這個網站登入過一次才找得到。
   兩個人互相邀請＝直接變成朋友。
   題目（jplt 版，使用者 2026-12-13 要跟 eng-study 一樣）：
     假名 {k: 假名（平假名寫法）, sc: "h"／"k"（平／片假名）, m: card／en／listen（日→英／英→日／聽音）, ch: 四個假名選項（照送出時的順序）}
     JLPT 單詞 {v: "寫法|讀音", m: word／zh（日→中／中→日）, ch: 四個「寫法|讀音」選項}
   答案的鍵：假名是 k，單詞是 v；pick 跟它一樣就算答對。 */
const FRIEND_MAX = 200, PENDING_MAX = 100, ASK_KEEP = 3, FRIEND_PTS = 100, SEND_MAX = 50, REQ_MAX = 50;
const FRIEND_SQL = [
  "CREATE TABLE IF NOT EXISTS people (uid TEXT PRIMARY KEY, email TEXT NOT NULL, name TEXT NOT NULL, updated_at INTEGER NOT NULL)",
  "CREATE INDEX IF NOT EXISTS people_email ON people (email)",
  "CREATE TABLE IF NOT EXISTS friends (a TEXT NOT NULL, b TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (a, b))",
  "CREATE TABLE IF NOT EXISTS friend_requests (a TEXT NOT NULL, b TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (a, b))",
  "CREATE INDEX IF NOT EXISTS friend_requests_b ON friend_requests (b)",
  "CREATE TABLE IF NOT EXISTS asks (id INTEGER PRIMARY KEY AUTOINCREMENT, from_uid TEXT NOT NULL, to_uid TEXT NOT NULL, item TEXT NOT NULL, created_at INTEGER NOT NULL, answered_at INTEGER, ok INTEGER, pick TEXT)",
  "CREATE INDEX IF NOT EXISTS asks_to ON asks (to_uid, answered_at)",
  "CREATE INDEX IF NOT EXISTS asks_from ON asks (from_uid, created_at)",
];
let friendTables = false;
async function ensureFriendTables(env) {
  if (friendTables) return;
  await env.DB.batch(FRIEND_SQL.map((q) => env.DB.prepare(q)));
  friendTables = true;
}
// 一個帳號在朋友圈的那一列：從帳號紀錄（progress 的 u:<sub>）拿 email 和名字（自己設定的名字優先），沒有就建、改了就更新
async function person(env, sub) {
  const u = await env.DB.prepare(
    "SELECT json_extract(data, '$.profile.email') AS email, json_extract(data, '$.profile.name') AS name, json_extract(data, '$.nick.v') AS nick FROM progress WHERE id = ?1"
  ).bind(USER + sub).first();
  if (!u) return null;
  const uid = await uidOf(sub), email = str(u.email, 254).trim().toLowerCase();
  const name = (str(u.nick, 20).trim() || str(u.name, 80) || email.split("@")[0] || "朋友").slice(0, 40);
  const row = await env.DB.prepare("SELECT email, name FROM people WHERE uid = ?1").bind(uid).first();
  if (!row || row.email !== email || row.name !== name) {
    await env.DB.prepare("INSERT INTO people (uid, email, name, updated_at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(uid) DO UPDATE SET email = ?2, name = ?3, updated_at = ?4")
      .bind(uid, email, name, Date.now()).run();
  }
  return { uid, email, name };
}
// email → 那個帳號（要在這個網站登入過）。Gmail 的點和大小寫不影響：a.b@gmail.com＝ab@gmail.com
function normEmail(e) {
  let [u, d] = String(e || "").trim().toLowerCase().split("@");
  if (!u || !d) return "";
  if (d === "googlemail.com") d = "gmail.com";
  if (d === "gmail.com") u = u.split("+")[0].replace(/\./g, "");
  return u + "@" + d;
}
async function findByEmail(env, email) {
  const want = normEmail(email);
  if (!want) return null;
  const [u, d] = want.split("@");
  const like = d === "gmail.com" ? "%@%gmail.com" : "%@" + d;
  const rows = (await env.DB.prepare(
    "SELECT id, json_extract(data, '$.profile.email') AS email FROM progress WHERE id LIKE 'u:%' AND lower(json_extract(data, '$.profile.email')) LIKE ?1"
  ).bind(like).all()).results || [];
  const hit = rows.find((r) => normEmail(r.email) === want);
  return hit ? person(env, String(hit.id).slice(USER.length)) : null;
}
// 暱稱 → 那個帳號（自己設的暱稱；沒設就用 Google 名字，和畫面上顯示的一樣；不分大小寫）。同名的不只一個就回 "many"，請對方改用 Gmail
async function findByNick(env, nick) {
  const want = String(nick || "").trim().toLowerCase();
  if (!want) return null;
  const rows = (await env.DB.prepare(
    "SELECT id FROM progress WHERE id LIKE 'u:%' AND lower(trim(coalesce(nullif(trim(json_extract(data, '$.nick.v')), ''), json_extract(data, '$.profile.name')))) = ?1 LIMIT 2"
  ).bind(want).all()).results || [];
  if (rows.length > 1) return "many";
  return rows.length ? person(env, String(rows[0].id).slice(USER.length)) : null;
}
function cleanItem(x) {
  if (!x || typeof x !== "object") return null;
  const four = (ch, ok, ans) => Array.isArray(ch) && ch.length === 4 && ch.every((k) => typeof k === "string" && ok.test(k)) && new Set(ch).size === 4 && ch.includes(ans);
  if (typeof x.k === "string") {
    if (!KANA_KEY.test(x.k) || !["card", "en", "listen"].includes(x.m) || !four(x.ch, KANA_KEY, x.k)) return null;
    return { k: x.k, sc: x.sc === "k" ? "k" : "h", m: x.m, ch: x.ch.slice() };
  }
  if (typeof x.v === "string") {
    if (!VOCAB_KEY.test(x.v) || !["word", "zh"].includes(x.m) || !four(x.ch, VOCAB_KEY, x.v)) return null;
    return { v: x.v, m: x.m, ch: x.ch.slice() };
  }
  return null;
}
function parseItem(t) { try { return JSON.parse(t); } catch { return null; } }
async function friendsApi(request, env, url, ctx) {
  // 推播（src/push.js）：背景送，不拖慢回應
  const notify = (uids, msg) => { const t = pushTo(env, uids, msg); if (ctx && ctx.waitUntil) ctx.waitUntil(t); };
  if (request.method !== "GET" && request.method !== "POST") return json({ error: "method_not_allowed" }, 405, { Allow: "GET, POST" });
  if (request.method === "POST" && !sameOrigin(request, url)) return json({ error: "forbidden" }, 403);
  const s = await session(request, env);
  if (!s) return json({ error: "signed_out" }, 401);
  await ensureFriendTables(env);
  const self = await person(env, s.sub);
  if (!self) return json({ error: "signed_out" }, 401);
  if (request.method === "GET") return json(await friendsView(env, self));

  const text = await request.text();
  if (text.length > 8192) return json({ error: "too_large" }, 413);
  let body;
  try { body = JSON.parse(text); } catch { return json({ error: "bad_json" }, 400); }
  if (!body || typeof body !== "object") return json({ error: "bad_json" }, 400);
  const now = Date.now();

  const isFriend = async (id) => !!(await env.DB.prepare("SELECT 1 FROM friends WHERE a = ?1 AND b = ?2").bind(self.uid, id).first());
  const makeFriends = (id) => env.DB.batch([
    env.DB.prepare("INSERT INTO friends (a, b, created_at) VALUES (?1, ?2, ?3) ON CONFLICT DO NOTHING").bind(self.uid, id, now),
    env.DB.prepare("INSERT INTO friends (a, b, created_at) VALUES (?1, ?2, ?3) ON CONFLICT DO NOTHING").bind(id, self.uid, now),
    env.DB.prepare("DELETE FROM friend_requests WHERE (a = ?1 AND b = ?2) OR (a = ?2 AND b = ?1)").bind(self.uid, id),
  ]);
  if (body.op === "add") {                                 // 用 email 或暱稱邀請
    const q = str(body.email, 254).trim();
    const p = q.includes("@") ? await findByEmail(env, q) : await findByNick(env, q.slice(0, 20));
    if (p === "many") return json({ error: "many" }, 409);
    if (!p) return json({ error: "no_such_user" }, 404);
    if (p.uid === self.uid) return json({ error: "self" }, 400);
    if (await isFriend(p.uid)) return json({ ...(await friendsView(env, self)), already: { id: p.uid, name: p.name } });
    const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM friends WHERE a = ?1").bind(self.uid).first();
    if (n && n.n >= FRIEND_MAX) return json({ error: "too_many" }, 400);
    // 對方也邀請過我：直接變成朋友
    if (await env.DB.prepare("SELECT 1 FROM friend_requests WHERE a = ?1 AND b = ?2").bind(p.uid, self.uid).first()) {
      await makeFriends(p.uid);
      return json({ ...(await friendsView(env, self)), added: { id: p.uid, name: p.name } });
    }
    const r = await env.DB.prepare("SELECT COUNT(*) AS n FROM friend_requests WHERE b = ?1").bind(p.uid).first();
    if (r && r.n >= REQ_MAX) return json({ error: "too_many" }, 400);
    const had = await env.DB.prepare("SELECT 1 FROM friend_requests WHERE a = ?1 AND b = ?2").bind(self.uid, p.uid).first();
    await env.DB.prepare("INSERT INTO friend_requests (a, b, created_at) VALUES (?1, ?2, ?3) ON CONFLICT DO NOTHING").bind(self.uid, p.uid, now).run();
    if (!had) notify([p.uid], { title: self.name, body: "邀請你當朋友", tag: "fr-req" });
    return json({ ...(await friendsView(env, self)), invited: { id: p.uid, name: p.name } });
  }
  if (body.op === "accept") {
    const id = str(body.id, 64);
    if (!(await env.DB.prepare("SELECT 1 FROM friend_requests WHERE a = ?1 AND b = ?2").bind(id, self.uid).first())) return json(await friendsView(env, self));
    await makeFriends(id);
    return json(await friendsView(env, self));
  }
  if (body.op === "decline" || body.op === "cancel") {     // 拒絕別人的邀請／取消自己送出的邀請
    const id = str(body.id, 64);
    await env.DB.prepare("DELETE FROM friend_requests WHERE (a = ?1 AND b = ?2) OR (a = ?2 AND b = ?1)").bind(self.uid, id).run();
    return json(await friendsView(env, self));
  }
  if (body.op === "remove") {
    const id = str(body.id, 64);
    await env.DB.batch([
      env.DB.prepare("DELETE FROM friends WHERE (a = ?1 AND b = ?2) OR (a = ?2 AND b = ?1)").bind(self.uid, id),
      // 還沒答的題目一起拿掉（已經答過的留著，送出的人還看得到結果）
      env.DB.prepare("DELETE FROM asks WHERE answered_at IS NULL AND ((from_uid = ?1 AND to_uid = ?2) OR (from_uid = ?2 AND to_uid = ?1))").bind(self.uid, id),
    ]);
    return json(await friendsView(env, self));
  }
  if (body.op === "send") {
    const item = cleanItem(body.item);
    if (!item) return json({ error: "bad_item" }, 400);
    const to = [...new Set((Array.isArray(body.to) ? body.to : []).map((x) => str(x, 64)).filter(Boolean))].slice(0, SEND_MAX);
    if (!to.length) return json({ error: "no_friend" }, 400);
    const mine = new Set(((await env.DB.prepare("SELECT b FROM friends WHERE a = ?1").bind(self.uid).all()).results || []).map((r) => r.b));
    const ok = to.filter((id) => mine.has(id));
    if (!ok.length) return json({ error: "no_friend" }, 400);
    const it = JSON.stringify(item), stmts = [];
    let sentTo = 0;
    const pushed = [];
    for (const id of ok) {
      const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM asks WHERE to_uid = ?1 AND answered_at IS NULL").bind(id).first();
      if (n && n.n >= PENDING_MAX) continue;                // 對方累積太多還沒答的：這次不送給他
      stmts.push(env.DB.prepare("INSERT INTO asks (from_uid, to_uid, item, created_at) VALUES (?1, ?2, ?3, ?4)").bind(self.uid, id, it, now));
      sentTo++;
      pushed.push(id);
      // 同一個人發給同一個朋友、還沒答的最多 ASK_KEEP 題：新的蓋掉最舊的（使用者 2026-12-13 指定）
      stmts.push(env.DB.prepare(`DELETE FROM asks WHERE from_uid = ?1 AND to_uid = ?2 AND answered_at IS NULL AND id NOT IN
        (SELECT id FROM asks WHERE from_uid = ?1 AND to_uid = ?2 AND answered_at IS NULL ORDER BY id DESC LIMIT ?3)`).bind(self.uid, id, ASK_KEEP));
      // 答過的舊題：畫面只列每個朋友最新 ASK_KEEP 題，更舊的沒有人看得到了，順手清掉
      stmts.push(env.DB.prepare(`DELETE FROM asks WHERE from_uid = ?1 AND to_uid = ?2 AND answered_at IS NOT NULL AND id NOT IN
        (SELECT id FROM asks WHERE from_uid = ?1 AND to_uid = ?2 ORDER BY id DESC LIMIT ?3)`).bind(self.uid, id, ASK_KEEP));
    }
    if (stmts.length) await env.DB.batch(stmts);
    notify(pushed, { title: self.name, body: "傳了一題給你", tag: "fr-ask" });
    return json({ ...(await friendsView(env, self)), sentTo });
  }
  if (body.op === "answer") {
    const id = Number(body.id);
    if (!Number.isInteger(id)) return json({ error: "bad_id" }, 400);
    const a = await env.DB.prepare("SELECT item FROM asks WHERE id = ?1 AND to_uid = ?2 AND answered_at IS NULL").bind(id, self.uid).first();
    if (!a) return json(await friendsView(env, self));      // 答過了（另一台裝置）或對方移除了朋友：當成成功
    const item = parseItem(a.item) || {};
    const pick = str(body.pick, 64);
    const right = pick === (item.k || item.v);            // 伺服器自己對答案
    await env.DB.prepare("UPDATE asks SET answered_at = ?3, ok = ?4, pick = ?5 WHERE id = ?1 AND to_uid = ?2 AND answered_at IS NULL")
      .bind(id, self.uid, now, right ? 1 : 0, pick).run();
    // scored：這次才答、而且答對 → 網頁加 FRIEND_PTS 分（使用者 2026-12-13 指定一題 100 分）。另一台裝置答過的上面就回了，不會重複加
    return json({ ...(await friendsView(env, self)), scored: right ? FRIEND_PTS : 0 });
  }
  if (body.op === "drop") {                                // 刪掉一題：自己送出的（對方還沒答就等於收回），或自己收到不想答的（使用者 2026-12-13：往左滑刪除）
    const id = Number(body.id);
    if (!Number.isInteger(id)) return json({ error: "bad_id" }, 400);
    await env.DB.prepare("DELETE FROM asks WHERE id = ?1 AND (from_uid = ?2 OR (to_uid = ?2 AND answered_at IS NULL))").bind(id, self.uid).run();
    return json(await friendsView(env, self));
  }
  return json({ error: "bad_op" }, 400);
}
async function friendsView(env, self) {
  const [f, rin, rout, inbox, sent, got] = await env.DB.batch([
    env.DB.prepare("SELECT p.uid AS id, p.name, p.email FROM friends f JOIN people p ON p.uid = f.b WHERE f.a = ?1 ORDER BY f.created_at").bind(self.uid),
    env.DB.prepare("SELECT p.uid AS id, p.name, p.email FROM friend_requests r JOIN people p ON p.uid = r.a WHERE r.b = ?1 ORDER BY r.created_at").bind(self.uid),
    env.DB.prepare("SELECT p.uid AS id, p.name, p.email FROM friend_requests r JOIN people p ON p.uid = r.b WHERE r.a = ?1 ORDER BY r.created_at").bind(self.uid),
    env.DB.prepare(`SELECT a.id, a.from_uid, p.name, a.item, a.created_at FROM asks a LEFT JOIN people p ON p.uid = a.from_uid
                    WHERE a.to_uid = ?1 AND a.answered_at IS NULL ORDER BY a.created_at, a.id LIMIT ?2`).bind(self.uid, PENDING_MAX),
    // 送出的題目：每個朋友只留最新 ASK_KEEP 題（答過的也算），新的取代舊的（使用者 2026-12-13）
    env.DB.prepare(`SELECT a.id, a.to_uid, p.name, a.item, a.created_at, a.answered_at, a.ok, a.pick FROM
                      (SELECT *, ROW_NUMBER() OVER (PARTITION BY to_uid ORDER BY id DESC) AS rn FROM asks WHERE from_uid = ?1) a
                    LEFT JOIN people p ON p.uid = a.to_uid
                    WHERE a.rn <= ?2 ORDER BY a.created_at DESC, a.id DESC LIMIT 60`).bind(self.uid, ASK_KEEP),
    // 收到、已經答過的題目：每個朋友只留最新 ASK_KEEP 題，讓答題的人也看得到自己答對答錯（使用者 2026-12-13）
    env.DB.prepare(`SELECT a.id, a.from_uid, p.name, a.item, a.created_at, a.answered_at, a.ok, a.pick FROM
                      (SELECT *, ROW_NUMBER() OVER (PARTITION BY from_uid ORDER BY answered_at DESC, id DESC) AS rn FROM asks WHERE to_uid = ?1 AND answered_at IS NOT NULL) a
                    LEFT JOIN people p ON p.uid = a.from_uid
                    WHERE a.rn <= ?2 ORDER BY a.answered_at DESC, a.id DESC LIMIT 60`).bind(self.uid, ASK_KEEP),
  ]);
  return {
    email: self.email, name: self.name,
    friends: (f.results || []).map((r) => ({ id: r.id, name: r.name })),
    requests: (rin.results || []).map((r) => ({ id: r.id, name: r.name })),   // 別人邀請我、我還沒接受的
    invites: (rout.results || []).map((r) => ({ id: r.id, name: r.name })),    // 我邀請別人、對方還沒接受的（不給 email：用暱稱邀請的人不該看到對方的 email）
    inbox: (inbox.results || []).map((r) => ({ id: r.id, from: r.from_uid, name: r.name || "朋友", item: parseItem(r.item), t: r.created_at })).filter((r) => r.item),
    got: (got.results || []).map((r) => ({
      id: r.id, from: r.from_uid, name: r.name || "朋友", item: parseItem(r.item), t: r.created_at,
      at: r.answered_at || 0, ok: !!r.ok, pick: r.pick || "",
    })).filter((r) => r.item),
    sent: (sent.results || []).map((r) => ({
      id: r.id, to: r.to_uid, name: r.name || "朋友", item: parseItem(r.item), t: r.created_at,
      at: r.answered_at || 0, ok: r.answered_at ? !!r.ok : null, pick: r.pick || "",
    })).filter((r) => r.item),
  };
}

/* ---------- 推播通知（見 src/push.js，跟 eng-study 一樣） ---------- */
async function push(request, env, url) {
  if (request.method !== "GET" && request.method !== "POST") return json({ error: "method_not_allowed" }, 405, { Allow: "GET, POST" });
  if (request.method === "POST" && !sameOrigin(request, url)) return json({ error: "forbidden" }, 403);
  const s = await session(request, env);
  if (!s) return json({ error: "signed_out" }, 401);
  const r = await pushApi(request, env, s, await uidOf(s.sub));
  return r.error ? json({ error: r.error }, r.status || 400) : json(r);
}

function authStart(request, env, url) {
  if (!env.GOOGLE_CLIENT_ID) return json({ error: "login_not_configured" }, 503);
  const state = randomId(16), nonce = randomId(16);
  const q = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID,
    redirect_uri: url.origin + "/api/auth/callback",
    response_type: "id_token",
    response_mode: "form_post",
    scope: "openid email profile",
    state,
    nonce,
    prompt: "select_account",                           // 每次都讓人選帳號：同一台電腦兩個人輪流用時才換得了人
  });
  // Google 是從它的網域 POST 回來的（跨站），所以這顆 cookie 要 SameSite=None 才會一起送回來
  return new Response(null, {
    status: 302,
    headers: {
      Location: GOOGLE_AUTH + "?" + q,
      "Set-Cookie": cookie("auth", state + "." + nonce, { maxAge: AUTH_SEC, sameSite: "None", path: "/api/auth" }),
      "Cache-Control": "no-store",
    },
  });
}

async function authCallback(request, env) {
  const fail = (why) => redirect("/?login=" + why, [cookie("auth", "", { maxAge: 0, sameSite: "None", path: "/api/auth" })]);
  if (request.method !== "POST" || !env.GOOGLE_CLIENT_ID) return fail("failed");
  const text = await request.text();
  if (text.length > 16384) return fail("failed");
  const form = new URLSearchParams(text);
  if (form.get("error")) return fail("cancelled");      // 在 Google 那邊按了取消
  const [state, nonce] = (cookies(request).auth || "").split(".");
  if (!state || !nonce || form.get("state") !== state) return fail("failed");
  let claims = null;
  try { claims = await verifyIdToken(form.get("id_token"), env.GOOGLE_CLIENT_ID, nonce); } catch { claims = null; }
  if (!claims) return fail("failed");

  const profile = { email: str(claims.email, 254), name: str(claims.name, 80) || str(claims.email, 254).split("@")[0] };
  const key = USER + claims.sub;
  for (let attempt = 0; attempt < 5; attempt++) {           // 新帳號建一列；名字或 email 改了才改，其他不動
    const found = await env.DB.prepare("SELECT data, updated_at FROM progress WHERE id = ?1").bind(key).first();
    let row = null;
    if (found) { try { row = JSON.parse(found.data); } catch { row = null; } }
    if (row && JSON.stringify(row.profile) === JSON.stringify(profile)) break;
    const rev = Math.max(Date.now(), (found ? Number(found.updated_at) || 0 : 0) + 1);
    if (await writeIfUnchanged(env, key, found, { profile, ...storedUser(row) }, rev)) break;
  }

  const sid = randomId(32);
  await put(env, SESSION + (await sha256hex(sid)), {
    sub: claims.sub, uid: await uidOf(claims.sub), name: profile.name, email: profile.email, exp: nowSec() + SESSION_SEC,
    dt: devType(request),
  });
  return redirect("/", [
    cookie("sid", sid, { maxAge: SESSION_SEC }),
    cookie("auth", "", { maxAge: 0, sameSite: "None", path: "/api/auth" }),
  ]);
}

async function authLogout(request, env, url) {
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405, { Allow: "POST" });
  if (!sameOrigin(request, url)) return json({ error: "forbidden" }, 403);
  const sid = cookies(request).sid;
  if (sid) {
    const key = SESSION + (await sha256hex(sid));
    await env.DB.prepare("DELETE FROM progress WHERE id = ?1").bind(key).run();
    await pushLogout(env, key);                            // 登出的裝置不再收這個帳號的推播
  }
  return json({ ok: true }, 200, { "Set-Cookie": cookie("sid", "", { maxAge: 0 }) });
}

// 這個請求是誰送的：cookie 裡的登入代碼 → D1 裡那一列。沒登入、過期或格式不對都回 null
async function session(request, env) {
  const sid = cookies(request).sid;
  if (!sid || !/^[A-Za-z0-9_-]{20,100}$/.test(sid)) return null;
  const key = SESSION + (await sha256hex(sid));
  const s = await get(env, key);
  if (!s || typeof s.sub !== "string" || !(s.exp > nowSec())) return null;
  return { key, sid, sub: s.sub, uid: str(s.uid, 64), name: str(s.name, 80), email: str(s.email, 254), exp: s.exp, dt: str(s.dt, 8) };
}

// Google 的 id_token（JWT）：驗簽章，再核對是不是發給我們的、有沒有過期、是不是這次登入要的那一張
let jwks = { keys: null, exp: 0 };
async function googleKeys(force) {
  const now = Date.now();
  if (!force && jwks.keys && now < jwks.exp) return jwks.keys;
  const res = await fetch(GOOGLE_JWKS);
  if (!res.ok) throw new Error("jwks " + res.status);
  const body = await res.json();
  const m = /max-age=(\d+)/.exec(res.headers.get("Cache-Control") || "");
  jwks = { keys: Array.isArray(body.keys) ? body.keys : [], exp: now + Math.min(m ? Number(m[1]) : 3600, DAY) * 1000 };
  return jwks.keys;
}

async function verifyIdToken(token, clientId, nonce) {
  const parts = String(token || "").split(".");
  if (parts.length !== 3) return null;
  let header, claims;
  try {
    header = JSON.parse(new TextDecoder().decode(b64url(parts[0])));
    claims = JSON.parse(new TextDecoder().decode(b64url(parts[1])));
  } catch { return null; }
  if (!header || header.alg !== "RS256" || typeof header.kid !== "string" || !claims) return null;
  let jwk = (await googleKeys(false)).find((k) => k.kid === header.kid);
  if (!jwk) jwk = (await googleKeys(true)).find((k) => k.kid === header.kid);   // Google 換金鑰了：重抓一次
  if (!jwk || jwk.kty !== "RSA") return null;
  const key = await crypto.subtle.importKey(
    "jwk", { kty: "RSA", n: jwk.n, e: jwk.e, alg: "RS256", ext: true },
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]
  );
  const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64url(parts[2]), new TextEncoder().encode(parts[0] + "." + parts[1]));
  if (!ok) return null;
  const now = nowSec();
  if (!GOOGLE_ISS.includes(claims.iss) || claims.aud !== clientId) return null;
  if (!(claims.exp > now - 60) || !(claims.iat < now + 300)) return null;       // 容許一點時鐘誤差
  if (!nonce || claims.nonce !== nonce) return null;
  if (typeof claims.sub !== "string" || !/^[A-Za-z0-9_-]{1,255}$/.test(claims.sub)) return null;
  return claims;
}

/* ---------- 紀錄 ---------- */

async function progress(request, env, url) {
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405, { Allow: "POST" });
  // 只收自己網頁送來的請求（擋掉別的網站在瀏覽器裡偷送）
  if (!sameOrigin(request, url)) return json({ error: "forbidden" }, 403);
  const s = await session(request, env);
  if (!s) return json({ error: "signed_out" }, 401);

  const text = await request.text();
  if (text.length > MAX_BODY) return json({ error: "too_large" }, 413);
  let body;
  try { body = JSON.parse(text); } catch { return json({ error: "bad_json" }, 400); }
  if (!body || typeof body !== "object") return json({ error: "bad_json" }, 400);
  const key = USER + s.sub;

  // 開著的網頁每分鐘問一次「別台裝置有沒有改過」：只讀版本號，沒變就回一句話
  const hasData = !!body.lrNew || Number.isInteger(body.pts) && body.pts > 0 || ["marks", "fsrs", "vfsrs", "vmarks", "prefs", "stats", "nick"].some((k) => body[k] && typeof body[k] === "object" && Object.keys(body[k]).length);
  if (body.pull && !hasData && Number(body.since) > 0) {
    const v = await env.DB.prepare("SELECT updated_at FROM progress WHERE id = ?1").bind(key).first();
    if (v && Number(v.updated_at) === Number(body.since)) return json({ ok: true, same: true, rev: Number(v.updated_at) });
  }

  const incoming = cleanUser(body);
  // 讀出來、合併、寫回去。寫的時候確認這中間沒有別的請求（例如另一台裝置）先寫過；有的話重讀、重新合併，不然會蓋掉它
  for (let attempt = 0; attempt < 5; attempt++) {
    const found = await env.DB.prepare("SELECT data, updated_at FROM progress WHERE id = ?1").bind(key).first();
    let row = null;
    if (found) { try { row = JSON.parse(found.data); } catch { row = null; } }
    const merged = storedUser(row);
    const changed = mergeInto(merged, incoming);
    // rev＝這份紀錄的版本（最後寫入的時間，一定比上一版大）
    const prev = found ? Number(found.updated_at) || 0 : 0;
    let rev = prev;
    if (!row || changed) {
      rev = Math.max(Date.now(), prev + 1);
      const profile = (row && row.profile) || { email: s.email, name: s.name };
      if (!(await writeIfUnchanged(env, key, found, { profile, ...merged }, rev))) continue;
    }
    if (body.pull) {
      // 網頁手上的版本（since）就是這次寫入前的版本：除了它自己剛送來的，沒有別的裝置改過，不用回整份
      if (found && Number(body.since) === prev) return json({ ok: true, same: true, rev });
      merged.rev = rev;
      return json(merged);
    }
    return json({ ok: true, rev, prev });
  }
  return json({ error: "busy" }, 503);                 // 一直被別的請求搶先：網頁會留著這些修改，下次再送
}

// 寫回帳號的紀錄，但只在它還是剛剛讀到的那一版時才寫（found＝剛剛讀到的那一列，null＝當時還沒有）。回傳有沒有寫成
async function writeIfUnchanged(env, key, found, data, rev) {
  const text = JSON.stringify(data);
  const r = found
    ? await env.DB.prepare("UPDATE progress SET data = ?2, updated_at = ?3 WHERE id = ?1 AND updated_at = ?4").bind(key, text, rev, found.updated_at).run()
    : await env.DB.prepare("INSERT INTO progress (id, data, updated_at) VALUES (?1, ?2, ?3) ON CONFLICT(id) DO NOTHING").bind(key, text, rev).run();
  return !!(r && r.meta && r.meta.changes > 0);
}

// D1 裡存的紀錄：都是這支程式清理過、合併過才寫進去的，只確定每一塊都在
function storedUser(row) {
  const out = emptyUser();
  if (!row || typeof row !== "object") return out;
  const obj = (x) => x && typeof x === "object" && !Array.isArray(x);
  if (obj(row.marks)) out.marks = row.marks;
  if (obj(row.stats) && obj(row.stats.d)) out.stats = { e: resetTime(row.stats.e), d: row.stats.d, ws: Array.isArray(row.stats.ws) ? row.stats.ws : [], ke: cleanKe(row.stats.ke) };
  if (obj(row.nick)) out.nick = row.nick;
  if (obj(row.fsrs)) out.fsrs = row.fsrs;
  if (obj(row.vfsrs)) out.vfsrs = row.vfsrs;
  if (obj(row.vmarks)) out.vmarks = row.vmarks;
  if (obj(row.prefs)) out.prefs = row.prefs;
  if (obj(row.pts)) out.pts = row.pts;
  out.ptsE = resetTime(row.ptsE);
  out.lr = resetTime(row.lr);
  return out;
}

function emptyUser() {
  return { marks: {}, fsrs: {}, vfsrs: {}, vmarks: {}, prefs: null, stats: null, nick: null, pts: {}, ptsE: 0, lr: 0 };
}

// 時間（毫秒）：不是正整數就當 0，也不收離現在太遠的未來
function stamp(x) {
  const n = Math.floor(Number(x));
  return Number.isFinite(n) && n > 0 ? Math.min(n, Date.now() + 2 * DAY * 1000) : 0;
}

// 「歸零」的時間：比帳號裡的新就把帳號裡的清掉，所以原樣收下（只擋掉不合理的數字），
// 不能像 stamp 那樣壓在「現在＋兩天」以內，不然時鐘快的裝置每次同步都會清一次（eng-study 2026-12-08 踩過）
function resetTime(x) {
  const n = Math.floor(Number(x));
  return Number.isFinite(n) && n > 0 && n < 1e15 ? n : 0;
}

const KINDS = ["h", "t", "n"];                           // 平假名／片假名／單詞：三種各自統計
function cleanKe(o) {
  const out = { h: 0, t: 0, n: 0 };
  if (o && typeof o === "object") for (const x of KINDS) out[x] = resetTime(o[x]);
  return out;
}
function keyKind(k) { return k.includes("|") ? "n" : /[ァ-ヶ]/.test(k) ? "t" : "h"; }
const LV_KEYS = ["n5", "n4", "n3", "n2", "n1", "hs", "hd", "hp", "hy", "ts", "td", "tp", "ty"];   // 單詞五級＋假名四種（s 清音、d 濁音、p 半濁音、y 拗音；h 平假名、t 片假名）
// 各級正確率：只留 n5～n1 的 {r, w}；都是 0 就不存
function cleanLv(o) {
  if (!o || typeof o !== "object") return null;
  const out = {};
  for (const k of LV_KEYS) {
    const x = o[k];
    if (!x || typeof x !== "object") continue;
    const r = count(x.r), w = count(x.w);
    if (r || w) out[k] = { r, w };
  }
  return Object.keys(out).length ? out : null;
}
function maxLv(a, b) {
  if (!a) return b || null;
  if (!b) return a;
  const out = {};
  for (const k of LV_KEYS) {
    const r = Math.max(a[k]?.r || 0, b[k]?.r || 0), w = Math.max(a[k]?.w || 0, b[k]?.w || 0);
    if (r || w) out[k] = { r, w };
  }
  return out;
}
function count(x) {
  const n = Math.floor(Number(x));
  return Number.isFinite(n) && n > 0 ? Math.min(n, MAX_COUNT) : 0;
}

// FSRS 的一格：[S, D, 上次作答時間（秒）] 或多一格到期日（起始狀態）。格式或範圍不對就回 null
function cleanFsrs(x) {
  if (!Array.isArray(x) || (x.length !== 3 && x.length !== 4)) return null;
  if (!x.every((v) => typeof v === "number" && Number.isFinite(v))) return null;
  const [s, d, t, due] = x;
  if (!(s >= S_MIN && s <= S_MAX) || !(d >= 1 && d <= 10)) return null;
  if (!Number.isInteger(t) || t < 0 || t > nowSec() + 2 * DAY) return null;
  if (x.length === 4 && (!Number.isInteger(due) || due < 0 || due > 1_000_000)) return null;
  return x.length === 4 ? [s, d, t, due] : [s, d, t];
}

// a 是 D1 裡的、b 是送上來的：回傳要留哪一個（規則見最上面）
function pickFsrs(a, b) {
  if (!a) return b;
  const aSeed = a.length > 3, bSeed = b.length > 3;
  if (aSeed !== bSeed) return aSeed ? b : a;
  if (aSeed) return a;
  return b[2] > a[2] ? b : a;
}

// 只留下格式正確的欄位，其他一律丟掉
function cleanUser(body) {
  const out = emptyUser();
  if (!body || typeof body !== "object") return out;
  const marks = body.marks && typeof body.marks === "object" ? body.marks : {};
  for (const k of Object.keys(marks).slice(0, MAX_KEYS)) {
    const m = marks[k];
    if (!KANA_KEY.test(k) || !m || typeof m !== "object") continue;
    const r = count(m.r), w = count(m.w), c = Math.min(count(m.c), w), f = m.f ? 1 : 0, ft = stamp(m.ft);
    if (r || w || c || f || ft) out.marks[k] = { r, w, c, f, ft };
  }
  const fsrs = body.fsrs && typeof body.fsrs === "object" ? body.fsrs : {};
  for (const k of Object.keys(fsrs).slice(0, MAX_KEYS)) {
    if (!KANA_KEY.test(k)) continue;
    const x = cleanFsrs(fsrs[k]);
    if (x) out.fsrs[k] = x;
  }
  const vf = body.vfsrs && typeof body.vfsrs === "object" ? body.vfsrs : {};
  for (const k of Object.keys(vf).slice(0, MAX_VKEYS)) {
    if (!VOCAB_KEY.test(k)) continue;
    const x = cleanFsrs(vf[k]);
    if (x) out.vfsrs[k] = x;
  }
  const vm = body.vmarks && typeof body.vmarks === "object" ? body.vmarks : {};
  for (const k of Object.keys(vm).slice(0, MAX_VKEYS)) {
    const m = vm[k];
    if (!VOCAB_KEY.test(k) || !m || typeof m !== "object") continue;
    const r = count(m.r), w = count(m.w), c = Math.min(count(m.c), w), f = m.f ? 1 : 0, ft = stamp(m.ft);
    if (r || w || c || f || ft) out.vmarks[k] = { r, w, c, f, ft };
  }
  const p = body.prefs;                                 // 複習頻率的兩個設定、連對特效
  if (p && typeof p === "object" && AGAINS.includes(p.again) && RETENTIONS.includes(p.retention) && stamp(p.t)) {
    out.prefs = { again: p.again, retention: p.retention, t: stamp(p.t) };
    if (FX_OPTS.includes(p.fx)) out.prefs.fx = p.fx;
    if (AUTO_OPTS.includes(p.au)) out.prefs.au = p.au;
  }
  // 測驗結果：網頁送「這台裝置」的 {e, r, w, ws}，裝置代號在 body.dev
  const st = body.stats;
  if (st && typeof st === "object" && typeof body.dev === "string" && DEV_ID.test(body.dev)) {
    // ws：答過的不重複的字。假名之外也收單詞（「寫法|讀音」），三種各自算「字數」
    const ws = Array.isArray(st.ws) ? [...new Set(st.ws.filter((k) => typeof k === "string" && (KANA_KEY.test(k) || VOCAB_KEY.test(k))))].slice(0, MAX_VKEYS) : [];
    const mine = { r: count(st.r), w: count(st.w) };
    const lv = cleanLv(st.lv);                                                  // 單詞各級（n5～n1）答對／答錯幾次，「各級正確率」用
    if (lv) mine.lv = lv;
    out.stats = { e: resetTime(st.e), d: { [body.dev]: mine }, ws, ke: cleanKe(st.ke) };
  }
  if (typeof body.dev === "string" && DEV_ID.test(body.dev) && Number.isInteger(body.pts) && body.pts >= 0) {
    out.pts = { [body.dev]: Math.min(body.pts, 1_000_000_000) };
    out.ptsE = resetTime(body.ptsE);
  }
  out.lr = resetTime(body.lr);                          // 那台上次清除學習紀錄的時間
  out.lrNew = !!body.lrNew;
  if (out.prefs && (p.rt === 0 || p.rt === 1)) out.prefs.rt = p.rt;
  if (out.prefs && (p.hard === 0 || p.hard === 1)) out.prefs.hard = p.hard;   // 提高答題難度
  if (out.prefs && [1, 2, 3].includes(p.pn)) out.prefs.pn = p.pn;   // 複習的播放：唸幾次（2026-12-14）
  const nk = body.nick;                                 // 自己設定的名字
  if (nk && typeof nk === "object" && stamp(nk.t)) out.nick = { v: str(nk.v, 20).trim(), t: stamp(nk.t) };
  return out;
}

// 把送上來的（incoming，清理過的）併進 merged（D1 裡讀出來的那一份，直接改它）。回傳有沒有變
function mergeInto(merged, incoming) {
  let changed = false;
  if (incoming.lrNew && incoming.lr > (merged.lr || 0)) {   // 那台剛清除學習紀錄：帳號裡的答對次數和 FSRS 全部清掉
    merged.marks = {}; merged.vmarks = {}; merged.fsrs = {}; merged.vfsrs = {}; merged.lr = incoming.lr; changed = true;
  }
  const stale = incoming.lr < (merged.lr || 0);             // 那台還沒清（帶著清除前的舊紀錄）：它送的答對次數和 FSRS 不收
  if (stale) incoming = { ...incoming, marks: {}, vmarks: {}, fsrs: {}, vfsrs: {} };
  for (const name of ["marks", "vmarks"]) {           // 假名、JLPT 單詞的加強練習：同樣的規則
    const into = merged[name];
    for (const [k, b] of Object.entries(incoming[name])) {
      if (name === "vmarks" && !into[k] && Object.keys(into).length >= MAX_VKEYS) continue;
      const a = into[k] || { r: 0, w: 0, c: 0, f: 0, ft: 0 };
      const r = Math.max(count(a.r), b.r), w = Math.max(count(a.w), b.w);
      const c = Math.min(Math.max(count(a.c), b.c), w);
      let f = a.f ? 1 : 0, ft = stamp(a.ft);
      if (b.ft > ft) { f = b.f; ft = b.ft; }
      const next = { r, w, c, f, ft };
      if (JSON.stringify(next) !== JSON.stringify(into[k])) { into[k] = next; changed = true; }
    }
  }
  const b = incoming.stats;
  if (b) {
    const a = merged.stats;
    if (!a || b.e > (a.e || 0)) { merged.stats = b; changed = true; }          // 第一次，或歸零過：整個換掉
    else if (b.e === (a.e || 0)) {                                              // 同一段：各裝置取較大值，ws 取聯集
      // 平假名(h)／片假名(t)／單詞(n) 各自的「重新計數」時間：送來的比較新＝那一種每台的數字和答過的字都清掉；比較舊＝送來的那一種不收
      const ake = cleanKe(a.ke), bke = cleanKe(b.ke);
      const strip = (c, x) => { if (c && c.lv && typeof c.lv === "object") { for (const k of Object.keys(c.lv)) if (k[0] === x) delete c.lv[k]; if (!Object.keys(c.lv).length) delete c.lv; } };
      for (const x of KINDS) {
        if (bke[x] > ake[x]) {
          ake[x] = bke[x];
          for (const c of Object.values(a.d)) strip(c, x);
          a.ws = a.ws.filter((k) => keyKind(k) !== x);
          changed = true;
        } else if (bke[x] < ake[x]) {
          for (const c of Object.values(b.d)) strip(c, x);
          b.ws = b.ws.filter((k) => keyKind(k) !== x);
        }
      }
      a.ke = ake;
      const have = new Set(a.ws), before = have.size;
      for (const k of b.ws) if (have.size < MAX_VKEYS) have.add(k);
      if (have.size !== before) { a.ws = [...have]; changed = true; }
      for (const [dev, c] of Object.entries(b.d)) {
        const cur = a.d[dev];
        if (!cur) { if (Object.keys(a.d).length < MAX_DEVICES) { a.d[dev] = c; changed = true; } continue; }
        const mx = { r: Math.max(count(cur.r), c.r), w: Math.max(count(cur.w), c.w) };
        const lv = maxLv(cleanLv(cur.lv), c.lv);                                // 各級也是每一格取較大值
        if (lv) mx.lv = lv;
        if (JSON.stringify(mx) !== JSON.stringify(cur)) { a.d[dev] = mx; changed = true; }
      }
    }
    // b.e 比較舊：歸零之前的數字，不理
  }
  // 分數：ptsE 比較新＝歸零過，整個清掉；一樣就每台取較大值；比較舊的不收
  if (incoming.pts) {
    const inE = incoming.ptsE || 0;
    if (inE > (merged.ptsE || 0)) { merged.pts = {}; merged.ptsE = inE; changed = true; }
    if (inE === (merged.ptsE || 0)) {
      for (const [dev, n] of Object.entries(incoming.pts)) {
        const cur = merged.pts[dev];
        if (cur === undefined ? Object.keys(merged.pts).length < MAX_DEVICES : n > cur) { merged.pts[dev] = n; changed = true; }
      }
    }
  }
  if (incoming.nick && (!merged.nick || incoming.nick.t > merged.nick.t)) { merged.nick = incoming.nick; changed = true; }
  for (const [k, x] of Object.entries(incoming.fsrs)) {
    const keep = pickFsrs(merged.fsrs[k], x);
    if (keep !== merged.fsrs[k]) { merged.fsrs[k] = keep; changed = true; }
  }
  for (const [k, x] of Object.entries(incoming.vfsrs)) {
    if (!merged.vfsrs[k] && Object.keys(merged.vfsrs).length >= MAX_VKEYS) continue;
    const keep = pickFsrs(merged.vfsrs[k], x);
    if (keep !== merged.vfsrs[k]) { merged.vfsrs[k] = keep; changed = true; }
  }
  if (incoming.prefs && (!merged.prefs || incoming.prefs.t > merged.prefs.t)) { merged.prefs = incoming.prefs; changed = true; }
  return changed;
}

/* ---------- 小工具 ---------- */

async function get(env, id) {
  const row = await env.DB.prepare("SELECT data FROM progress WHERE id = ?1").bind(id).first();
  if (!row) return null;
  try { return JSON.parse(row.data); } catch { return null; }
}

async function put(env, id, data, at) {
  await env.DB.prepare(
    "INSERT INTO progress (id, data, updated_at) VALUES (?1, ?2, ?3) " +
      "ON CONFLICT(id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at"
  )
    .bind(id, JSON.stringify(data), at || Date.now())
    .run();
}

function nowSec() { return Math.floor(Date.now() / 1000); }
function str(x, max) { return typeof x === "string" ? x.slice(0, max) : ""; }

// 有 Origin 就要是自己的網域（瀏覽器的 POST 一定會帶）
function sameOrigin(request, url) {
  const origin = request.headers.get("Origin");
  return !origin || origin === url.origin;
}

function cookies(request) {
  const out = {};
  for (const part of (request.headers.get("Cookie") || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

function cookie(name, value, { maxAge, sameSite = "Lax", path = "/" }) {
  return `${name}=${value}; Path=${path}; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=${sameSite}`;
}

function redirect(location, setCookies = []) {
  const headers = new Headers({ Location: location, "Cache-Control": "no-store" });
  for (const c of setCookies) headers.append("Set-Cookie", c);
  return new Response(null, { status: 303, headers });
}

function b64url(s) {
  const bin = atob(String(s).replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function randomId(bytes) {
  const a = crypto.getRandomValues(new Uint8Array(bytes));
  let s = "";
  for (const b of a) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function sha256hex(s) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// 給網頁分辨「這台裝置上的紀錄是誰的」用的代號：從 sub 算出來，不直接把 sub 給網頁
async function uidOf(sub) {
  return (await sha256hex("jplt-study:" + sub)).slice(0, 16);
}

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers },
  });
}
