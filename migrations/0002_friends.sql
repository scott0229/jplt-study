-- 朋友圈（2026-12-13）：加朋友、把題目發給朋友答。
-- uid＝網頁看到的帳號代號（worker 的 uidOf(sub)），不放 Google 的 sub。
-- worker 第一次用到朋友圈時也會自己 CREATE TABLE IF NOT EXISTS，所以沒跑這個 migration 也能用。
CREATE TABLE IF NOT EXISTS people (
  uid        TEXT PRIMARY KEY,            -- 帳號代號
  email      TEXT NOT NULL,               -- 登入用的 email（小寫），用來找人
  name       TEXT NOT NULL,               -- 顯示的名字（自己設定的名字，沒設就是 Google 的名字）
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS people_email ON people (email);
CREATE TABLE IF NOT EXISTS friend_requests (  -- 邀請：a 用 email 邀請 b，b 按接受後變成朋友、這一列刪掉
  a          TEXT NOT NULL,
  b          TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (a, b)
);
CREATE INDEX IF NOT EXISTS friend_requests_b ON friend_requests (b);
CREATE TABLE IF NOT EXISTS friends (    -- 朋友是雙向的：a 加 b 時存 (a,b) 和 (b,a) 兩列
  a          TEXT NOT NULL,
  b          TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (a, b)
);
CREATE TABLE IF NOT EXISTS asks (       -- 發給朋友的題目，一個人一列
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  from_uid    TEXT NOT NULL,
  to_uid      TEXT NOT NULL,
  item        TEXT NOT NULL,              -- JSON：假名 {k, sc, m, ch}，JLPT 單詞 {v, m, ch}
  created_at  INTEGER NOT NULL,
  answered_at INTEGER,                    -- 還沒答是 NULL
  ok          INTEGER,                    -- 1＝答對
  pick        TEXT                        -- 選了哪一個
);
CREATE INDEX IF NOT EXISTS asks_to ON asks (to_uid, answered_at);
CREATE INDEX IF NOT EXISTS asks_from ON asks (from_uid, created_at);
