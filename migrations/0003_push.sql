-- 推播通知（2026-12-13）：每台打開「推播通知」的裝置一列。見 src/push.js。
-- worker 第一次用到時也會自己 CREATE TABLE IF NOT EXISTS，所以不跑這個 migration 也能用。
CREATE TABLE IF NOT EXISTS push_subs (
  endpoint   TEXT PRIMARY KEY,            -- 瀏覽器的推播服務給的網址
  uid        TEXT NOT NULL,               -- 帳號代號（同 people.uid）
  sess       TEXT,                        -- 哪一個登入狀態（progress 的 s:… 那一列），登出時一起刪
  p256dh     TEXT NOT NULL,               -- 加密用的金鑰（瀏覽器給的）
  auth       TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS push_subs_uid ON push_subs (uid);
CREATE INDEX IF NOT EXISTS push_subs_sess ON push_subs (sess);
