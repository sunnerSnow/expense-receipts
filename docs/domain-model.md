# Domain Model

隨時反映現狀的系統地圖。動到資料模型時同步更新這份文件。

## 實體

```
users ──< receipts >── categories
              │
              └──>── export_batches(nullable,匯出後回填)
```

### users

系統使用者。`role`:admin(可匯出、看全部)/ member(上傳與管理自己的單據)。

### categories

會計科目式分類,可自訂。預設清單見 `packages/core/src/categories.ts`,
由 db seed 寫入;AI 分類建議以 DB 現行清單為準。

### receipts(核心表)

一張單據一列。關鍵欄位:

| 欄位 | 意義 |
|---|---|
| `context` | company / personal —— 個人模式的門,目前一律 company |
| `doc_type` | einvoice / triplicate / duplicate / cash_register / receipt / foreign / other。**畫面上只分兩類**:國外單據(foreign)與發票(其餘全部),歸類在 core 的 `docTypeGroup`。細分由掃碼與 AI 填,用於扣抵判斷與匯出清單;使用者改類型時同一類保留原細分(`docTypeForGroup`) |
| `source` | qr(QR 解析)/ ai(雲端 vision 辨識)/ manual(手動 key) |
| `status` | pending_review → confirmed → exported(單向;已匯出的可整批解開,ADR-0014) |
| `invoice_number` | 發票號碼;部分唯一索引做去重(NULL 不受限,收據可無號碼) |
| `amount` / `tax_amount` | 含稅總額 / 稅額,numeric(12,2);**國外單據存原幣**,幣別看 currency。**國外單據不記稅額**(一律 NULL,規則在 core 的 `taxAmountApplies`;辨識回填與人工編輯都遵守) |
| `deductibility` | deductible / expense_only / review,由 core 的 assessDeductibility 判定;`COMPANY_TAX_ID` 未設定時有買方統編的統一發票一律 review |
| `image_path` | 憑證影像在儲存空間(R2 或本機磁碟,ADR-0010)裡的**相對鍵值**,如 `<uuid>.jpg`;只增不刪、不可覆寫。早期資料存的是絕對路徑,讀取時由儲存層正規化,兩種格式永久並存(ADR-0007) |
| `reopened_from_batch_id` / `reopened_at` | 從哪一批解開的、什麼時候(ADR-0015);`updated_at` 還等於 `reopened_at` 就是沒改過,整批都沒改過可以取消解開。重新匯出或取消後清掉 |
| `excluded_from_report` | **不列入報帳**:單據與影像留著,但不算進統計、匯出也不帶走。與 `status` 無關,可來回切換;已匯出的不可改 |
| `seller_name_zh` | 賣方名稱的繁體中文(AI 翻的,給人看);`seller_name` 是招牌名原文(不含店號、分店、公司名);店名一樣時沿用既有的寫法與中文名,不會換成別的店名(ADR-0013),這張實際讀到的在 `raw_data`。匯出清單兩個都帶:「賣方名稱」是原文,「賣方名稱(中文)」是這一欄。店名被人改過就清掉 |
| `line_items` | 單據上的品項明細 `[{name, translation, amount}]`(AI 辨識讀出來的;name 是原文,translation 是繁體中文翻譯、原文已是中文時為 null;amount 讀不出為 null、折扣為負數;`nonMeal: true` = AI 判斷不是吃喝的東西,購物袋不算)。只在明細頁顯示供核對,**不進匯出清單**;重新辨識時整份換掉;目前不能手動編輯 |
| `raw_data` | 辨識原始資料(QR 原文,或 AI 的供應商/模型/token 用量/回傳 JSON),追溯用 |
| `recognition_status` | none / queued / succeeded / failed —— AI 辨識的進度,與 `status` 分離 |
| `recognition_error` | 辨識失敗原因(給人看的訊息) |
| `recognition_warnings` | 需人工核對的提示清單,由 core 的 `normalizeRecognition` 產出 |

### app_settings

全系統共用的設定,只有一列。目前沒有在用的欄位:`daily_limit` 是舊的單一台幣上限,
已由 `daily_limits` 取代(migration 0009 搬過去),欄位留著不刪。

### daily_limits

當日上限。只有 `USD` 那一列有作用(美金,`amount` > 0),沒有那一列 = 沒設上限。
其他幣別的列是舊制留下的,不再讀取。見下方「當日上限」。

### exchange_rates

查過的歷史匯率(ADR-0012),主鍵 `(date, currency)`。`per_usd` = 1 美金等於多少這個幣別;
`rate_date` 是實際公布日,假日時早於 `date`。只是快取,清空了會再查。

### export_batches

一次匯出一列。**只允許 INSERT**(鐵律 5)—— 因此流程是「先產檔 → 再插入帶
路徑的批次紀錄」,不是「先建空批次 → 事後 UPDATE 補路徑」。

| 欄位 | 意義 |
|---|---|
| `period_start` / `period_end` | 這一批涵蓋的日期區間,兩端都包含(使用者自訂,見 ADR-0011)。改成自訂區間之前的舊批次是 NULL |
| `period_year` / `period_month` | 起日的年月(舊欄位,NOT NULL)。`period_start` 是 NULL 的舊批次才代表整個月 |
| `file_path` | CSV 清單的相對鍵值(相對於 `EXPORT_DIR`,如 `2026-07/報帳清單_2026-07.csv`);早期資料是絕對路徑,讀取時正規化(ADR-0007) |
| `image_zip_path` | zip 的相對鍵值:CSV 清單 +「收據照片」資料夾,照片以清單編號開頭;清單依日期、商店、發票號碼排(舊批次只有照片、沒有資料夾)(該批完全沒有影像時為 NULL) |
| `receipt_count` | 這批單據筆數 |
| `currency_totals` | 各幣別小計,如 `{"TWD":"1373.00","THB":"547.00"}`;不換算 |

被匯出的單據回填 `export_batch_id` 並轉 exported。批次 INSERT 與單據狀態轉換
在**同一交易**內,不會出現「單據已匯出但查不到批次」或反之。

## 狀態機

```
pending_review ──確認──▶ confirmed ──匯出──▶ exported
                             ▲                  │
                             └──整批解開(ADR-0014)┘
```

- 往前走的規則唯一出口:`packages/core` 的 `canTransitionStatus()`;解開問 `canReopenExported()`,
  同一批全部回到 confirmed 並清掉 `export_batch_id`,批次紀錄與檔案留著;
  整批都沒改過時可以取消解開(`canUndoReopen()`,ADR-0015)
- source='qr' 建立時直接 confirmed(QR 資料 100% 準確);例外:批次上傳掃到的停在 pending_review,等人一起審
- source='manual' 建立時直接 confirmed(上傳者當場輸入即已核對,自用免二次確認)
- source='ai' 一律從 pending_review 開始,必經人工確認才 confirmed

### AI 辨識流程(source='ai')

`status` 與 `recognition_status` 是兩條獨立的軸:前者是帳務生命週期,後者是辨識
的進度。辨識流程只寫後者與欄位內容,永遠不碰前者。

```
手機        向 web 要上傳目的地 → 影像直傳儲存空間(不經過 web)
建單(web)  確認影像已在儲存空間 → 建空殼單據(amount=0、invoice_date=NULL)
            status=pending_review、recognition_status=queued
辨識(web)  回應送出後執行(after):讀影像 → Gemini → core normalizeRecognition
            成功:回填欄位 + recognition_status=succeeded(+ warnings)
            失敗:recognition_status=failed + recognition_error
            暫時性錯誤在同一次執行內重試,用盡才算失敗
人工        核對 warning 清單 → 修正 → 確認入帳(confirmed)
```

掛在 `queued` 超過 6 分鐘視為孤兒(執行辨識的 function 被平台中止),明細頁開放
「重新辨識」—— 判斷在 core 的 `isRecognitionStale`,依據是 `updated_at`。

確認入帳的前置條件(`confirmReceipt`):非 queued、有日期、金額不為 0 ——
缺日期的單據會落在所有日期區間之外,匯出撈不到,不可入帳。

### 不列入報帳(`excluded_from_report`)

拍了才發現是私人消費、公司不給報的項目,或同一筆消費的第二張憑證時用。
它回答的是「這張算不算數」,不是流程走到哪 —— 所以是獨立旗標,**不是狀態**:

- 可以來回切換,不動 `status`;待確認與已確認的單據都能設
- 每天的合計不計入(當日報帳仍然列出)
- 匯出不帶走:可否匯出的唯一出處是 core 的 `isExportable()`
  (已確認 + 列入報帳 + 尚未被任何批次帶走)
- 已匯出的單據不可改(鐵律 5,`canChangeReportInclusion()`)。不列入的單據不會被
  匯出,所以 exported 的單據這個旗標必為 false
- 發票號碼去重照常生效:不列入的單據仍然佔著它的發票號碼

### 當日上限(`daily_limits`)

公司對「同一天可以報多少」的規定(例如每天 150 美金)。它是**提醒,不是鎖**:

- **上限只有一個數字,以美金計**(ADR-0012):一天裡所有幣別用單據當天的匯率換成美金,
  加起來比。只有管理者能改
- 合計只算**列入報帳的單據**(所有狀態都算,待確認的也是花掉的錢);剛好等於上限不算
  超過。規則只有一個出處:core 的 `summarizeDailySpend()`,伺服器與瀏覽器用同一個函式
- 超過時,超出的美金也用同一個匯率換回當天的原幣(`overByCurrency`),方便對照單據決定
  剔掉哪幾張;有好幾個幣別時是同一筆超出的不同說法,不能相加
- 查不到匯率的幣別不算進合計,那一天標成「無法判斷」(`isUncertain`),不當成沒超過
- 超過的日子會在單據列表、當日報帳(`/receipts/daily`)、匯出頁提醒。使用者在
  當日報帳取消打勾(打勾 = 列入)把金額壓回來 —— 用的就是上面那個旗標,
  沒有另外的狀態。儲存後,不列入的排到當天最下面
- 當日報帳可以自動挑出最接近、不超過上限的組合,同一間店(只看店名)最多一張,規則在
  core 的 `pickForDailyLimit()`。整天的單據都拿來重新組合,
  包括已經不列入的。只是預覽,人按「確認」才生效,按取消就回到原本的勾選
- **不擋任何動作**:不勾、照樣匯出也可以。只是超過時要先勾
  「我知道」才匯出(伺服器端會重算並檢查,不只靠畫面)
- 已匯出的單據照樣算進當日合計(那筆錢確實報了),但不能再改

### login_attempts

登入嘗試紀錄,給登入次數限制用(ADR-0010:登入頁在公網上)。判斷規則在 core 的
`assessLoginThrottle`:同一 email 15 分鐘內失敗 5 次、或同一 IP 失敗 20 次就暫時擋下。
`email` **不是外鍵** —— 不論帳號存不存在都記錄,這張表不能用來判斷哪些 email 有帳號。
每次嘗試在比對密碼**之前**就先寫入(先寫入再計數,並行請求才擋得住);被擋下的嘗試
當場刪掉,登入成功時清掉該 email 的紀錄,超過一天的在下次有人嘗試登入時順手清掉。

## 多幣別(海外出差)

`amount` 存**單據上的原幣金額**,不換算。因此:

- `summarizeReceipts()` 依 currency 分組:台幣總額(`totalCents`)與分類小計
  **只含台幣**,外幣走 `byCurrency` 另外列出。340 泰銖不能當 340 台幣加總。
- `deductibility` 對國外單據一律 `expense_only`(國外消費無台灣進項稅可扣抵)。
- 台灣專屬的欄位驗證(8 碼統編、2 字母+8 數字發票號碼、5% 營業稅比例)只在
  `currency === 'TWD'` 且 `doc_type !== 'foreign'` 時套用 —— 泰國 VAT 是 7%、
  統編 13 碼,硬套只會製造假警告。
- **統計與匯出不換算台幣**(當日上限會換成美金比較,見 ADR-0012):畫面一律顯示原幣。要在報表/匯出
  自動換算需先決定匯率來源(實際刷卡金額 / 月平均匯率 / 會計指定),見 roadmap。

## 不變量(依執行強度排序,見 engineering-playbook 第二節)

| 不變量 | 下沉層級 |
|---|---|
| 發票號碼不重複入帳 | DB 部分唯一索引 `receipts_invoice_number_unique` |
| 狀態不跳關、不回頭(整批解開除外) | core `canTransitionStatus()`、`canReopenExported()` + 單元測試 |
| exported 單據不可改 | core 檢查(Phase 3 實作時加 DB trigger 評估) |
| 分類/來源/狀態值合法 | Drizzle text enum + TypeScript 型別 |
| 影像只增不刪、不可覆寫 | 刪除 API 不碰檔案;已建單的 id 不發上傳網址、本機上傳端點回 409;`FileStore` 介面沒有刪除方法 |
| 單據一定有憑證 | 建單前 `findUploadedImage()` 向儲存空間確認影像存在且大小合法 |
| 批次動作不會動到已確認或已匯出的 | 確認、刪除、不列入、重新辨識的條件都帶 `status='pending_review'`;統一店名帶 `status<>'exported'` |
| AI 結果不會直接入帳 | 辨識的更新語句從不寫 `status`;確認動作另有前置檢查 |
| 外幣金額不被當台幣加總 | core `summarizeReceipts()` 依 currency 分組;台幣總額不含外幣 |
| 辨識中的單據不被人工覆寫 | server action 檢查 `recognition_status='queued'` 就拒絕編輯/確認 |
| 單據不被重複匯出 | 撈取條件 `status='confirmed' AND export_batch_id IS NULL` + 交易內再以 status 為條件更新 |
| 不列入報帳的單據不被匯出、不計入統計 | core `isExportable()` + 撈取條件 `excluded_from_report = false`;統計前先濾掉 |
| 超過當日上限不會悄悄被匯出 | 匯出動作重算 `checkDailyLimit()`,有超過或無法判斷、且沒帶「我知道」就拒絕 |
| 密碼不能被無限次猜測 | core `assessLoginThrottle()`,在比對密碼前先登記再計數;紀錄存 DB |
| 匯出批次與單據狀態一致 | 兩者同一交易;更新筆數不符即回滾整批 |
