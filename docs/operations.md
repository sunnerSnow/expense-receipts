# 日常維運:雲端部署、資料搬遷、備份

系統跑在雲端(ADR-0010):**不用開電腦**,手機有訊號就能拍照、辨識、核對、匯出。

| 東西 | 放哪裡 | 免費方案的重點 |
|---|---|---|
| 網頁(含 AI 辨識與匯出) | Vercel(Hobby,限個人非商業用途) | function 請求/回應本文約 4.5MB —— 所以影像直傳 R2 |
| 資料庫 | Neon(Postgres) | 閒置 5 分鐘休眠,有連線自動喚醒(第一個請求慢一兩秒) |
| 憑證影像、匯出檔 | Cloudflare R2 | 10GB;開通要綁付款方式,額度內不扣款 |
| AI 辨識 | Google Gemini API | 免費額度有每分鐘上限 |

> 各家免費額度會改。上面的數字是 2026-12 查的,實際以各平台的方案頁為準。

手機端的用法:

- **有訊號**:`/receipts/new` 拍照上傳,幾秒後辨識完成,核對後確認入帳
- **沒訊號**(飛機上、地下室):`/receipts/new/offline` 先存在手機,有網路時打開
  App 任一頁就自動送出(ADR-0008)。這一頁要**先在有網路時開過一次**,
  之後離線才打得開
- **這張不報帳**:明細頁按「不列入報帳」。單據與影像留著,但不算進當天的合計、
  月結匯出也不帶走;隨時可以改回來(已匯出的要先解開)
- **匯出後要改或補單據**:匯出頁的紀錄按「修改再重匯」,或在當日頁按「解開修改」,整批會解開(沒改任何東西的話可以按「不用改,取消解開」放回去);改完、補完再按一次
  「產生匯出檔」。舊檔案會標成「舊版」,仍然可以下載

---

## 第一次部署

順序有意義:先有資料庫與儲存空間,才部署網頁。

### 1. Neon:建資料庫

1. 在 [neon.com](https://neon.com) 建一個專案(區域選離台灣近的,例如新加坡)。
2. 連線資訊頁會給兩種連線字串,**兩個都記下來**:
   - **Pooled**(主機名稱帶 `-pooler`)→ 給 Vercel 用。serverless 的實例會長出很多個,
     不經連線池會把資料庫的連線數吃光
   - **Direct**(不帶 `-pooler`)→ 只在自己電腦上跑 migration 與搬資料時用

### 2. Cloudflare R2:建儲存空間

1. Cloudflare 後台 → R2 → 建一個 bucket(例如 `expense-receipts`)。
   **不要開公開存取** —— 裡面是報帳憑證,只透過限時網址讀取。
2. R2 → Manage API Tokens → 建一個 token,權限選 **Object Read & Write**,
   範圍只給這一個 bucket。記下 **Access Key ID** 與 **Secret Access Key**
   (Secret 只顯示一次)。
3. 記下 **Account ID**(R2 總覽頁上有)。
4. bucket 的 Settings → CORS Policy,貼上(網域換成你實際的網址,可以列多個):

   ```json
   [
     {
       "AllowedOrigins": ["https://你的專案.vercel.app"],
       "AllowedMethods": ["PUT", "GET"],
       "AllowedHeaders": ["content-type", "if-none-match"],
       "MaxAgeSeconds": 3600
     }
   ]
   ```

   **沒設這個,手機直傳會被瀏覽器擋下**(上傳頁顯示「照片上傳失敗」)。
   網址要含 `https://`、結尾不要 `/`。之後換網域要回來加。

### 3. 建表與第一個帳號(在自己電腦上跑,連 Neon)

```powershell
# 暫時把 .env 的 DATABASE_URL 換成 Neon 的 **Direct** 連線字串,然後:
pnpm install
pnpm db:migrate
pnpm db:seed          # 預設分類(也會建一個 admin@example.com 的開發帳號,見下方)
$env:NEW_PASSWORD = '一句夠長的密碼'
pnpm user:password -- --email you@example.com --name 你的名字 --role admin
```

**登入頁在公網上,密碼請用夠長的句子。** `db:seed` 建的 `admin@example.com`
用的是寫在程式碼裡的開發密碼 —— 正式環境一定要處理掉:用上面的指令替它重設一組
隨機密碼(`pnpm user:password -- --email admin@example.com`),或登入後到「使用者」
頁重設。

帶著舊資料搬過來的話,跳過這一步,改做下面的「從本機搬到雲端」。

### 4. Vercel:部署網頁

1. 在 Vercel 匯入這個 GitHub repo。
2. **Root Directory** 設成 `apps/web`(monorepo;Vercel 會自己在根目錄跑 pnpm install)。
   Framework 選 Next.js,其餘用預設。
3. Settings → Environment Variables 加上(Production 環境):

   | 變數 | 值 |
   |---|---|
   | `DATABASE_URL` | Neon 的 **Pooled** 連線字串 |
   | `SESSION_SECRET` | 強隨機值:`node -e "console.log(crypto.randomBytes(32).toString('base64url'))"` |
   | `GEMINI_API_KEY` | [AI Studio](https://aistudio.google.com/apikey) 產生的金鑰 |
   | `GEMINI_MODEL` | 例如 `gemini-3.5-flash` |
   | `R2_ACCOUNT_ID` / `R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY` / `R2_BUCKET` | 第 2 步記下的四個值 |
   | `COMPANY_TAX_ID` | 選填;留空 = 不做扣抵比對 |

   R2 的四個變數**要嘛全設、要嘛全不設**,只設一半部署會失敗並指出缺哪個。
   `UPLOAD_DIR` / `EXPORT_DIR` 在雲端不用設。
4. Deploy。完成後把 Vercel 給的網址填回 R2 的 CORS(第 2 步之 4)。
5. Settings → Functions:確認 **Fluid Compute** 是開的(新專案預設開)。
   匯出頁需要最長 300 秒的執行時間。

### 5. 部署後檢查(第一次一定要做)

本機磁碟模式已經端到端測過,但 **R2 與 Vercel 上的行為只有部署上去才驗得了**:

- [ ] 登入成功
- [ ] `/receipts/new` 上傳一張**超過 5MB** 的照片 → 進到明細頁、幾秒後辨識完成
      (驗直傳與 CORS;卡在「上傳照片中」多半是 CORS)
- [ ] 明細頁看得到影像,點開是原尺寸(驗限時網址轉址)
- [ ] 按「不列入報帳」→ 列表頁統計不含它 → 改回來
- [ ] 確認入帳 → 匯出頁選起訖日產生匯出檔 → CSV 與 zip 都下載得到、檔名是中文
- [ ] 手機開 `/receipts/new/offline` → 開飛航模式存一張 → 關飛航模式、重開 App → 自動送出
- [ ] 故意打錯密碼 6 次 → 第 6 次顯示「登入失敗太多次」

### 6. 手機加到主畫面

用手機瀏覽器開網址 → 分享 →「加入主畫面」。之後像 App 一樣開。

---

## 從本機搬到雲端(帶著舊資料)

要搬三樣東西:資料庫、`uploads/`、`exports/`。**搬完並驗證之前,本機的檔案都不要刪。**

### 0. 先停掉舊系統收件

舊系統(含已退役的 worker 與雲端中繼站)停掉之後才匯出,免得匯出後又進新單據:

```powershell
docker compose down      # 舊版的三個容器
```

手機離線佇列裡還沒送出的照片不會掉 —— 等新網址上線、在新網址登入後重新拍,
或趁舊系統還在時先讓它們送完。**舊網址(Tailscale)的離線佇列不會自動搬到新網址**
(IndexedDB 是照網域分開存的),所以搬遷前先確認離線頁的待送數是 0。

### 1. 資料庫:本機 → Neon

```powershell
docker compose up -d db
# 只匯出業務資料;pgboss 是舊 worker 的佇列表,不用帶
docker compose exec -T db sh -c "pg_dump -U app --no-owner --no-privileges -N pgboss expense_receipts > /tmp/db.sql"
docker cp expense-receipts-db:/tmp/db.sql .\db.sql

# 灌進 Neon(用 Direct 連線字串;要有 psql,沒有的話用容器裡的)
docker compose exec -T db psql "<Neon 的 Direct 連線字串>" -f /tmp/db.sql

# 套用搬遷後新增的 migration(不列入報帳欄位、登入失敗紀錄表)
# 先把 .env 的 DATABASE_URL 換成 Neon 的 Direct 連線字串
pnpm db:migrate
```

`db.sql` 裡有所有單據資料與密碼雜湊,搬完後收好或刪掉,不要放進雲端硬碟的公開資料夾。

### 2. 影像與匯出檔:本機 → R2

在 `.env` 填上 R2 的四個變數(`UPLOAD_DIR` / `EXPORT_DIR` 維持指向本機目錄),然後:

```powershell
pnpm storage:push -- --dry-run   # 先看會上傳什麼
pnpm storage:push                # 實際上傳
```

可以重跑:R2 上已經有、大小相同的會跳過。它**只增不刪**,不動本機檔案。
資料庫裡的影像位置不用改 —— 不論存的是相對鍵值還是早期的絕對路徑,
讀取時都會換算成 R2 上的同一個鍵值(ADR-0007)。

### 3. 部署並驗證

照上面「第一次部署」的第 4、5 步。另外抽查幾張**舊單據**的影像打得開、
舊的匯出紀錄下載得到。都沒問題之後,本機的 `uploads/`、`exports/`、`db.sql`
留一份當備份。

### 4. 收掉舊的雲端中繼站

中繼站(ADR-0009)已退役,程式碼也移除了,但 Cloudflare 上那個 Worker 還在跑:

1. Cloudflare 後台 → Workers & Pages → 刪掉中繼站那個 Worker
2. 刪掉它用的 KV namespace(先確認裡面是空的 —— 有東西代表還有照片沒被拉回,
   那是憑證唯一的副本,先下載下來)
3. 本機 `.env` 裡的 `RELAY_URL` / `RELAY_SECRET` / `RELAY_PULL_TOKEN` 可以刪掉

Tailscale 也不再需要;手機上舊網址的主畫面捷徑記得刪掉,免得開到連不上的舊站。

---

## 例行事項

### 改了程式之後

push 到 GitHub,Vercel 自動部署。

**有新的 migration 時,先套用再部署**(conventions 第 3 節:產出的 SQL 要人工看過,
所以不自動套):

```powershell
# .env 的 DATABASE_URL 換成 Neon 的 Direct 連線字串
pnpm db:migrate
```

新增欄位這類「舊程式也能跑」的變更,先套 migration 再 push 就不會有空窗。

### 備份(還沒自動化)

免費方案**不保證自動備份**,而這裡放的是報帳憑證。建議每個月月結後做一次:

| 內容 | 怎麼備 |
|---|---|
| 資料庫 | `pg_dump "<Neon Direct 連線字串>" --no-owner > backup-YYYY-MM.sql` |
| 影像與匯出檔 | Cloudflare 後台可以逐一下載;量大時用 rclone 之類的 S3 相容工具把整個 bucket 同步到本機(用同一組 R2 金鑰) |

Neon 另有「時間點還原」可以救誤刪,但保留期間依方案而定,不能當成備份。

### 重設密碼

- 自己改:`/account`
- 管理者幫別人重設:導覽列「使用者」頁
- 沒有任何管理者登得進去:在自己電腦上,`.env` 的 `DATABASE_URL` 指向 Neon(Direct),
  跑 `pnpm user:password -- --email you@example.com`

### 換掉密鑰

| 外洩或懷疑外洩 | 怎麼換 | 影響 |
|---|---|---|
| `SESSION_SECRET` | Vercel 改環境變數 → Redeploy | 所有人被登出,重新登入即可 |
| R2 的 Access Key | Cloudflare 建新 token → Vercel 換 `R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY` → Redeploy → 刪舊 token | 換的過程中上傳與看圖會短暫失敗 |
| `GEMINI_API_KEY` | AI Studio 建新金鑰 → Vercel 換 → Redeploy → 刪舊金鑰 | 換的過程中辨識會失敗,可按「重新辨識」 |
| Neon 密碼 | Neon 後台重設 → Vercel 換 `DATABASE_URL` → Redeploy | 換的過程中整站短暫不能用 |

手機遺失:到 `/account` 改密碼不會讓舊的登入失效(session 是簽章 cookie,效期 30 天)。
要立刻讓遺失的手機登出,換 `SESSION_SECRET`。

---

## 疑難排解

| 症狀 | 先看這裡 |
|---|---|
| 網頁開不起來 / 500 | Vercel → Deployments → 該次部署的 Logs。環境變數缺漏會在啟動時列出是哪幾個 |
| 第一次打開很慢 | Neon 從休眠喚醒,一兩秒,正常 |
| 上傳卡在「上傳照片中」或顯示「照片上傳失敗」 | R2 的 CORS:網址有沒有列進 `AllowedOrigins`(含 `https://`、結尾不要 `/`)、`AllowedMethods` 有沒有 `PUT`、`AllowedHeaders` 有沒有 `content-type` 與 `if-none-match` |
| 「影像還沒上傳完成」 | 照片沒傳到 R2 就送出了(網路中斷)。重新選檔再送一次 |
| 上傳後一直「辨識中」 | Gemini 免費額度慢的時段,一張要等到一分鐘左右,可以先離開頁面,辨識會繼續。超過 6 分鐘,明細頁會出現「辨識好像卡住了」與「重新辨識」按鈕。常發生的話看 Vercel 的 function logs(搜尋 `[辨識]`) |
| 辨識失敗、訊息有「429」或「quota」 | Gemini 免費額度的每分鐘上限。系統會排隊(同時 4 張)並等一陣子再試,還是失敗就等一分鐘按「重新辨識」。訊息是「排隊太久」時,代表一次傳太多張,直接按「重新辨識」 |
| 明細頁影像是破圖 | R2 金鑰失效,或這張影像沒搬上 R2(舊資料 → 重跑 `pnpm storage:push`) |
| 匯出失敗:「第 N 列的影像讀不到」 | 那張單據的影像不在 R2。匯出會整批取消(不會產生少一張憑證的 zip),補上影像後重試 |
| 匯出逾時 | 該月影像太多、太大,超過 function 的執行時間。這是已知限制(見 roadmap),要把 zip 改成串流打包才能解 |
| 「登入失敗太多次」 | 同一個 email 15 分鐘內錯 5 次。等訊息上寫的分鐘數;急的話在 Neon 的 SQL Editor 執行 `delete from login_attempts where email = '你的 email';` |
| 離線頁打不開 | 有沒有在**線上**開過一次(service worker 要先安裝) |
| 離線存的單據沒送出 | 打開 App 任一頁會自動送;或到離線頁按「立即送出」看錯誤訊息 |
| 部署失敗:環境變數驗證失敗 | 訊息會列出是哪個變數。常見:R2 四個變數只設了一部分、`GEMINI_API_KEY` 貼錯字串 |

---

## 本機模式(開發、自架)

同一份程式也能整套跑在自己電腦上:資料庫用 Docker、檔案存磁碟。
`.env` 的四個 `R2_*` 留空就是這個模式。

### 開發

```powershell
pnpm install
cp .env.example .env          # 填 GEMINI_API_KEY
docker compose up -d db       # 只起資料庫(host port 5433)
pnpm db:migrate
pnpm db:seed
pnpm dev                      # http://localhost:3000
```

port 5433 被別的專案佔用時,改 `docker-compose.yml` 的對外 port 與 `.env` 的
`DATABASE_URL`。

要驗會寫資料的流程時**另開一個測試資料庫**,不要拿有真實單據的資料庫測
(conventions 7d)。

### 整套容器(自架)

```powershell
docker compose up -d --build                  # db + web
docker compose run --rm tools pnpm migrate    # 建表
docker compose run --rm tools pnpm seed       # 預設分類
docker compose run --rm -e NEW_PASSWORD='...' tools pnpm user:password -- --email you@example.com --role admin
```

影像與匯出檔在專案目錄的 `uploads/`、`exports/`(掛進容器)。這個模式下電腦要開著
才能用,手機要能連到這台電腦(同一個 Wi-Fi,或自己架 VPN/反向代理)——
也就是 ADR-0010 之前的使用方式。

容器與 `pnpm dev` 會搶 port 3000,要開發先 `docker compose stop web`。

### 舊的 Windows 工作排程(已淘汰)

`scripts\install-autostart.ps1` 是容器化之前用來開機自動啟動 web 與 worker 的。
worker 已經不存在,這支腳本不要再用;裝過的話在「工作排程器」把
`expense-receipts-*` 的工作刪掉。
