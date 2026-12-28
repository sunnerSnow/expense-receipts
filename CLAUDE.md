# expense-receipts — AI Agent 工作規範

公司報帳單據管理(自用,不商品化):拍照上傳 → 辨識(QR 優先/AI 補位)→ 分類 → 依日期區間匯出。

## 架構地圖

```
apps/web        Next.js 15 PWA:頁面 + route handlers(只做 IO 與組裝)。
                部署在 Vercel;AI 辨識(after)與匯出也在這裡跑(ADR-0010)
                lib/recognizer/ 是辨識供應商的 adapter(目前 Gemini,見 ADR-0004)
packages/core   業務邏輯(純函式,禁止 import 任何 IO)—— QR 解析、扣抵判斷、
                狀態機、收件規則、登入次數限制、當日上限、日期區間、AI 辨識的提示詞/輸出 schema/結果驗證
packages/db     Drizzle schema + migrations + seed
packages/config zod 環境變數驗證(parseEnv)+ 路徑解析(resolveFromRepoRoot)
packages/storage 檔案儲存(FileStore):Cloudflare R2 或本機磁碟,由環境變數決定
                (node 專屬;影像與匯出檔一律經它讀寫,見 ADR-0010)
packages/auth   密碼雜湊(scrypt;只有 node 端會用,不可被 core 依賴)
packages/intake 建立 AI 單據與批次掃碼單據的唯一入口(確認影像已上傳 + 建空殼 + 開始辨識;
                node 專屬,DB/儲存空間/辨識由呼叫端注入)
```

依賴方向:apps → core / db / config / storage / auth / intake,
intake → core / db / storage,storage → core / config,以及 config → core
(`resolveStoredFile` 要用 core 的 `toStorageKey`,見 ADR-0007)。**core 不依賴任何
東西**,依賴圖保持 DAG;db 與 core 互不依賴(共用 enum 手動同步,見 conventions
第 4 節)。

## 鐵律(違反 = 資料正確性或憑證合規事故,任何情況不可違反)

1. 業務邏輯只寫在 `packages/core`;apps 層只做取資料→呼叫 core→寫資料
2. 單據狀態一律走 core 的 `canTransitionStatus()`;`pending_review → confirmed → exported`
   單向,唯一的例外是整批解開已匯出的(`canReopenExported()`,ADR-0014);禁止直接 `UPDATE receipts.status` 跳關
3. AI 辨識(source='ai')的單據一律落在 `pending_review`,不得直接 confirmed;
   QR 解析(source='qr')可直接 confirmed。辨識工作狀態走 `recognition_status`
   欄位,與 `status` 狀態機分離 —— 辨識回填欄位時不得碰 `status`。
   「不列入報帳」(`excluded_from_report`)同樣是獨立旗標,不是狀態機的一關
4. `receipts_invoice_number_unique` 部分唯一索引(發票號碼去重)不可移除
5. 已匯出(exported)的單據不可修改、不可刪除,要改先整批解開(ADR-0014);
   `export_batches` 只允許 INSERT,舊的匯出檔不刪、不覆寫
6. 單據影像是報帳憑證:只增不刪、不可覆寫,刪除單據紀錄也要保留影像檔;
   已經建單的 id 不得再發上傳網址。影像/匯出檔的位置一律存**相對鍵值**,
   讀寫一律經 `packages/storage` 的 `FileStore` —— 不得直接
   `readFile(row.imagePath)`(舊資料是絕對路徑,見 ADR-0007;儲存可能在 R2,見 ADR-0010)
7. 已套用的 migration 不可修改
8. 密鑰(GEMINI_API_KEY、SESSION_SECRET、R2_SECRET_ACCESS_KEY 等)只從環境變數讀,不得寫死、不得出現在 log
9. 密碼一律經 `packages/auth` 的 scrypt 雜湊後才進 DB;`password_hash` 為 NULL
   的帳號不得登入(見 ADR-0006)。登入失敗訊息不得分辨帳號是否存在;
   登入次數限制不得移除(登入頁在公網上,見 ADR-0010)

## 修改架構前必讀

- 動到資料模型 → [docs/domain-model.md](docs/domain-model.md) + 相關 ADR
- 違反現行 ADR 的修改:先寫新 ADR 取代舊的(用 `/new-adr`),再動程式碼
- 功能不在 [docs/roadmap.md](docs/roadmap.md) 當前 Phase 內 → 先跟使用者確認,不要順手做

## 常用指令

```bash
pnpm dev          # Next.js dev server(本機模式:連 docker compose 的資料庫、檔案存磁碟)
pnpm typecheck    # 全 workspace 型別檢查
pnpm test         # 全 workspace 測試(vitest)
pnpm db:generate  # schema 變更 → 產生 migration(產出的 SQL 要人工 review)
pnpm db:migrate   # 套用 migrations
pnpm db:studio    # Drizzle Studio 瀏覽資料
pnpm storage:push # 把本機 uploads/ 與 exports/ 的既有檔案搬上 R2(可重跑,只增不刪)
```

## 完成定義(DoD)

- `pnpm typecheck` 與 `pnpm test` 全綠
- `packages/core` 新增的公開函式有單元測試
- 做了新的架構判斷 → 已寫入 ADR;新慣例 → 已寫入 docs/conventions.md

## Agent skills

### Issue tracker

Issue 放在 GitHub Issues(`sunnerSnow/expense-receipts`),用 `gh` CLI 操作。見 `docs/agents/issue-tracker.md`。

### Triage labels

使用預設的五個標籤:needs-triage / needs-info / ready-for-agent / ready-for-human / wontfix。見 `docs/agents/triage-labels.md`。

### Domain docs

Single-context:詞彙表是 `docs/domain-model.md`,決策紀錄在 `docs/adr/`。見 `docs/agents/domain.md`。
