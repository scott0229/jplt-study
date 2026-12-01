-- 每組同步碼一列。id 是同步碼的 SHA-256，資料庫裡不存同步碼本身。
-- data 是 JSON：{"marks":{"ほ":{"r":1,"w":3}, ...}, "right":n, "wrong":n}
CREATE TABLE IF NOT EXISTS progress (
  id         TEXT PRIMARY KEY,
  data       TEXT    NOT NULL,
  updated_at INTEGER NOT NULL
);
