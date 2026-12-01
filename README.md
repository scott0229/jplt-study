# jplt-study

日文學習網站。目前有五十音字卡（平假名／片假名、例詞、發音、不熟的字排行），和「聽音」測驗（先發音，從四個字選一個）。

網址：https://scott-jplt-study.com

（https://jplt-study.scott-sh-lee.workers.dev 也還能用。熟練度兩邊共用，但設定是分開存的，請固定用正式網址。）

## 架構

- `public/index.html`：整個字卡網頁（單一檔案）。由 Cloudflare Workers Assets 直接提供。
- `public/audio/`：每個假名和例詞的發音 MP3（檔名是 Unicode 碼位，例如 ほし → `307b-3057.mp3`）。
- `scripts/make_audio.py`：用 Google Cloud Text-to-Speech（`ja-JP-Neural2-B`）產生上面的音檔。
- `src/worker.js`：`POST /api/progress` 把熟練度存進 D1；`GET /api/version` 給網頁判斷要不要自動更新。
- `migrations/`：D1 資料表。

## 發音

網頁播 `public/audio/` 的音檔，所以 iPhone、Android、電腦聽到的都一樣。找不到音檔時才退回瀏覽器內建的日文語音。

新增或修改例詞後，重新產生缺的音檔：

```
py scripts/make_audio.py        # 只產生還沒有的
```

需要 `.dev.vars` 裡有一行 `GOOGLE_TTS_KEY=...`（Google Cloud API 金鑰，限制只能用 Cloud Text-to-Speech API）。`.dev.vars` 不進 git。

## 紀錄

- **熟練度**（每個字的記得／不熟次數）自動存進 D1 的一份共用紀錄（`progress` 表、id = `shared`），電腦和手機打開就同步，不用登入。
- 合併規則：每個字的次數兩邊取較大值，所以同步不會讓紀錄變少。連不上時照常練習，下次連上自動合併。
- 這是單人網站：知道網址的人也能看到、改到這份紀錄。
- 平／片假名、選的行、發音、單詞、音量這些設定只存在各裝置的瀏覽器。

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
