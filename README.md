# jplt-study

日文學習網站。目前有五十音字卡（平假名／片假名、例詞、發音、不熟的字排行），和「聽音」測驗（先發音，從四個字選一個）。

網址：https://jplt.scottlee.app

（https://jplt-study.scott-sh-lee.workers.dev 也還能用，但沒辦法登入，紀錄只存在那個網址底下，請固定用正式網址。）

## 架構

- `public/index.html`：整個字卡網頁（單一檔案）。由 Cloudflare Workers Assets 直接提供。
- `public/vocab.js`：JLPT 單詞（N5～N1，共約 7,700 個），日→中、中→日選了 N 幾時從這裡出題。單詞和分級來自 tanos.co.uk 的 JLPT 單詞表（CC BY），
  經 [open-anki-jlpt-decks](https://github.com/jamsinclair/open-anki-jlpt-decks)（MIT）整理；中文意思是另外翻的。
- `public/audio/`：每個假名和例詞的發音 MP3（檔名是 Unicode 碼位，例如 ほし → `307b-3057.mp3`）。
- `scripts/make_audio.py`：用 Google Cloud Text-to-Speech（`ja-JP-Neural2-B`）產生上面的音檔。
- `src/worker.js`：Google 登入（`/api/me`、`/api/auth/*`）、登入後的同步（`POST /api/progress`），和 `GET /api/version`（網頁判斷要不要自動更新）。
- `migrations/`：D1 資料表。

## 發音

網頁播 `public/audio/` 的音檔，所以 iPhone、Android、電腦聽到的都一樣。找不到音檔時才退回瀏覽器內建的日文語音。

新增或修改例詞後，重新產生缺的音檔：

```
py scripts/make_audio.py        # 只產生還沒有的
```

需要 `.dev.vars` 裡有一行 `GOOGLE_TTS_KEY=...`（Google Cloud API 金鑰，限制只能用 Cloud Text-to-Speech API）。`.dev.vars` 不進 git。

## 紀錄

- 沒登入：全部只存在各裝置的瀏覽器（localStorage），電腦和手機各算各的。
- 用 Google 帳號登入（右上角三個點 → 登入，做法跟 eng-study 一樣）：每個字的 ✗／✓ 次數、加強練習清單、測驗結果（✗／✓／字數）和自己設定的名字，
  存進 D1 的 `progress` 表（一個帳號一列，id = `u:<Google sub>`），同一個帳號登入的每台裝置自動合併。合併規則寫在 `src/worker.js` 最上面。
- 連對特效、複習頻率（帳號對話框裡，2026-12-09 從 eng-study 搬過來）：登入後跟著帳號同步（D1 的 `prefs`，後改的贏）。
  出題照 FSRS 排（每個假名的記憶狀態存在 `fsrs`，平／片假名各算各的），剛答錯的字隔 N 題再出；加強練習不看到期日。
- 其他設定（平／片假名、模式、選的行、顯示單詞）一直只存在各裝置。
- 2026-12-06 以前整個網站共用一列（id = `shared`）；那一列留著，但不再讀寫。
- Google 登入用 `wrangler.toml` 的 `GOOGLE_CLIENT_ID`（跟 eng-study 共用同一個用戶端，公開的、不是秘密）。
  那個用戶端在 Google Cloud Console 要有：已授權的 JavaScript 來源 `https://jplt.scottlee.app`、
  已授權的重新導向 URI `https://jplt.scottlee.app/api/auth/callback`。

## 推播通知

- 帳號對話框裡的「推播通知」開關：朋友傳題目、邀請當朋友時手機跳通知（`public/sw.js`、`src/push.js`、`/api/push`）。iPhone 要先加入主畫面、從主畫面打開才支援。
- 第一次登入問要不要開（2026-12-14 使用者要的，跟 eng-study 一樣；瀏覽器規定一定要使用者自己點才能要通知權限，沒辦法預設打開）：登入後跳一個小視窗「要開啟推播提醒嗎？」，「不用」「開啟」兩顆鈕；按「開啟」跳系統的允許通知視窗，允許後「推播通知」開關就是開的。只在還沒決定過通知權限、瀏覽器支援推播時問（iPhone 沒加入主畫面時不問），每台裝置每個帳號只問一次（本機 `jplt-pushask`）；有別的視窗開著就等下次。（`pushAsk`、`#pushask`）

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
