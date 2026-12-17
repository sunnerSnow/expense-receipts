# Roadmap

原則:每個 Phase 結束都要有「當天就能用」的東西。不在當前 Phase 的功能,
先跟使用者確認再做,不要順手做。

## Phase 0 — 骨架 ✅(2026-07-28)

- pnpm monorepo(web / worker / core / db / config)
- Drizzle schema:users、categories、receipts、export_batches
- 電子發票 QR 解析器(`parseEInvoiceQr`)+ 測試
- 扣抵判斷(`assessDeductibility`)、狀態機(`canTransitionStatus`)+ 測試
- 制度文件:README、CLAUDE.md、ADR、conventions、domain-model

## Phase 1 — 可日常使用 ✅(2026-07-28)

目標:從這個 Phase 起,公司單據開始真的存進系統。

- ✅ 簡單登入(email + session;HMAC 簽章 cookie)
- ✅ 拍照/選圖上傳頁(PWA,`<input type="file" accept="image/*" capture="environment">`)
- ✅ 客戶端 jsQR 解碼 → `parseEInvoiceQr` → 電子發票直接入帳(confirmed)
- ✅ QR 解不到的:存影像 + 手動 key 金額/日期/分類(manual 來源,直接 confirmed)
- ✅ 單據列表(月份篩選、狀態篩選)+ 月統計(總額/可扣抵/分類小計)
- ✅ 單據明細:編輯、確認(pending_review→confirmed)、刪除、影像檢視
- ✅ 分類管理(新增/改名/啟用停用)

**Phase 1 已知限制(可日後加固,不改 schema)**:
- ~~登入僅驗 email 是否存在~~ → 2026-08-05 已改為 email + 密碼(scrypt,ADR-0006)
- 分類排序目前只用建立順序(sortOrder),尚無 UI 重新排序
- QR 一次只解一顆條碼(左條碼,含所有帳務欄位);右條碼的接續品項未處理
- QR 解碼在 Web Worker 內做,先掃 1600px 再掃 2600px;8 秒逾時就交給 AI 辨識
- 使用者管理已有網頁介面(`/users`,僅管理者):新增帳號、重設密碼、切換權限。
  CLI(`pnpm user:password`)保留給「還沒有任何管理者帳號」的開機情境
- 使用者可在 /account 自行改密碼與登出
- 刻意不做「刪除使用者」:單據的 uploader_id 指向使用者,刪掉會撞外鍵且讓
  憑證失去經手人。要停用某人目前只能改成成員 + 重設密碼(日後可加 is_active)
- 尚未做:登入嘗試次數限制、雙因素。部署到公網後應補上次數限制

## Phase 2 — AI 辨識 ✅(2026-08-03)

目標:非電子發票的單據不用手 key。

- ✅ worker 接 `receipt.recognize` 佇列:影像 → Gemini vision + structured output
  (擷取:日期、賣方名稱/統編、買方統編、金額、稅額、幣別、發票號碼、分類建議、摘要)
- ✅ 辨識供應商抽成 adapter(`apps/worker/src/recognizer/`),見 ADR-0004
- ✅ 提示詞/輸出 schema/結果驗證在 core:`buildRecognitionPrompt`、
  `buildRecognitionJsonSchema`、`normalizeRecognition`(29 則測試)
- ✅ 台灣單據的正規化規則:民國年轉西元、千分位與貨幣符號、8 碼統編、
  發票號碼格式、5% 營業稅比例交叉檢查
- ✅ 統編比對:`assessDeductibility` 寫入 deductibility 欄位
- ✅ 待確認流程:AI 單據一律 pending_review;明細頁顯示原圖 + 辨識結果 +
  「請核對這幾點」warning 清單,可修正後確認入帳
- ✅ 辨識中自動輪詢更新;失敗顯示原因,可「重新辨識」或改手動填寫
- ✅ 限流退避重試(pg-boss retryLimit 3、指數退避),重試用盡才標記失敗
- ✅ 去重:辨識出的發票號碼撞到唯一索引時標記失敗並提示可能重複上傳

**海外出差單據(2026-08-04 補)**:已支援 —— docType `foreign`、原幣金額、
台灣專屬驗證自動關閉、月統計依幣別分開。**但匯率不換算**:報表只列各幣別小計,
換算成台幣仍是人工。要自動換算需先決定匯率來源(實際刷卡金額 / 月平均匯率 /
會計指定),這是報帳政策問題不是技術問題,等 Phase 3 匯出格式一起定。

**Phase 2 已知限制**:
- 一次辨識一張影像;多張單據拍在同一張照片不會拆開
- 品項明細未擷取(報帳只需要總額與稅額;QR 的品項也還沒入庫)
- 沒有信心分數:改以「warning 清單 + 必經人工確認」代替,模型自評分數不可靠
- 辨識中的單據不出現在月份列表(還沒有日期),改列在列表頁「待處理」區塊

## Phase 3 — 月結匯出 ✅(2026-08-04)

目標:月底交給會計的東西一鍵產出。

- ✅ 選月份 → 預覽待匯出筆數與各幣別金額 → 一鍵派工
- ✅ CSV 清單(UTF-8 BOM、CRLF,Excel 直接開):編號、日期、單據類型、發票號碼、
  賣方名稱/統編、買方統編、幣別、金額、稅額、可否扣抵、會計科目、經手人、摘要、影像檔名
- ✅ 尾端各幣別分別小計(外幣不併入台幣,見 ADR-0005)
- ✅ 影像 zip 打包,檔名以清單流水號為前綴(`007_AB12345678.jpg`)
- ✅ export_batches 紀錄(筆數、各幣別小計、檔案路徑)+ 單據標記 exported(終態)
- ✅ 鐵律 5 的落實:先產檔再 INSERT 批次(不 UPDATE 補路徑);
  批次紀錄與狀態轉換同一交易,失敗整批回滾
- ✅ 重複匯出同月不會重複帶走單據(撈取條件含 `export_batch_id IS NULL`
  + pg-boss singletonKey 防連點)
- ✅ 下載路由做路徑逃逸防護(檔案必須落在 EXPORT_DIR 內)

**月份預設的設計(2026-08-05 修)**:列表與匯出頁的月份不再硬性預設當月 ——
報帳的實際節奏是事後補上個月的單據(出差回來才整理),預設當月會是空的,
使用者會以為資料不見了。改為:當月有資料就用當月,否則自動退到最近一個有資料的
月份,並在畫面上列出所有有單據/可匯出的月份供快速切換。

**Phase 3 已知限制**:
- 只有 CSV,沒有 xlsx(欄位邏輯在 core,要加不用重做;等會計看過再決定)
- 外幣不換算台幣 —— 刻意的,匯率由會計依實際入帳成本決定(ADR-0005)
- 沒有「取消匯出」功能:exported 是終態(鐵律 5)。真的要救只能進 DB 手動處理
- 匯出檔存本機磁碟,與影像同一個問題:部署到雲端前要改物件儲存

## 日常可用化 ✅(2026-08-06)

目標:不必每次手動開兩個終端機,而且手機在外面也連得到。使用模式定調為
**「要用才開電腦」**,不是 24 小時服務 —— 報帳本來就是回辦公室才做的事
(出差先拍在相簿,回來批次上傳)。

- ✅ 開機(登入)自動啟動:`scripts\install-autostart.ps1` 註冊兩個工作排程;
  資料庫靠 `restart: unless-stopped` 交給 Docker Desktop
- ✅ worker 啟動時自己等資料庫(最多兩分鐘),啟動順序不用管
- ✅ worker 啟動時救回卡在「辨識中」的孤兒單據 —— pg-boss 工作預設只保留
  14 天,關機一個月再開就會有單據永遠卡住(core 的 `selectLostRecognitions`)
- ✅ `pnpm build` 補上 `.env` 注入(原本缺了會編不過)
- ✅ 對外連線走 **Tailscale**:不用網域、不開 port、固定網址、自動 HTTPS。
  登入頁不在公網上,所以「登入次數限制」暫時不是上線阻擋條件
- ✅ 維運手冊 [docs/operations.md](operations.md)

- ✅ **檔案位置可搬家**(2026-08-06,ADR-0007):寫入端存相對鍵值,讀取端把
  舊的絕對路徑正規化 —— 換機器、換使用者名稱、搬進容器、搬上 VPS 都不會讓
  憑證影像失聯,而且**一列資料都不用改**(鐵律 5 不必開例外)。
  實測把 `UPLOAD_DIR` / `EXPORT_DIR` 指到完全不同的目錄,資料庫沒動,
  6 張影像與匯出檔照樣讀得到;刻意少放一張則正確回 404

- ✅ **整套容器化**(2026-09-21):web 與 worker 收進 `docker-compose.yml`,
  三個服務都 `restart: unless-stopped`。**換機器變成三步驟** —— clone、
  放回 `.env`/`uploads`/`exports`、`docker compose up -d`,不需要 Node、pnpm、
  build,也不需要 Windows 工作排程。同一份 compose 日後可直接搬 VPS。
  Windows 工作排程那套改為淘汰(會與容器搶 port 3000),腳本保留給不用 Docker 的情況

- ✅ **PWA 離線佇列**(2026-09-21,ADR-0008):人在國外、電腦沒開時,
  `/receipts/new/offline` 照樣打得開(service worker),拍照 + 寫備註存進手機的
  IndexedDB,等連得到伺服器、打開 App 就自動補送並進 AI 辨識。
  連線判斷改問 `/api/ping` 而不是看 `navigator.onLine` —— 最常見的情境
  「手機有 4G、辦公室電腦沒開」在 onLine 眼中是「有網路」。
  補送以客戶端 UUID 當冪等鍵,不會因為重送變成兩筆憑證。
  實測:停掉 web 容器 → 頁面仍打得開 → 存進佇列 → 容器回來 → 自動補送 →
  單據落在 pending_review

**還沒做**:~~登入嘗試次數限制~~(2026-12-17 已補,見下方)、自動備份、批次上傳。

## 雲端中繼站 ✅(2026-10-16,ADR-0009)

目標:手機拍完照片就離開手機;回辦公室不必再打開 App 補送,電腦開機就自動進來。
主系統仍在本機(「要用才開電腦」不變),只有收件放上 Cloudflare。

- ✅ 建單流程從 `apps/web/lib/receipt-intake.ts` 抽成 `packages/intake`(派工函式注入)
- ✅ 上傳憑證的簽章/驗章(WebCrypto,`packages/auth/relay-credential`)+ 測試
- ✅ `apps/relay`:Cloudflare Worker + KV,收件/列出/取件/刪除四個端點
  (契約在 core 的 `relay.ts`;`wrangler dev` 本機實測 1MB 照片收件→取件逐位元組一致)
- ✅ web:`/api/relay/credential` 發憑證;離線頁「本機 → 中繼站 → 留佇列」的送出順序,
  存檔後立刻送
- ✅ worker:啟動時與每 5 分鐘拉一次,建單成功才刪中繼站的件
  (端到端實測:真實瀏覽器 → 停掉 web → 照片改送中繼站 → 啟動 worker → 拉回建單 →
  AI 辨識完成、中繼站清空、影像 SHA-256 與原圖一致;用獨立測試資料庫,測完即刪)
- ✅ operations.md:部署步驟、密鑰兩邊一致、出發前先領憑證、手機遺失換密鑰
- ✅ 部署到 Cloudflare(2026-10-16):KV 建立、密鑰設定,正式環境冒煙測試 10 項通過

**需要使用者自己做的**:註冊 Cloudflare 帳號、`wrangler login` 授權部署。

## 黃框手繪介面 + 當日上限 ✅(2026-12-17)

- ✅ 介面改成黃框手繪風格(見 conventions 6a),小幫手是一張有臉的收據
- ✅ **當日上限**:管理者設定每天可報的台幣上限(`app_settings.daily_limit`);
  新的「每日明細」頁(`/receipts/daily`)依日期列出單據與當日合計,超過的日子
  標出來,可以勾選哪幾張不列入報帳,勾的當下合計就跟著變
- ✅ 超過上限的提醒出現在單據列表、每日明細、月結頁;匯出不會被擋,但要先勾
  「我知道」(伺服器端重算檢查)
- ✅ 實測(獨立測試資料庫、真實瀏覽器 20 項):設上限 → 超過提醒 → 勾選即時試算 →
  存檔 → 可改回 → 沒勾「我知道」被伺服器拒絕 → 勾了可匯出 → 已匯出鎖定 →
  偽造已匯出單據的 id 改不動

**已知限制**:
- 上限只有一個數字,不分分類(餐費、交通費各自的上限)也不分人
- 外幣單據不計入當日合計(不換算台幣)

## 搬上雲端 + 不列入報帳 ✅(2026-12-17,ADR-0010)

目標:不用開電腦。手機有訊號就能拍照、辨識、核對、匯出。
使用模式從「要用才開電腦」改為**24 小時在線的雲端服務**(Vercel + Neon + Cloudflare R2)。

- ✅ `packages/storage`:`FileStore` 介面,R2 與本機磁碟兩個實作,由環境變數切換
- ✅ 手機直傳:`/api/uploads` 發上傳目的地,影像不經過 web(繞過平台的本文大小上限、
  保留原圖);建單前向儲存空間確認影像已到
- ✅ AI 辨識搬進 web(`after()`),暫時性錯誤同一次執行內重試;卡住超過 6 分鐘
  開放「重新辨識」
- ✅ 月結匯出改成按下去當場產生(zip 在記憶體裡組)
- ✅ 登入次數限制(`login_attempts` 表 + core 的 `assessLoginThrottle`)——
  Phase 1 起一直掛著的「對公網開放前必補」
- ✅ **不列入報帳**:單據加 `excluded_from_report` 旗標,不計入月統計、月結不帶走;
  明細頁可來回切換
- ✅ 退役:`apps/worker`、pg-boss、`apps/relay`(雲端中繼站)、`packages/queue`、
  Tailscale
- ✅ 本機模式保留(`docker compose up` 起 db + web、檔案存磁碟),給開發與自架用
- ✅ 搬遷工具:`pnpm storage:push` 把既有影像與匯出檔搬上 R2
- ✅ 實測(本機磁碟模式、獨立測試資料庫、真實瀏覽器 32 項):登入限流 → 直傳 →
  AI 辨識回填 → 影像位元組一致 → 已建單不可覆寫 → 不列入報帳不進統計與匯出 →
  當場匯出 CSV + zip → 已匯出鎖定

**還沒驗證的**:R2 與 Vercel 上的實際行為(presigned 直傳、CORS、轉址下載)——
要等帳號開好、部署上去才驗得了。步驟與檢查清單在 [operations.md](operations.md)。

**已知限制**:
- 辨識重試只有幾秒鐘的退避;撞到 Gemini 每分鐘限流時比較容易直接失敗,要按「重新辨識」
- Gemini 免費額度的回應時間起伏很大(實測同一張單據 2 秒到 60 秒以上)。慢的時段
  辨識要等將近一分鐘;單次逾時設 90 秒、整體上限 300 秒就是為了吞下這個起伏
- 一次匯出的影像總量受 function 記憶體限制;一個月上百張大圖時要改成串流
- 備份還是手動(`pg_dump` + R2 的檔案),見 operations.md
- `pnpm check:ai` 跟著 worker 一起拿掉了

## 刻意不做(擱置區)

| 項目 | 原因 |
|---|---|
| 個人記帳模式 | 2026-07-28 決定收斂主軸;schema 留 context 欄位,要加回不用改表 |
| 載具自動同步 | 財政部 API 僅限公司名義申請,已決定不走(ADR-0001) |
| 簽核流程 | 自用規模不需要;確認 = 唯一的人工關卡 |
| 會計系統整合 / 401 申報 | 匯出 CSV 給會計即可 |
| 多租戶 / 商品化 | 明確不做 |
