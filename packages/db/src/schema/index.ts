import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

// enum 值與 packages/core/src/receipt.ts 手動保持同步(db 與 core 互不依賴)。

export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: text("email").notNull().unique(),
  name: text("name").notNull(),
  role: text("role", { enum: ["admin", "member"] })
    .notNull()
    .default("member"),
  /**
   * scrypt 雜湊(格式見 packages/auth)。
   *
   * 可為 NULL 只是為了讓 migration 不用停機 —— **NULL 的帳號不能登入**,
   * 不是無密碼後門(見 ADR-0006)。要用 `pnpm user:password` 設一次。
   */
  passwordHash: text("password_hash"),
  passwordUpdatedAt: timestamp("password_updated_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const categories = pgTable("categories", {
  id: uuid("id").primaryKey().defaultRandom(),
  code: text("code").notNull().unique(),
  name: text("name").notNull(),
  sortOrder: integer("sort_order").notNull().default(0),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const exportBatches = pgTable("export_batches", {
  id: uuid("id").primaryKey().defaultRandom(),
  periodYear: integer("period_year").notNull(),
  periodMonth: integer("period_month").notNull(),
  /**
   * 這一批涵蓋的日期區間(兩端都包含,見 ADR-0011)。
   *
   * 匯出改成自訂區間之後以這兩欄為準;`period_year` / `period_month` 留著放起日的
   * 年月(舊欄位,NOT NULL)。改成自訂區間之前產生的批次這兩欄是 NULL,
   * 那些批次就是整個 `period_year`-`period_month` 月。
   */
  periodStart: date("period_start"),
  periodEnd: date("period_end"),
  createdBy: uuid("created_by")
    .notNull()
    .references(() => users.id),
  /** 匯出清單 CSV 的路徑 */
  filePath: text("file_path"),
  /** 憑證影像 zip 的路徑 */
  imageZipPath: text("image_zip_path"),
  /** 這批匯出的單據筆數 */
  receiptCount: integer("receipt_count").notNull().default(0),
  /**
   * 各幣別小計,如 `{"TWD":"12345.00","THB":"461.00"}`。
   * 不換算台幣 —— 匯率由會計自行決定(見 ADR-0005)。
   */
  currencyTotals: jsonb("currency_totals").$type<Record<string, string>>(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const receipts = pgTable(
  "receipts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    uploaderId: uuid("uploader_id")
      .notNull()
      .references(() => users.id),
    // 為未來個人模式留的門;目前一律 company
    context: text("context", { enum: ["company", "personal"] })
      .notNull()
      .default("company"),
    docType: text("doc_type", {
      enum: ["einvoice", "triplicate", "duplicate", "cash_register", "receipt", "foreign", "other"],
    }).notNull(),
    source: text("source", { enum: ["qr", "ai", "manual"] }).notNull(),
    // pending_review → confirmed → exported(單向;轉換規則在 core 的 canTransitionStatus)
    status: text("status", { enum: ["pending_review", "confirmed", "exported"] })
      .notNull()
      .default("pending_review"),
    invoiceNumber: text("invoice_number"),
    invoiceDate: date("invoice_date"),
    sellerName: text("seller_name"),
    /** 賣方名稱的繁體中文(AI 辨識翻的,給人看);`seller_name` 保留單據上的原文 */
    sellerNameZh: text("seller_name_zh"),
    sellerTaxId: text("seller_tax_id"),
    buyerTaxId: text("buyer_tax_id"),
    currency: text("currency").notNull().default("TWD"),
    /** 含稅總額;國外單據為原幣金額 */
    amount: numeric("amount", { precision: 12, scale: 2 }).notNull(),
    taxAmount: numeric("tax_amount", { precision: 12, scale: 2 }),
    deductibility: text("deductibility", { enum: ["deductible", "expense_only", "review"] }),
    categoryId: uuid("category_id").references(() => categories.id),
    note: text("note"),
    /**
     * 不列入報帳:單據與影像留著,但不算進月統計、月結匯出也不帶走。
     * 與 `status` 狀態機無關,可來回切換;已匯出的不可改(規則在 core 的
     * `canChangeReportInclusion` / `isExportable`)。
     */
    excludedFromReport: boolean("excluded_from_report").notNull().default(false),
    /** AI 辨識狀態(見 core 的 RECOGNITION_STATUSES);非 AI 單據為 none */
    recognitionStatus: text("recognition_status", {
      enum: ["none", "queued", "succeeded", "failed"],
    })
      .notNull()
      .default("none"),
    /** 辨識失敗原因(給人看的訊息;成功時為 null) */
    recognitionError: text("recognition_error"),
    /** 辨識結果中需要人工特別核對的提示(core 的 normalizeRecognition 產出) */
    recognitionWarnings: jsonb("recognition_warnings").$type<string[]>(),
    /** 憑證影像路徑;報帳憑證只增不刪 */
    imagePath: text("image_path"),
    /** 辨識原始資料(QR 原文或 AI 回傳 JSON),供追溯與除錯 */
    rawData: jsonb("raw_data"),
    /**
     * 單據上的品項明細(AI 辨識讀出來的),給人在明細頁核對用。
     * **不進匯出清單** —— 會計要的是一張單據一列。沒有品項或不是 AI 單據時為 NULL。
     */
    lineItems: jsonb("line_items").$type<
      { name: string; translation?: string | null; amount: string | null; nonMeal?: boolean }[]
    >(),
    exportBatchId: uuid("export_batch_id").references(() => exportBatches.id),
    /**
     * 從哪一批解開的、什麼時候(ADR-0015):沒有改過的話可以取消解開,放回那一批。
     * 解開時 `updated_at` 也設成同一個時間,兩者不同就是之後有人改過。重新匯出時清掉。
     */
    reopenedFromBatchId: uuid("reopened_from_batch_id").references(() => exportBatches.id),
    reopenedAt: timestamp("reopened_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // 去重:同一張發票(拍照 + 匯入)只能入帳一次;無發票號碼的收據不受限
    uniqueIndex("receipts_invoice_number_unique")
      .on(t.invoiceNumber)
      .where(sql`invoice_number IS NOT NULL`),
    index("receipts_status_idx").on(t.status),
    index("receipts_invoice_date_idx").on(t.invoiceDate),
    index("receipts_category_idx").on(t.categoryId),
  ],
);

/**
 * 登入失敗紀錄,給登入次數限制用(判斷規則在 core 的 `assessLoginThrottle`)。
 *
 * 存資料庫而不是記憶體:web 跑在 serverless 上,每個實例各有各的記憶體。
 * 不論帳號存不存在都記錄,所以 `email` 不是外鍵 —— 這張表不能用來判斷
 * 哪些 email 有帳號。舊紀錄在每次登入嘗試時順手清掉。
 */
export const loginAttempts = pgTable(
  "login_attempts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** 使用者輸入的 email(小寫、去空白後) */
    email: text("email").notNull(),
    /** 來源 IP;取不到時為 null */
    ip: text("ip"),
    attemptedAt: timestamp("attempted_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("login_attempts_email_idx").on(t.email, t.attemptedAt),
    index("login_attempts_ip_idx").on(t.ip, t.attemptedAt),
  ],
);

/**
 * 整個系統共用的設定,只有一列(`id` 固定是 1,由 CHECK 保證)。
 *
 * 目前沒有在用的欄位(當日上限搬到 `daily_limits` 了),表留著給之後的設定用。
 */
export const appSettings = pgTable(
  "app_settings",
  {
    id: integer("id").primaryKey().default(1),
    /**
     * 舊的當日上限(只有台幣一個數字)。**已不使用** —— 上限改成每個幣別各一筆,
     * 存在 `daily_limits`(migration 0009 把這裡的值搬過去了)。欄位留著不刪:
     * 已套用的 migration 不改,刪欄位也會讓部署中的舊版程式壞掉。
     */
    dailyLimit: numeric("daily_limit", { precision: 12, scale: 2 }),
    updatedBy: uuid("updated_by").references(() => users.id),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [check("app_settings_singleton", sql`${t.id} = 1`)],
);

/**
 * 當日上限。**只有 `USD` 那一列有作用**(ADR-0012):上限以美金計,當天所有幣別的單據
 * 用當天匯率換成美金後加起來比。沒有那一列 = 沒設上限。
 *
 * 表的形狀是「每個幣別一列」時期留下來的;其他幣別的舊列不再讀取,留著不刪。
 *
 * 這是「公司的規定」而不是個人偏好,所以不掛在 users 上;只有管理者能改。
 * 只是提醒,不擋任何動作(規則在 core 的 `summarizeDailySpend`)。
 */
export const dailyLimits = pgTable(
  "daily_limits",
  {
    /** 幣別代碼,三個大寫英文字母(如 TWD、THB) */
    currency: text("currency").primaryKey(),
    amount: numeric("amount", { precision: 12, scale: 2 }).notNull(),
    updatedBy: uuid("updated_by").references(() => users.id),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("daily_limits_currency_code", sql`${t.currency} ~ '^[A-Z]{3}$'`),
    check("daily_limits_amount_positive", sql`${t.amount} > 0`),
  ],
);

/**
 * 查過的歷史匯率(ADR-0012)。一天一個幣別一列,查一次之後就從這裡讀,
 * 開頁面不必等外部服務。
 *
 * 可以隨時清空:少了的下次用到時會再查。
 */
export const exchangeRates = pgTable(
  "exchange_rates",
  {
    /** 單據日期 */
    date: date("date").notNull(),
    /** 幣別代碼(不含 USD) */
    currency: text("currency").notNull(),
    /** 1 美金 = 多少這個幣別 */
    perUsd: numeric("per_usd", { precision: 20, scale: 8 }).notNull(),
    /** 這個匯率實際是哪一天公布的;假日或當天還沒公布時會早於 `date` */
    rateDate: date("rate_date").notNull(),
    fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.date, t.currency] }),
    check("exchange_rates_per_usd_positive", sql`${t.perUsd} > 0`),
  ],
);
