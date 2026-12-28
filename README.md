# expense-receipts — 公司報帳單據管理

拍照上傳發票/收據 → 自動辨識 → 分類 → 依日期區間匯出給會計。自用工具,不商品化。

跑在雲端(Vercel + Neon + Cloudflare R2,見 [ADR-0010](docs/adr/0010-cloud-hosting-vercel-neon-r2.md)):
不用開電腦,手機有訊號就能拍照、辨識、核對、匯出。

## 核心概念:辨識分兩層,AI 是最後手段

| 單據 | 辨識方式 | 成本 |
|---|---|---|
| 電子發票證明聯 | 客戶端解析 QR code(`packages/core` 的 `parseEInvoiceQr`) | 免費、100% 準確,直接入帳 |
| 手開發票、收銀機發票、收據、國外單據 | Gemini vision + structured output(`apps/web/lib/recognizer`) | flash 模型有免費額度,結果進「待確認」 |

電子發票證明聯左側 QR code 內含發票號碼、日期、金額、買賣方統編與品項,
解出來就是結構化資料,不需要任何 AI。

## 快速開始(本機開發)

需求:Node.js 22+、pnpm 10、Docker(跑 PostgreSQL)。

```bash
pnpm install
cp .env.example .env          # 填入 GEMINI_API_KEY(COMPANY_TAX_ID 選填;R2_* 留空 = 檔案存本機磁碟)
docker compose up -d db       # PostgreSQL 17,host port 5433(避開 booking-crm 的 5432)
pnpm db:migrate               # 套用 migrations
pnpm db:seed                  # 預設分類 + admin 使用者(會印出開發用密碼)
pnpm dev                      # Next.js dev server(http://localhost:3000)
pnpm url                      # 手機要連開發機的話,用這個查網址
```

部署到雲端、從舊的本機版搬資料、備份,見 [docs/operations.md](docs/operations.md)。

### 帳號與密碼

登入需要 email + 密碼(scrypt 雜湊,見 [ADR-0006](docs/adr/0006-password-auth.md))。
`password_hash` 為 NULL 的帳號**不能登入** —— 這是安全預設值,不是後門。

有了第一個管理者帳號之後,**日常增減使用者請用網頁**:登入後導覽列的「使用者」
(僅管理者可見)可以新增帳號、重設密碼、切換權限,產生的密碼會顯示一次讓你轉達。

下面的 CLI 留給「還沒有任何管理者帳號」的開機情境:

```bash
# 建立帳號(密碼用環境變數傳,不會留在 shell 歷史)
NEW_PASSWORD='一句夠長的密碼' pnpm user:password -- --email you@company.com --name 你的名字 --role admin

# 不給 NEW_PASSWORD 就會隨機產生一組並印出來(只印一次)
pnpm user:password -- --email member@company.com
```

使用者自己改密碼在 `/account`。沒有「忘記密碼」寄信重設 —— 沒有寄信管道,
管理者用上面的指令重設更直接。

### 用手機操作

用手機瀏覽器開部署後的網址,「加入主畫面」之後像 App 一樣用。

- **有訊號**:「＋ 上傳」拍照或選相簿。電子發票會當場掃條碼直接入帳;
  其他單據交給 AI 辨識,幾秒後核對、確認入帳
- **沒訊號**(飛機上、地下室):用「離線拍收據」(`/receipts/new/offline`)——
  照片與備註先存在手機裡,有網路時打開 App 就自動送出(ADR-0008)。
  **這一頁要先在有網路時開過一次**,service worker 才裝得起來
- **這張不報帳**:明細頁按「不列入報帳」。單據與影像留著,但不算進月統計、
  月結匯出也不帶走;隨時可以改回來

開發時要用手機連自己電腦上的 dev server:同一個 Wi-Fi 下跑 `pnpm url` 取得網址。
`next dev` 自己印的 Network 網址在有 WSL / Docker 虛擬網卡的機器上常是連不到的
`172.x` 位址,所以用 `pnpm url` 而不是照抄它。

## 常用指令

```bash
pnpm dev          # Next.js dev server(開發用)
pnpm build        # production build(Vercel 會自己建;本機只有驗證時才需要)
pnpm start:web    # production 網頁伺服器(本機自架、不用 Docker 時)
pnpm url          # 印出手機可連開發機的網址(DHCP 換 IP 後就跑這個)
pnpm user:password # 建立帳號或重設密碼(見上方)
pnpm storage:push # 把本機 uploads/ 與 exports/ 的既有檔案搬上 R2(搬遷用,可重跑)
pnpm typecheck    # 全 workspace 型別檢查
pnpm test         # 全 workspace 測試(vitest)
pnpm db:generate  # schema 變更 → 產生 migration(產出的 SQL 要人工 review)
pnpm db:migrate   # 套用 migrations
pnpm db:seed      # 寫入預設分類與 admin 使用者
pnpm db:studio    # Drizzle Studio 瀏覽資料
```

## 架構

```
apps/web          Next.js 15 PWA:拍照上傳、QR 解析(客戶端)、待確認、分類、報表、月結匯出。
                  AI 辨識(lib/recognizer 是供應商 adapter)與匯出檔產生也在這裡跑
packages/core     業務邏輯(純函式,禁止 IO):QR 解析、扣抵判斷、狀態機、收件規則、
                  登入次數限制、AI 辨識的提示詞/輸出 schema/結果驗證、預設分類
packages/db       Drizzle schema + migrations + seed
packages/config   zod 環境變數驗證(parseEnv)+ 路徑解析
packages/storage  檔案儲存(Cloudflare R2 或本機磁碟,由環境變數決定)
packages/intake   建立 AI 單據的唯一入口(上傳頁與離線建單共用)
packages/auth     密碼雜湊與隨機密碼產生(scrypt;只有 node 端會用)
```

依賴方向:apps → core / db / config / storage / auth / intake。core 不依賴任何東西,
db 與 core 互不依賴。

## 資料流

```
拍照 ──▶ 客戶端 jsQR 解碼 ──▶ 影像直傳儲存空間(不經過伺服器)
          ├─ 解到電子發票 QR ──▶ parseEInvoiceQr ──▶ 直接入帳(confirmed)
          └─ 解不到 ──▶ 建單(辨識中)──▶ 回應送出後送 Gemini 辨識
                                        └──▶ 待確認(pending_review)+ 核對提示
                                                 ──人工核對──▶ confirmed
匯出 ──▶ 選起訖日 ──▶ 當場產 CSV 清單 + 憑證影像 zip ──▶ 單據標記 exported(鎖定)
          (「不列入報帳」的單據不計入統計,也不會被帶走)
```

單據狀態機:`pending_review → confirmed → exported`;已匯出的要改,整批解開回到 confirmed 再重匯(ADR-0014)。

## Roadmap(摘要)

- **Phase 0 — 骨架** ✅:monorepo、schema、QR 解析器、制度文件
- **Phase 1 — 可日常使用** ✅:拍照上傳、QR 解析入帳、手動分類、單據列表與月統計
- **Phase 2 — AI 辨識** ✅:Gemini 辨識非電子發票單據、統編比對、分類建議、待確認流程
- **Phase 3 — 月結匯出** ✅:CSV 清單 + 影像 zip、各幣別小計、匯出批次鎖定
- **搬上雲端 + 不列入報帳** ✅(2026-12):Vercel + Neon + R2,不用開電腦;單據可標記不列入報帳
- **擱置**:個人記帳模式、載具同步(財政部 API 僅限公司申請,已決定不走)、簽核流程

完整版見 [docs/roadmap.md](docs/roadmap.md)。

## 文件

| 文件 | 內容 |
|---|---|
| [CLAUDE.md](CLAUDE.md) | AI Agent 工作規範與鐵律 |
| [docs/operations.md](docs/operations.md) | 雲端部署、從本機搬資料、備份、疑難排解 |
| [docs/roadmap.md](docs/roadmap.md) | 各 Phase 範圍與刻意不做的事 |
| [docs/domain-model.md](docs/domain-model.md) | 資料模型與不變量 |
| [docs/conventions.md](docs/conventions.md) | 程式碼慣例與紅線 |
| [docs/adr/](docs/adr/README.md) | 架構決策紀錄(為什麼這樣設計) |
| [docs/engineering-playbook.md](docs/engineering-playbook.md) | 可移植的工程制度(承襲自 booking-crm) |
