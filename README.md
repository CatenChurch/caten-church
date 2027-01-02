# Caten Church

茄典教會網站 <https://caten-church.org/>（Cloudflare Workers 版）。舊 Rails 版本封存於 `archive/rails` tag。

## 技術

- Cloudflare Workers + [Hono](https://hono.dev/)（JSX 伺服器端渲染）
- D1（SQLite）+ [Drizzle ORM](https://orm.drizzle.team/)
- R2：週報 PDF（`weeklies/<id>.pdf`）
- Vitest（在 Workers 執行環境裡跑，含 D1 與 R2）

## 開發

需要 Node 24 以上與 pnpm。

```sh
pnpm install
pnpm dev        # 套用本機 D1 migrations 後啟動 http://localhost:8787
pnpm test
pnpm typecheck
pnpm format
```

改了 `src/db/schema.ts` 之後執行 `pnpm db:generate` 產生新的 migration。

## 目錄

| 路徑                | 內容                                                                                                |
| ------------------- | --------------------------------------------------------------------------------------------------- |
| `src/routes/`       | 頁面路由與畫面（含公開服事表 `/schedules`、排班工作台 `/schedules/manage`、API `/api/schedules/*`） |
| `src/data/`         | 資料查詢與規則，不含 HTML                                                                           |
| `src/reading/`      | 讀經計畫的進度表解析與進度計算（純 TypeScript）                                                     |
| `src/schedule/`     | 純 TypeScript 排班核心（讀設定、建模型、逐條檢查）                                                  |
| `src/solver/`       | HiGHS WebAssembly 轉接層與瀏覽器 Web Worker                                                         |
| `src/app/schedule/` | 排班工作台前端（`esbuild` 打包至 `public/schedules/assets/`）                                       |
| `src/db/schema.ts`  | 資料表定義                                                                                          |
| `src/settings.ts`   | 站台設定的預設值；`settings` 表裡的值會覆蓋預設值                                                   |
| `src/views/`        | 共用版面與元件                                                                                      |
| `migrations/`       | D1 migrations（由 Drizzle 產生）                                                                    |
| `scripts/import/`   | 從 Rails 的 Postgres 匯入資料                                                                       |

## 進度

- [x] 公開頁面：首頁、關於我們、聚會與交通、奉獻、隱私條款、週報（含 PDF）
- [x] 從 Heroku 匯入正式資料與 350 份週報 PDF（2026-11-17 首次匯入，2026-12-05 同步）
- [x] OAuth 登入與會員中心：個人資料、登入方式（可綁定多種）。Google、LINE 已上線；Facebook 見下方。流程見 [`docs/auth-flow.md`](docs/auth-flow.md)
- [x] 每月 25 號寄下月壽星名單給管理員，同名同生日的帳號只列一次並標成可能重複（Cloudflare Email Sending 原生 `send_email` binding；Workers Free 方案需將每位管理員信箱加入 Cloudflare 已驗證目的地）
- [x] 後台：會友（搜尋、檢視、編輯、匯出 CSV、設為管理員、合併重複帳號、刪除測試帳號）、週報管理（PDF 上傳到 R2，上限 10 MB）、站台設定（含修改紀錄與 logo、favicon、頁首背景圖上傳）
- [x] 主日服事表與排班工作台（2026-12-07 併入主站，取代獨立 `serve.caten-church.org`）：公開服事表 `/schedules`、會員中心「我的服事」`/account/schedules`、排班工作台 `/schedules/manage` 與 RESTful API `/api/schedules/*`（瀏覽器 Web Worker 跑 HiGHS 排班，共用主站 Google／LINE 登入）
- [x] 服事表發送 Google 行事曆邀請（教會帳號 OAuth 授權；工作台按「發送到行事曆」才寄，只送有改動的，見下方設定步驟）
- [x] 排班設定改成分區表單（不能服事、行事曆、指定格子、規則、群組、崗位、特別聚會），存在 `schedule_*` 資料表；排班者可以改不能服事／行事曆／指定格子，任何成員可以用中文提出規則（待處理），YAML 改為自動產生、保留在「進階」匯出入
- [x] 指定格子併進服事表：每一格只存一份（`schedule_cells`），指定格子是 `locked` 的格子，只能在「設定 → 指定格子」改；工作台、檢查、公開頁、我的服事和行事曆都讀同一份，不再各自判斷誰優先
- [x] 相簿 `/albums`：只列出 Google 相簿的分享連結並自動抓封面，照片仍放在 Google 相簿。後台 `/admin/albums` 會在活動滿一個月時提醒到 Google 相簿關閉「協作」，關閉後按「已鎖定」記錄。Google 已停止開放相簿分享 API，所以關閉協作只能手動做
- [x] 年度行事曆 `/calendar`：後台 → 站台設定 →「年度行事曆」貼上公開日曆的 iCal 網址，前台用官網樣式按月份列出活動（不嵌入 Google 日曆），並在 `/calendar.ics` 用官網網域提供訂閱；上游快取 15 分鐘，重複活動只列第一次。沒填網址時選單不顯示「行事曆」
- [x] 讀經計畫 `/reading`：會友登入後照教會的每日讀經進度表打勾，可以選全本、只讀舊約或只讀新約，看自己與其他人的進度（跟上、超前或還差幾天）；讀完一卷書或滿 7、30、100 天等會跳出鼓勵。提前讀完可以先勾。可以選擇不讓其他人看到，管理員為了年底認證仍看得到。經文逐章連到 YouVersion，每個人可以選譯本，會記在自己的紀錄裡，隔年加入新計畫時沿用，沒選的是新標點和合本（上帝版）；譯本清單在 `src/reading/versions.ts`。後台 `/admin/reading` 可以匯入每年的進度表（直接貼 Word 或 Excel 的表格，認得教會的縮寫）、單日勘誤、開放或關閉頁面，以及看參加者、匯出年底認證名單。2027 年進度表已在資料庫，到後台按「開放」才會出現在選單
- [x] `sitemap.xml`、`robots.txt`、Google Search Console 驗證網址
- [x] 正式的 D1 與 R2（亞太區）
- [x] 切換 `caten-church.org`（2026-12-05 上線，含 Always Use HTTPS 與 `www` 301 轉址；移除 `beta.caten-church.org`）
- [ ] Facebook 登入：Meta 自 2024-06 起限制此 app 的 API（資料使用情形檢查逾期、商家未驗證），`wrangler.jsonc` 的 `FACEBOOK_LOGIN: "off"` 先隱藏按鈕；恢復後刪掉這個變數再部署

不重寫的功能：密碼登入、活動（含報名）、小組（含小組回報）、LINE 與 Messenger 聊天機器人。

## 從 Rails 匯入資料

匯出檔含會友個資，`dump/` 與 `import.sql` 已列在 `.gitignore`，用完請刪除。

```sh
# 1. 從 Heroku 匯出（唯讀）：在 Windows 先 `npx heroku login`，再執行
#    （psql 在 WSL 裡；也可以直接 DATABASE_URL=postgres://... scripts/import/export-postgres.sh）
pwsh scripts/import/export-from-heroku.ps1

# 2. 轉成 D1 的 SQL；會列出每張表的筆數與被略過的資料
node scripts/import/build-sql.ts

# 3. 匯入（先用 --local 演練）；可重複執行，已存在的帳號與週報會更新而不覆蓋較新的 beta 紀錄
pnpm exec wrangler d1 execute DB --local --file import.sql

# 4. 週報 PDF：WSL 裡用 gcloud 下載，再用 wrangler 上傳（逐一核對 MD5）
bash scripts/import/copy-pdfs.sh download
bash scripts/import/copy-pdfs.sh upload
```

`dump/pdf-copies.tsv` 列出每個週報 PDF 要從 GCS 的哪個 key 複製到 R2 的哪個 key（含大小與 MD5）。

匯入時的規則：

- 保留原本的 id，所以 `/weeklies/<id>` 等舊網址不變。
- email 從未驗證、也沒有綁定 Facebook 的帳號不匯入（連同它的個人資料與報名紀錄），並列在略過清單。
- 不匯入的欄位與資料表：密碼與 Devise 相關欄位、`events`、`event_users`、`groups`、`group_users`、`group_reports`、`subscriptions`、`messengers`、Active Storage 的表。

## 部署前要做的事

`wrangler.jsonc` 裡的 D1 `database_id` 是佔位值。部署前需要：

```sh
pnpm exec wrangler d1 create caten-church      # 把回傳的 id 填進 wrangler.jsonc
pnpm exec wrangler r2 bucket create caten-church
pnpm run deploy
```

接著用 `pnpm exec wrangler secret put <名稱>` 設定金鑰（名稱與來源見 `.dev.vars.example`）：

- `GOOGLE_CLIENT_ID`、`GOOGLE_CLIENT_SECRET`：callback 是 `https://<網域>/auth/google/callback`（服事邀請另外要加 `https://<網域>/admin/calendar/callback`）
- `LINE_CHANNEL_ID`、`LINE_CHANNEL_SECRET`：callback 是 `https://<網域>/auth/line/callback`
- `FACEBOOK_APP_ID`、`FACEBOOK_APP_SECRET`：要用舊站同一個 Facebook app，舊會友才對得回帳號

### 服事邀請（Google 行事曆，選用）

排好服事表後，在工作台按「發送到行事曆」，就用教會的 Google 帳號把今天以後每場有人服事的聚會寫進行事曆，並邀請當天服事的同工：標題「【服事】12/13 待降三／聖餐」、整天的活動、前一天下午 5 點提醒、看不到其他受邀的人。之後再按，只有改動的聚會會寄更新或取消通知。服務帳戶在一般 Gmail 帳號下不能邀請人，所以改用教會帳號授權。

1. 在 Google 登入用的那個 OAuth 用戶端所在的 Google Cloud 專案啟用 Google Calendar API。
2. 那個 OAuth 用戶端的「已授權的重新導向 URI」加入 `https://<網域>/admin/calendar/callback`。OAuth 同意畫面若還在「測試」狀態，建議發布為正式版：測試狀態的授權 7 天就會失效；正式版沒送審時，連結會看到「Google 尚未驗證這個應用程式」，按「進階」繼續即可。
3. 用教會帳號登入官網的管理員帳號，到後台 →「Google 行事曆」→「用教會 Google 帳號連結」，同意「查看及編輯所有日曆中的活動」。
4. （選用）後台 → 站台設定 →「服事邀請」：行事曆 ID 留空＝教會帳號的主要行事曆；主日時間留空就是整天的活動。特別聚會每次時間不同，在服事表設定的「特別聚會」各自填，不填就是整天。活動地點用站名＋地址。
5. 同工要在會員資料填好跟服事表一樣的姓名、用有 email 的帳號登入過，才收得到邀請；對不到的名字會列在工作台上。一次最多送 20 場，沒送完的再按一次。

寄信改用 Cloudflare Email Sending（`wrangler email sending enable caten-church.org` 與 `wrangler.jsonc` 的 `send_email` binding），不需額外金鑰；Workers Free 方案下，新增管理員時需一併將其信箱加入 Cloudflare Email Routing 目的地地址並完成驗證。

部署後：

- 第一位管理員要直接在資料庫設定：`pnpm exec wrangler d1 execute DB --remote --command "UPDATE users SET is_admin = 1 WHERE email = '<email>'"`（匯入舊資料的話，舊站的管理員會自動帶過來）。
- 到 後台 → 站台設定 填入 Google Analytics 評估 ID（GA4 是 `G-X2MWZF2WGV`）；沒有填就不會載入分析程式。
