# jplt-study

日文學習網站。目前有五十音字卡（平假名／片假名、例詞、發音、不熟的字排行）。

網址：https://scott-jplt-study.com

（https://jplt-study.scott-sh-lee.workers.dev 也還能用，但兩個網址的同步碼和本機紀錄是分開存的，請固定用正式網址。）

## 架構

- `public/index.html`：整個字卡網頁（單一檔案）。由 Cloudflare Workers Assets 直接提供。
- `src/worker.js`：只處理 `POST /api/progress`，把熟練度存進 D1。
- `migrations/`：D1 資料表。

## 跨裝置同步

- 在第一台裝置按「建立同步碼」，到其他裝置輸入同一組同步碼。
- 同步碼只存在各裝置的瀏覽器；資料庫只存它的 SHA-256，用來當那份紀錄的 id。
- 合併規則：每個字的「記得」「不熟」次數各取較大值，所以合併不會讓紀錄變少。
- 只同步熟練度。平／片假名、選的行、發音開關各裝置分開。

## 開發與部署

push 到 `main` 就會自動部署（Cloudflare Workers Builds，執行 `npx wrangler deploy`）。
建置紀錄在 Cloudflare 後台：Workers 和 Pages → jplt-study → 部署。

```
npm install
npm run db:migrate:local   # 第一次：建立本機測試資料表
npm run dev                # http://127.0.0.1:8787
npm run deploy             # 不經過 GitHub，直接從本機部署
npm run db:migrate         # 新增 migration 後套用到正式資料庫（自動部署不會跑這個）
```

沒有任何 secret。`wrangler.toml` 裡的 D1 database_id 不是秘密。
