// 靜態網頁（public/）由 Workers Assets 直接回應；這裡只處理 /api/*。
//
// POST /api/progress
//   Authorization: Bearer <同步碼>
//   body: {"marks":{"ほ":{"r":1,"w":3}}, "right":n, "wrong":n}
//   → 跟資料庫裡的紀錄合併後回傳合併結果。
//
// 合併規則：每個字的記得(r)、不熟(w)各取較大值，總數也取較大值。
// 所以送舊資料上來不會讓紀錄變少，兩台裝置各自練習後也能合在一起。

const CODE_RE = /^[A-HJ-NP-Z2-9]{24}$/;            // 24 碼，不含容易看錯的 I O 0 1
const KANA_KEY = /^[ぁ-ゖァ-ヶ]{1,3}$/; // 一個假名或拗音（平/片假名）
const MAX_BODY = 64 * 1024;
const MAX_KEYS = 400;                                 // 平假名＋片假名共 208 音，留餘裕
const MAX_COUNT = 1_000_000;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    // 每次部署 Cloudflare 都會換一個版本號；網頁拿它判斷要不要自動重新整理
    if (url.pathname === "/api/version") return json({ id: env.CF_VERSION_METADATA?.id || null });
    if (url.pathname === "/api/progress") return progress(request, env);
    if (url.pathname.startsWith("/api/")) return json({ error: "not_found" }, 404);
    return env.ASSETS.fetch(request);
  },
};

async function progress(request, env) {
  if (request.method !== "POST") {
    return json({ error: "method_not_allowed" }, 405, { Allow: "POST" });
  }

  const auth = request.headers.get("Authorization") || "";
  const code = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  if (!CODE_RE.test(code)) return json({ error: "bad_code" }, 401);

  const text = await request.text();
  if (text.length > MAX_BODY) return json({ error: "too_large" }, 413);
  let incoming;
  try {
    incoming = clean(JSON.parse(text));
  } catch {
    return json({ error: "bad_json" }, 400);
  }

  const id = await sha256(code);
  const row = await env.DB.prepare("SELECT data FROM progress WHERE id = ?1").bind(id).first();
  const stored = row ? clean(safeParse(row.data)) : empty();
  const { merged, changed } = merge(stored, incoming);

  if (!row || changed) {
    await env.DB.prepare(
      "INSERT INTO progress (id, data, updated_at) VALUES (?1, ?2, ?3) " +
        "ON CONFLICT(id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at"
    )
      .bind(id, JSON.stringify(merged), Date.now())
      .run();
  }
  return json(merged);
}

function empty() {
  return { marks: {}, right: 0, wrong: 0 };
}

function count(x) {
  const n = Math.floor(Number(x));
  return Number.isFinite(n) && n > 0 ? Math.min(n, MAX_COUNT) : 0;
}

// 只留下格式正確的欄位，其他一律丟掉
function clean(body) {
  const out = empty();
  if (!body || typeof body !== "object") return out;
  const marks = body.marks && typeof body.marks === "object" ? body.marks : {};
  for (const k of Object.keys(marks).slice(0, MAX_KEYS)) {
    const m = marks[k];
    if (!KANA_KEY.test(k) || !m || typeof m !== "object") continue;
    const r = count(m.r), w = count(m.w);
    if (r || w) out.marks[k] = { r, w };
  }
  out.right = count(body.right);
  out.wrong = count(body.wrong);
  return out;
}

function merge(stored, incoming) {
  const merged = { marks: { ...stored.marks }, right: stored.right, wrong: stored.wrong };
  let changed = false;
  for (const [k, m] of Object.entries(incoming.marks)) {
    const a = merged.marks[k] || { r: 0, w: 0 };
    const r = Math.max(a.r, m.r), w = Math.max(a.w, m.w);
    if (r !== a.r || w !== a.w) {
      merged.marks[k] = { r, w };
      changed = true;
    }
  }
  if (incoming.right > merged.right) { merged.right = incoming.right; changed = true; }
  if (incoming.wrong > merged.wrong) { merged.wrong = incoming.wrong; changed = true; }
  return { merged, changed };
}

function safeParse(s) {
  try { return JSON.parse(s); } catch { return null; }
}

async function sha256(s) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers },
  });
}
