# Conventions(現行規則)

ADR 記歷史,這裡記「現在怎麼寫」。慣例成形時更新。

## 1. 分層

- 業務邏輯(判斷、轉換、計算)寫在 `packages/core`,一律純函式 + 單元測試
- `apps/web` 的 route handler / server action 只做:取資料 → 呼叫 core → 寫資料
- 沒有常駐的背景程序(ADR-0010):AI 辨識在回應送出後用 `after()` 執行
  (`lib/receipt-intake.ts` 的 `startRecognition`),月結匯出在 server action 裡當場做完。
  **會呼叫 `after()` 或做長時間工作的頁面與路由要設 `maxDuration`**,否則平台預設的
  執行時間可能不夠
- `after()` 裡的工作**不得丟例外**:回應已經送出,沒有人會接。任何失敗都要落成
  資料庫裡的狀態與一句人看得懂的原因(見 `runRecognition`)

## 1b. 外部 AI 供應商

- 供應商呼叫封在 `apps/web/lib/recognizer/`,實作 `ReceiptRecognizer` 介面;
  換供應商只改 `createRecognizer()`(見 ADR-0004)
- 提示詞、輸出 JSON Schema、回傳驗證一律在 `packages/core`(純函式 + 測試),
  不寫在 adapter 裡 —— 換供應商不該讓台灣單據的驗證規則跟著重寫
- 供應商錯誤只往外傳 `error.message`,不整包拋出(避免金鑰/影像進 log)
- 可重試(限流、逾時、5xx)與確定性失敗要分開:前者丟
  `TransientRecognitionError`,由 `runRecognition` 在同一次執行內退避重試,用盡才寫
  `failed`;後者直接寫 `recognition_status='failed'` 交人工
- 對供應商的呼叫**一定要設逾時**:辨識跑在有執行時間上限的 function 裡,一次掛住的
  呼叫會把重試的時間全部吃掉。重試次數、間隔、逾時三個數字加起來要小於 `maxDuration`
- 掛在 `queued` 超過 `RECOGNITION_STALE_AFTER_MS` 視為孤兒(function 被平台中止),
  開放「重新辨識」。判斷只走 core 的 `isRecognitionStale`;進入 `queued` 時一定要更新
  `updated_at`,逾時判定與辨識的排隊順序都靠它(規則在 core 的 `recognition-pacing.ts`)

- **單據上的年份由 core 換算,不靠模型**:模型只照抄印的年份(`printedYear`),
  `resolvePrintedYear` 依幣別判斷佛曆/民國/日本年號。要支援新的紀年加在那裡

## 1c. 頁面速度

- 執行區域釘在新加坡(`apps/web/vercel.json` 的 `sin1`),跟 Neon 同一區。資料庫搬家時要一起改
- 互不相關的查詢用 `Promise.all` 一起送;列表頁只選要用的欄位,不要整列撈(`raw_data` 很大)
- 看過的頁面在瀏覽器留 30 秒(`staleTimes`)。**改資料的 server action 一定要
  `revalidatePath`**,漏掉會看到舊畫面
- 站內的 GET 表單用 `next/form`,原生 `<form>` 會重新載入整個網站

## 2. 環境變數

- 禁止裸 `process.env.X`;一律經 `@expense-receipts/config` 的 `parseEnv`
- 各 app / 指令稿定義自己的 env schema(web 在 `lib/env.ts`)
- 新增變數時同步更新 `.env.example`(含註解說明用途與哪個 Phase 需要)
- `.env` 只有 monorepo 根目錄一份;root 的 npm scripts 用 `dotenv -e .env --`
  注入(pnpm --filter 會把 cwd 換成 package 目錄,Next/tsx 不會自己往上找)。
  **`build` 也要包** —— `next build` 的 collect page data 階段會真的執行
  server 模組,少了環境變數會在這一步失敗(踩過一次)
- 打包用 webpack(`next build --webpack`),不用 Next 16 預設的 Turbopack:後者下載 Google 字型
  逾時就直接讓 build 失敗(實測 5 次敗 2 次),webpack 會重試
- 路徑類變數(如 `UPLOAD_DIR`)用 `resolveFromRepoRoot()` 解析:pnpm --filter 會把
  cwd 換成 package 目錄,相對路徑會指到不同資料夾
- **成組的變數要嘛全設、要嘛全留空**(R2 的四個):在 schema 的 `superRefine` 擋下
  「只設一半」。只設一半最危險的結果是靜默退回另一種模式(存到不持久的磁碟)
- 雲端部署不讀 `.env`:同名變數設在 Vercel 的 Environment Variables
- `COMPANY_TAX_ID` 是選填(留空 = 不做扣抵比對);env 層把空字串正規化成 `null`,
  下游只判斷一種「沒有值」
- 不要用 `z.string().default(...)`:在目前的 zod 版本經 `parseEnv` 後型別會變成
  `string | undefined`。要預設值就寫進 `.env.example`,schema 保持必填(fail fast)

## 3. 資料庫變更四步

1. 改 `packages/db/src/schema/index.ts`
2. `pnpm db:generate` 產生 migration
3. **人工 review 產出的 SQL**(尤其索引與約束)
4. `pnpm db:migrate` 套用;已套用的 migration 不可再改

## 4. core 與 db 的 enum 同步

db 不 import core(保持互不依賴、migration 工具不用跑 core 的程式碼)。
`doc_type` / `source` / `status` / `deductibility` 的值在兩邊手動同步:

- 唯一真相源:`packages/core/src/receipt.ts` 的 const 陣列
- 改值時必須同步改 `packages/db/src/schema/index.ts` 對應欄位的 enum,並出 migration
- 同樣規則適用 `recognition_status`(`RECOGNITION_STATUSES`)

## 4b. 匯出

- 匯出與解開(ADR-0014)一律用資料庫交易包住狀態轉換,
  並以「更新筆數是否等於預期」當成併發保護(`lib/generate-export.ts`)
- 改 `receipts` 一定要一起更新 `updated_at`:能不能取消解開靠它判斷有沒有改過(ADR-0015)
- 產出檔案先寫入儲存空間,成功後才 INSERT 紀錄 —— 讓「紀錄存在」等於「檔案存在」
- 每一批匯出檔放在自己的資料夾(鍵值含隨機字串):同一個月可以匯出不只一次,
  鍵值只用年月會蓋掉前一批的檔案,而批次紀錄改不了
- 匯出少一張憑證就**整批失敗**,不要跳過:交給會計的檔案不能少東西
- 對外提供檔案下載時,位置一律取自 DB、經 `FileStore` 讀取(它會擋路徑逃逸)

### 批次動作(`receipts/review/actions.ts`)

- 畫面上勾了什麼不算數:每個動作的 UPDATE / DELETE 都自己帶狀態條件,不符合的原樣留著,
  並回報有幾張沒處理
- 能不能確認入帳只問 core 的 `confirmBlocker()`,單張與批次共用
- 讀 `recognition_warnings` 給人看的地方都經過 core 的 `reviewWarnings()`;不要加「每張都有」的
  提示,會把真正要看的淹沒

## 4c. 認證

- 密碼雜湊只用 `packages/auth`(Node 內建 scrypt);**不要放進 `packages/core`**
  —— core 會被瀏覽器端 bundle,import `node:crypto` 會編譯失敗
- 密碼規則走 core 的 `validatePassword`,web 表單與 CLI 共用同一套判斷
- 登入失敗一律回同一句話,且帳號不存在時也要跑 `burnPasswordTime`
  (否則回應時間會洩漏帳號是否存在)
- 新增使用者或重設密碼:網頁 `/users`(僅管理者);開機情境用
  `pnpm user:password -- --email x`,密碼用 `NEW_PASSWORD` 環境變數傳
  (引數會留在 shell 歷史)
- **權限檢查每個 server action 都要自己做一次**(`requireAdmin()`),不能只靠頁面擋
  —— server action 是可以被直接呼叫的端點,「畫面上沒有按鈕」不等於「不能被觸發」
- **會讀資料的頁面也要自己呼叫 `requireUser()`**,不能只靠 `(app)/layout.tsx`:用戶端導覽的
  請求可以略過外框,只回頁面本身 —— 沒登入也讀得到(2026-12-23 實測過)。
  `getCurrentUser` 有 `cache`,多呼叫不會多查資料庫
- 產生的密碼只在該次回應顯示一次,不存明碼、不寫 log

## 5. 單據影像

- 存 `UPLOAD_DIR`(預設 `./uploads`,已 gitignore),檔名用 receipt id
- 影像是報帳憑證:任何刪除操作只刪資料列,不刪檔案
- 影像不進 git、不進 log
- 月結匯出產出物存 `EXPORT_DIR`(已 gitignore),路徑記在 `export_batches`

### 5a. 檔案位置一律存「相對鍵值」(ADR-0007)

- **寫入**:存相對於儲存根目錄的鍵值,用 `/` 分隔 ——
  `<uuid>.jpg`、`2026-07/報帳清單_2026-07.csv`。**不要存絕對路徑**,
  專案一換位置(換機器、容器、VPS)就全部失效,而影像是憑證
- **讀取**:一律經 `resolveStoredFile(stored, rootDir)`(`@expense-receipts/config`)
  取得實際路徑。**絕對不要直接 `readFile(row.imagePath)`** —— 資料庫裡
  舊資料是絕對路徑,新資料是鍵值,兩種永久並存
- `resolveStoredFile()` 同時是路徑逃逸防線(拒絕 `..`、磁碟機代號,並確認結果
  落在根目錄內),新增下載/讀檔的 route 不必自己再寫一遍
- 判斷邏輯是 core 的 `toStorageKey()`(純字串,不碰 `node:path`,因為 core 會被
  瀏覽器端 bundle);組路徑的部分在 config

## 6. 金額

- DB 用 `numeric(12,2)`(drizzle 讀出來是 string),台幣單據實務上是整數
- 金額運算在 core 做,以「分」為單位的整數運算或字串比對,避免浮點誤差
- QR 解析出的 `salesAmount` / `totalAmount` 是新台幣整數(16 進位轉換而來)

## 7. 測試

- core 的公開函式必有 vitest 單元測試,測試檔與原始碼同目錄(`*.test.ts`)
- 跑 `pnpm test` = 全 workspace(core、auth、intake、storage 有測試腳本)
- **`pnpm build` 綠不代表 `pnpm dev` 能跑**:dev 會多編一份 edge runtime 的
  `instrumentation`,production build 不會。動到 `lib/env.ts`、`instrumentation.ts`
  或 `packages/config` 時,一定要真的起一次 `pnpm dev` 並開 `/login` 確認 200

## 6a. 樣式

設計方向是**黃框手繪**(跟「會議小幫手」方案 A 同一套語言):鮮黃導覽帶、米色紙張
卡片(頂端一小段黃條)、黑框貼紙標籤、粉圓標題,小幫手是一張有臉的收據。
手繪感留給插圖與標題;表單與數字維持規矩 —— 這仍是單手拿手機核對金額的工具。

- **登入頁例外**:整頁鮮黃、表單是白色收據,不隨深色主題翻轉,所以在 `.login` 裡把 token
  固定成淺色值。GSAP 只用在這一頁(跟滑鼠、登入結果互動的動作);進場與一般動畫用 CSS
- **可以點的東西至少 44px 高**:看起來小的(`.btn-sm`、`a.chip`、頭像)用透明的 `::before`
  把可點範圍撐大;單獨一行的文字連結加 `.link-tap`。句子中間的連結例外
- **每個頁面都要 export `metadata.title`**,只寫頁面名稱(「|報帳單據」由最外層的 layout 補上)
- **不寫內嵌 `style={{...}}`**。所有樣式走 `apps/web/app/globals.css` 的 token 與
  元件 class(`.card` / `.btn` / `.field` / `.chip` / `.banner` / `.item` …)
- 顏色、圓角、陰影只用 CSS 變數,不寫死色碼 —— 深色主題靠 token 覆寫,
  元件本身不進 media query
- **黃色底上的字與線一律用 `--on-y`(固定墨黑),不要用 `--ink`**:`--ink` 在深色
  主題會翻成亮色,放在黃底上就看不到。導覽帶、主要按鈕、有填色的 `.chip` 都是這樣。
  反過來,會跟著主題翻轉的外框用 `--outline`
- **小幫手(`app/_components/Mascot.tsx`)的線條是寫死的墨黑**,只能放在黃色或淺色
  底上。放在一般頁面時由 `--mascot-plate` 在深色主題墊一塊黃色圓底;新的擺放位置
  要記得套(見 `.empty .mascot`)
- 粉圓(`--font-display`)只有一個字重,只用在標題、導覽、按鈕、統計數字;
  內文與表單欄位用系統黑體。要強調請換字級或填色,不要對粉圓加 `font-weight`
- 語意色(綠/黃/紫/紅)與品牌色分開:狀態不是裝飾,`STATUS_CHIP` 之類的對應表
  放 `lib/labels.ts`。`.chip` 用**填色**分狀態(`-fill`),整塊提示用淡底(`-soft`),
  直接當文字的用 `-ink`
- **`.banner` 是直向的 flex**:裡面每個子元素各占一行。一句話裡有粗體或連結時要
  整句包進一個 `<span>`,否則會被拆成好幾行
- 導覽列的寬度是算過的(標誌 + 四個連結 + 上傳 + 頭像剛好塞進 390px);要加項目
  先在手機寬度截圖確認沒被擠出去
- 金額、統編、日期加 `.tnum`(等寬數字),欄位才對得齊
- 新增元件 class 時注意串接權重:`.field > span` 這種型別選擇器(0,1,1)會蓋掉
  `.field-hint`(0,1,0),已踩過一次
- 主要動作用 `.actions-bar` 吸底:手機上影像 + 十幾個欄位會把按鈕推到螢幕外
- **多欄排版一律 `minmax(0, 1fr)`,不要寫 `1fr`**:`1fr` 的下限是 min-content,
  軌道會被裡面的元素撐開而超出卡片。表單控件也要 `min-width: 0`
- **`input[type=date]` 要自己壓平**:原生 chrome 的 min-content 寬度(日期文字 +
  日曆圖示)比半格寬,內部行高又比一般文字高 —— 放進 `.grid-2` 會橫向溢出、
  而且比隔壁的 select 高一截(實測 48.8px vs 44px)。作法是
  `appearance: none` + 固定 `height` + `display: flex; align-items: center`
  (固定高度才鎖得住,flex 是為了讓值仍垂直居中)

## 6b. 期間篩選的預設值

報帳以**一天**為單位:單據列表一天一列、不攤開單據也不分月份,當日報帳
(`/receipts/daily`)預設看最近有單據的那一天。不要加「整個月」的快速選項。
看一段期間的頁面(匯出)不要硬性預設「當月」。報帳是事後行為,
當月往下常常一筆都沒有,畫面看起來就像資料遺失或功能壞掉。規則:

- 預設落在真的有資料的日期:匯出用「還沒匯出的單據」的起訖日
- 切換日期時跳過沒有單據的日子

## 6c. 點進單據再回來,原本的設定要在

- 清單連到單據明細一律用 `lib/return-path.ts` 的 `receiptHref(id, back)`,帶上目前的網址
  (含日期、篩選);確認、刪除、返回都回到那裡。`back` 是網址參數,一律經 `readBack`
  檢查(規則在 core 的 `safeReturnPath`),不可以直接拿去轉址
- 還沒存的勾選記在 `lib/drafts.ts`(只在瀏覽器的記憶體),存檔後清掉
- 只是要核對的東西(品項、照片)用 `ReceiptPeek` 在清單裡原地展開,不要逼人點進去

## 7b. 客戶端的重運算

- 會吃掉主執行緒的同步運算(影像處理、解碼)一律放 Web Worker,不放元件裡。
  jsQR 掃一張手機照片(1200 萬像素)要好幾秒,跑在主執行緒上畫面會整個凍住 ——
  使用者看到的是「按鈕點不動」,而不是「正在處理」
- 處理影像前先縮到夠用的尺寸(QR 偵測每個模組 2~3 像素就夠,不需要原解析度)
- 建不出 worker 時要有退路(直接走伺服器端辨識),不要 fallback 回主執行緒硬算
- 任何等待都要有逾時上限,並且不要讓送出按鈕永遠停在 disabled
- 一件工作一個 worker,做完就關(`new/decode-qr.ts`):共用的話,逾時那一件晚到的結果
  會被下一件收走

## 7c. 不要在 dev server 執行中動它的 .next

對著正在執行的 `next dev` 所用的 `.next` 目錄跑 `pnpm build`、或把它砍掉,會讓
那個 dev server 再也找不到自己的 chunk:**頁面 HTML 還出得來,但所有 JS 變成
`ERR_ABORTED`、React 不會 hydrate**。表面症狀是「按鈕點不動、選了檔案沒反應」,
完全聯想不到根因,曾因此浪費一輪除錯。

要在別人開發中並行驗證時:

```bash
NEXT_DIST_DIR=.next-verify npx next dev -p 3005   # 用另一個輸出目錄與 port
```

`distDir` 已可用 `NEXT_DIST_DIR` 覆寫(見 apps/web/next.config.ts)。

副作用要記得清:Next 會自動把 `<distDir>/types/**/*.ts` 加進
`apps/web/tsconfig.json` 的 `include`。驗證完把那一行拿掉,別讓暫時目錄
進版控。

## 7j. 受控的表單欄位不要配 `<form action>`

React 在 `<form action={...}>` 的 action 完成後會把表單重設回初始值。欄位如果是
受控的(`checked={...}` / `value={...}` 由 state 決定),重設只改到 DOM、state 沒變 ——
資料存對了,畫面上的勾卻不見了(每日明細的勾選框實際踩到)。

受控欄位的表單改成自己接 `onSubmit`:`preventDefault()` 後在 `startTransition` 裡
呼叫 `useActionState` 給的 action(見 `receipts/daily/DayCard.tsx`)。欄位不受控
(`defaultValue` / `defaultChecked`)的表單照常用 `<form action>`。

## 7d. 前端行為要在真實瀏覽器裡驗

`pnpm build` 綠、頁面回 200,都不代表前端真的能動 —— hydration 失敗時兩者都是綠的。
本機沒有瀏覽器自動化套件時,可以用系統 Chrome 的 CDP 直接驗(不必加任何依賴):

```bash
chrome --headless=new --remote-debugging-port=9222 about:blank
# 再用 Node 內建的 fetch + WebSocket 對 CDP 下 Runtime.evaluate
```

至少要驗:目標元素有 `__react*` 屬性(代表已 hydrate)、`Network.loadingFailed`
沒有 script/stylesheet、以及互動後畫面真的變了。

**無頭 Chrome 的 CacheStorage 可能整個不能用**(`caches.open()` 回 `UnknownError`,
連開一個全新的快取都失敗)—— 這時「離線頁從 service worker 快取打開」驗不了,
要驗得用 Docker 跑的正式環境。檔案選取用 CDP 的 `DOM.setFileInputFiles`,
React 受控的 input 要用原生 setter + `input` 事件才會更新 state。
要驗會寫資料的流程時,在同一個 Postgres 容器另開測試資料庫(`createdb`),
web 用環境變數指過去,測完 `dropdb` —— 不要拿真正的單據資料庫測

## 7g. 離線與連線判斷

- **不要用 `navigator.onLine` 判斷「送不送得出去」**。它只說裝置有沒有網路介面;
  連著還沒過登入頁的 Wi-Fi、訊號只剩一格送不出去的時候,它都是 `true`。
  一律用 `isServerReachable()`(`lib/offline-queue.ts`,打 `/api/ping`)
- 離線佇列存 IndexedDB(照片是 Blob,localStorage 放不下),見 ADR-0008
- **補送一定要冪等**:客戶端存檔時就產生 UUID 當 id,伺服器收到重複的回
  `duplicate`。行動網路上「伺服器寫入了但回應沒回到手機」一定會發生,
  少了這層就會出現重複的報帳憑證
- 建立 AI 單據只走 `packages/intake`(web 經 `lib/receipt-intake.ts` 接線),
  上傳頁與離線建單端點共用 —— 多份實作遲早有一邊違反鐵律 3。
  DB 連線、儲存空間、「開始辨識」由呼叫端注入
- **手機佇列的刪除條件只有一個**:伺服器明確回應收到。存檔一律先進 IndexedDB,
  不要寫「直接上傳、失敗才進佇列」的分支
- 手機送出後怎麼處理一律走 core 的 `classifyUploadResponse`:送達才刪;401 與
  5xx/限流/逾時**整輪停下、不標失敗**(不是照片的錯);其他 4xx 才標成失敗讓使用者處理
- service worker(`public/sw.js`)**只讓 `/receipts/new/offline` 一頁離線可用**。
  其他頁面是登入後的伺服器渲染內容,快取起來有隱私疑慮,也會讓人看到過期資料
- **service worker 的 `install` 絕對不能 reject**:一旦失敗整個 SW 會被丟棄、
  註冊消失,連 runtime 快取都沒了。precache 是加分項,要 `.catch()` 掉。
  踩過一次(測試環境的 CacheStorage 壞掉,查了一輪才發現)

## 7h. 檔案儲存與直傳(ADR-0010)

- 讀寫憑證影像與匯出檔**只走 `@expense-receipts/storage` 的 `FileStore`**
  (web 經 `lib/storage.ts` 的 `getStores()`)。不得直接用 `node:fs` 讀寫,也不得在
  呼叫端判斷「現在是 R2 還是磁碟」來分岔邏輯 —— 唯一允許看 `kind` 的地方是本機
  上傳端點(R2 模式下它必須不存在)
- **影像不經過 web**。瀏覽器走三步:`POST /api/uploads` 拿目的地 → `PUT` 照片 →
  建單(只帶 id 與欄位)。不要新增「把影像放進 server action 或 route handler 本文」
  的路徑:平台的請求本文上限約 4.5MB,而憑證不能為了塞進去而縮圖
- 瀏覽器端上傳只用 `lib/upload-client.ts` 的 `uploadImage`(上傳頁與離線佇列共用)
- **建單前一定要確認影像真的在儲存空間**(`findUploadedImage`):伺服器沒親手收過
  影像,不確認就會出現「有單據、沒憑證」。大小上限也在這裡檢查 —— presigned 網址
  擋不了大小
- **影像鍵值由伺服器決定**(core 的 `captureImageKey`:`<id>.<副檔名>`),客戶端不能
  指定路徑。id 必須通過 `isUploadId`
- **已經有單據的 id 不發上傳網址、不收上傳**(鐵律 6:憑證不可覆寫)。
  `/api/uploads` 回 `duplicate` 而不是錯誤 —— 離線佇列重送時靠它知道可以移除
- **上傳目的地一律「只能新建」**:presigned 網址在效期內可以重複使用,只在發網址
  當下檢查擋不住建單之後的第二次 PUT;單據刪除後影像仍保留,只看「有沒有單據」
  也擋不住刪單再重傳。所以 `presignPut` 把 `If-None-Match: *` 納入簽章、寫入憑證
  用 `putNew`、發網址前先看儲存空間有沒有這個鍵值。**不要為了「重傳方便」拿掉其中任何一層**
- 收件規則(格式、大小、UUID、備註長度)前後端共用 core 的 `capture.ts`,
  同一張照片不能「前端說可以、後端說不行」
- presigned 網址的效期越短越好(上傳 5 分鐘、讀取 60 秒),上限寫死在儲存層。
  網址外流等於檔案外流。**回給瀏覽器的轉址不可快取**(網址很快失效,快取住就是破圖)
- 儲存層的錯誤只往外傳狀態碼,不帶回應本文(可能含簽章細節,鐵律 8)
- R2 bucket 的 CORS 要允許網站網域做 `PUT` 並帶 `content-type`、`if-none-match` 標頭,
  否則瀏覽器直傳會被擋(設定寫在 operations.md)

## 7i. 登入頁在公網上(ADR-0010)

- 登入次數限制的判斷只走 core 的 `assessLoginThrottle`;**在比對密碼之前檢查**
- **先登記這次嘗試、再計數**(`beginLoginAttempt`),不是「先查、失敗了才記」:後者在
  並行請求下,一大批請求會在任何失敗被記下來之前全部通過檢查
- 嘗試紀錄**不論帳號存不存在都要寫**(`login_attempts.email` 不是外鍵):只記存在的
  帳號,「會不會被擋」就變成探測帳號的管道(鐵律 9)
- 登入的所有失敗分支回**同一句話**,包括「帳號還沒設定密碼」
- 需要跨請求記住的狀態(次數、鎖定)一律存資料庫,不存模組層級的變數 ——
  serverless 的每個實例各有各的記憶體
- 來源 IP 只取 `x-forwarded-for` 的第一段(Vercel 會覆寫這個標頭);取不到就只用
  email 這個維度,不要退回其他可被客戶端偽造的標頭

## 7f. 容器

- 容器是**本機模式**(開發、自架),正式環境在 Vercel(ADR-0010)。
  `docker compose up -d` 起 db 與 web 兩個服務。改了程式碼要
  `--build` 才會生效 —— 容器跑的是映像,不是工作目錄
- 本機容器一律用磁碟儲存:compose 把 `R2_*` 清成空字串,免得 `.env` 裡為了
  `storage:push` 填的 R2 設定讓本機容器寫進正式環境的 bucket
- **機密不進映像層**:`.dockerignore` 排除 `.env`,執行時由 compose 的 `env_file`
  注入。映像層是可以被翻出來的
- `next build` 的 collect page data 階段會執行 server 模組、驗證環境變數,所以
  web 的 Dockerfile 要給**建置期假值**;真值執行時才注入
- pnpm workspace 的套件相依會放進**該套件自己的** `node_modules/.bin`,不是
  repo 根。容器 CMD 要指對路徑,踩過一次
- 容器與宿主的 `pnpm dev` **會搶 port 3000**,要開發先 `docker compose stop web`
- 資料庫維護(migrate / seed / 建帳號)走 `tools` 服務:
  `docker compose run --rm tools pnpm migrate`。它掛了 profile 不會常駐,
  存在的理由是**新機器只裝 Docker 就要能把系統建起來** ——
  `drizzle-kit` 與 `tsx` 都是 devDependency,少了這個容器就得先裝 Node
- **不要讓 web 啟動時(或部署時)自動跑 migration**:conventions 第 3 節要求
  產出的 SQL 經人工 review 再套用,自動套等於繞過那道關卡

## 7e. Windows 指令稿

- **含非 ASCII 字元的 `.ps1` 必須存成 UTF-8 with BOM**。Windows PowerShell 5.1
  沒有 BOM 就當 ANSI 讀,中文註解會變亂碼、破折號與引號被當成語法字元 ——
  整個檔案解析失敗,錯誤訊息還指向不相干的行。踩過一次
- 自動啟動用工作排程(登入時觸發,不是開機時):Docker Desktop 本來就要
  使用者登入才會啟動,用開機觸發只會比資料庫早太多

## 8. Node 專屬 API 與 edge runtime

- Next 會把 `instrumentation.ts` 同時編成 nodejs 與 edge 兩份。任何會牽連到
  `node:fs` / `node:path` 之類模組的 import,都要用編譯期常數擋住:
  `if (process.env.NEXT_RUNTIME === "nodejs") { await import("./lib/env"); }`
- `packages/config` 的 `index.ts` 會被 web 端 import,新增依賴 Node API 的東西時
  要意識到它會被拉進 web 的編譯圖(`resolveFromRepoRoot` 就是這個情況)
