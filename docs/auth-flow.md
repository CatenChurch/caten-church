# 會員註冊與登入流程

官網沒有獨立的註冊表單：第一次用 Google、LINE 或 Facebook 登入就會自動建立會員。已登入的會員可以在「登入方式」頁（`/account/logins`）綁定其他登入方式。

程式在 `src/auth/routes.tsx`（`/auth/:provider/callback`）和 `src/auth/users.ts`（`signInWithIdentity`）。改了流程請一起更新這張圖。

```mermaid
flowchart TD
  start["未登入：在登入頁選 Google／LINE／Facebook<br>已登入：在「登入方式」頁按「綁定」"]
  start --> oauth["到該服務授權，再回到官網"]
  oauth --> ok{"授權成功？"}
  ok -- 否 --> timeout["顯示「登入逾時或已取消」，回登入頁"]
  ok -- 是 --> linked{"這個 Google／LINE／Facebook 帳號<br>已經綁過會員？"}

  linked -- 是 --> other{"已登入，但這個帳號<br>綁在別的會員身上？"}
  other -- 是 --> inuse["顯示「這個帳號已綁定在另一位會員上」"]
  other -- 否 --> backfill

  linked -- 否 --> signedIn{"目前已登入？<br>（在登入方式頁按綁定）"}
  signedIn -- 是 --> link["把這個登入方式綁到目前的會員"]
  link --> backfill["補 email：會員還沒有 email、<br>這個 email 經過驗證、也沒有別人在用 → 填入"]
  signedIn -- 否 --> oldMember{"email 已是舊會員的，<br>而且經過驗證？"}
  oldMember -- 是 --> reclaim["接回舊帳號（以前用 email 註冊的會友），<br>綁上這個登入方式"]
  oldMember -- 否 --> create["建立新會員：email 經過驗證、<br>也沒有別人在用才存下"]

  backfill --> done["登入完成，回到原本的頁面<br>（綁定時回到「登入方式」頁）"]
  reclaim --> done
  create --> done
```

## 各登入方式給的 email

| 登入方式 | 給 email？                                   | 算驗證過？                  |
| -------- | -------------------------------------------- | --------------------------- |
| Google   | 有                                           | 有（Google 標記為驗證過時） |
| LINE     | 沒有（email 權限要 LINE 審核，目前沒有申請） | —                           |
| Facebook | 有                                           | 不算                        |

所以目前只有 Google 的 email 會被存下、能接回舊帳號，也能補上先用 LINE 登入的會員缺的 email。

## 為什麼只用驗證過的 email

「接回舊帳號」靠 email 認人：誰用驗證過的 email 登入，就會進到有這個 email 的會員。如果建立新會員時也存沒驗證過的 email，有人用別人的 email 註冊 Facebook 再登入官網，之後真正擁有這個 email 的人用 Google 登入，就會被接進那個帳號。
