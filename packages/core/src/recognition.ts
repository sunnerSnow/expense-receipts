/**
 * AI 辨識的「契約層」:提示詞、輸出 JSON Schema、回傳結果的正規化與驗證。
 *
 * 為什麼放在 core:辨識供應商可以換(見 ADR-0004),但「要模型吐什麼欄位、
 * 吐回來怎麼驗」是業務規則,不該散落在 apps 層的 IO 程式裡。apps 層只負責
 * 讀影像、呼叫 API、寫回 DB。
 *
 * 設計取捨:schema 裡所有欄位都是 **string 且 required**,金額也用字串。
 * - 全 required:模型不會偷偷省略欄位,「讀不到」統一以空字串表達,分支只有一種
 * - 金額用字串:避免 JSON number 的浮點誤差(DB 是 numeric(12,2)),
 *   與 money.ts 的「一律轉分再算」同一個理由
 */

import { resolveAmbiguousDate } from "./day-month-order";
import { resolvePrintedYear } from "./local-calendar";
import {
  assessDeductibility,
  RECEIPT_DOC_TYPES,
  RECEIPT_LINE_ITEMS_MAX,
  taxAmountApplies,
  type Deductibility,
  type ReceiptDocType,
  type ReceiptLineItem,
} from "./receipt";

/** 模型回傳的原始欄位(未經驗證,全部可能是空字串或亂填) */
export interface RawRecognition {
  docType: string;
  invoiceNumber: string;
  invoiceDate: string;
  /** 單據上印的年份,照抄不換算(如 `69`、`115`);換算由 core 做 */
  printedYear: string;
  /** 單據上印的日期,照抄不換算、不調順序(如 `10/12/2026`);日月順序由 core 判斷 */
  printedDate: string;
  sellerName: string;
  sellerNameZh: string;
  sellerTaxId: string;
  buyerTaxId: string;
  currency: string;
  amount: string;
  taxAmount: string;
  categoryCode: string;
  summary: string;
  items: { name: string; translation: string; amount: string; nonMeal?: string }[];
}

/** 正規化後、可直接寫進 receipts 的形狀 */
export interface NormalizedRecognition {
  docType: ReceiptDocType;
  invoiceNumber: string | null;
  invoiceDate: string | null;
  sellerName: string | null;
  /** 賣方名稱的繁體中文;原文就是中文、或沒有翻譯時是 null */
  sellerNameZh: string | null;
  sellerTaxId: string | null;
  buyerTaxId: string | null;
  currency: string;
  /** 含稅總額,固定兩位小數的字串 */
  amount: string;
  taxAmount: string | null;
  categoryCode: string | null;
  deductibility: Deductibility;
  summary: string | null;
  /** 單據上的品項明細(給人核對用,不進匯出清單);讀不到是空陣列 */
  lineItems: ReceiptLineItem[];
  /**
   * 要提醒人工注意的地方(不阻擋入庫,但會顯示在待確認畫面)。
   * 這是「AI 必經人工確認」這道關卡的實質內容:告訴人該看哪裡。
   */
  warnings: string[];
}

export type RecognitionResult =
  | { ok: true; value: NormalizedRecognition }
  | { ok: false; error: string };

/** 統一發票類型(有發票號碼、可能可扣抵) */
const UNIFORM_INVOICE_TYPES: readonly ReceiptDocType[] = [
  "einvoice",
  "triplicate",
  "duplicate",
  "cash_register",
];

const DOC_TYPE_HINTS: Record<ReceiptDocType, string> = {
  einvoice: "電子發票證明聯(有左右兩個 QR code)",
  triplicate: "手開三聯式統一發票(有扣抵欄、載明買方統編)",
  duplicate: "手開二聯式統一發票(無扣抵欄)",
  cash_register: "收銀機統一發票(舊式紙捲,無 QR code)",
  receipt: "普通收據、免用統一發票收據、支出證明單",
  foreign: "國外單據(外幣、非中文格式)",
  other: "以上皆不符",
};

/**
 * 產生給模型的提示詞。
 *
 * @param categories 目前啟用的分類(code + name),模型只能從中選
 * @param companyTaxId 本公司統編 —— 告訴模型「買方統編」要特別看清楚,
 *        因為它直接決定進項稅額可否扣抵
 */
export function buildRecognitionPrompt(input: {
  categories: readonly { code: string; name: string }[];
  /** 本公司統編;null 表示未設定(只報海外單據或不主張進項扣抵) */
  companyTaxId: string | null;
  /** 單據上傳那天 `YYYY-MM-DD`:不給它,模型會把年份猜成訓練資料的年代 */
  today: string;
}): string {
  const docTypes = RECEIPT_DOC_TYPES.map((t) => `- ${t}:${DOC_TYPE_HINTS[t]}`).join("\n");
  const cats =
    input.categories.length === 0
      ? "(無可用分類,categoryCode 一律回空字串)"
      : input.categories.map((c) => `- ${c.code}:${c.name}`).join("\n");

  return `你是台灣公司報帳的單據辨識助理。請看這張單據影像,擷取報帳所需欄位。

## 單據類型(docType,選一個)
${docTypes}

## 分類(categoryCode,依消費內容選一個最貼切的)
${cats}

## 規則(務必遵守)
1. **只讀影像上真的看得到的字**。看不清、被遮住、單據上沒有的欄位,一律回空字串 ""。
   絕對不要推測、不要用常識補、不要拿店名去猜統編。
2. **日期**:今天是 ${input.today},單據通常是最近幾個月的。
   - printedDate:單據上印的**日期,一字不改照抄**,不要調換順序、不要換算
     (「10/12/2026」回 10/12/2026、「2026-12-10」回 2026-12-10)。有好幾個日期時
     抄消費或開票那一天的,不要抄時間、列印日或有效期限。沒印就回空字串。
   - printedYear:單據上印的**年份,一字不改照抄**,不要換算(「02/12/69」回 69、
     「115-03-08」與「1150308」回 115、「令和8年」回 令和8、「2026/12/02」回 2026)。
     單據上沒印年份就回空字串。
   - invoiceDate:轉成西元 YYYY-MM-DD。各國的紀年與日月順序不同,依單據所在的國家判斷:
     泰國是「日/月/年」、年份常用佛曆(西元 + 543),所以「02/12/69」是佛曆 2569 年
     12 月 2 日 = 2026-12-02;台灣用民國年(加 1911);日本用年號(令和 8 年 = 2026);
     其他國家若用當地曆法也換算成西元。看不出日期就回空字串。
3. **金額 amount 是「含稅總金額」**(顧客實付的那個數字),純數字不含貨幣符號與千分位,
   例如 1050 或 1050.00。有「總計」「應收」「合計」欄位時以它為準。
4. **taxAmount 是營業稅額**。單據上有印才填,沒印就回空字串 —— 不要自己用 5% 算。
5. **統一編號是 8 碼數字**。${
     input.companyTaxId === null
       ? "買方統編通常印在「買受人」「統一編號」欄位;賣方統編是開票店家的。"
       : `買方統編(本公司統編為 ${input.companyTaxId})通常印在「買受人」「統一編號」欄位;賣方統編是開票店家的。`
   }分不清是誰的就都回空字串。
6. **台灣發票號碼格式是 2 個英文字母 + 8 碼數字**(如 AB12345678)。收據沒有發票號碼,回空字串。
7. currency 用 ISO 4217 代碼,台灣單據是 TWD。
8. summary 用 10~30 字中文描述消費內容(例如「便利商店文具與飲料」),供報帳說明用。
9. **items 是單據上列出的品項明細**:每一列一個品項,name 照抄單據上的品名(外文就照抄
   外文,不要翻譯),amount 是那一列的金額(純數字;數量大於 1 時填該列的小計)。
   折扣、服務費、稅額這類不是商品的列也照列。單據上沒有列品項就回空陣列 []。
   translation 是品名的**繁體中文翻譯**(例如 "Caffe Latte Tall" → "中杯拿鐵");
   品名本來就是中文、或看不懂無法翻譯時回空字串 —— 不要亂猜。
   nonMeal:這張單據主要拿來報伙食費,**不是吃的或喝的東西**回 "yes"(日用品、藥品、
   菸、文具、衣物、紀念品、車資、住宿…),其他回 "no"。購物袋、餐具、外送費、服務費、
   稅、折扣一律回 "no";看不懂是什麼也回 "no"。
10. **sellerName 只要店名(招牌上的名字),照抄單據上的原文**。不要加公司名、分店名、
    商場名、地址與店號:「CP ALL,7-Eleven <地址>(24283)」回 7-Eleven,
    「RDCL-KFC 83169 KFC EMSPHERE」回 KFC。只印了公司名時才回公司名。sellerNameZh 是它的繁體中文名稱:有通用中文名的
    用通用名(如 "Starbucks" → "星巴克"),沒有就照字面翻譯。店名本來就是中文時回空字串。

## 國外單據(海外出差)
遇到非台灣的單據(外文、外幣、如泰國 THB、日本 JPY):
- docType 一律回 **foreign**,不要硬套台灣的發票類型
- currency 回**實際幣別**(如 THB),amount 回**單據上的原幣金額**,不要換算台幣
- taxAmount 一律回空字串:國外單據只記總金額,不記稅額
- 統一編號照抄(國外常超過 8 碼,如泰國 13 碼「0105526048623」)
- invoiceNumber 放單據上的發票/收據編號(如「INV# 501083100023776」就回 501083100023776)

寧可留空讓人補,也不要猜錯 —— 這些數字會直接進公司帳務與稅務申報。`;
}

/**
 * 產生 structured output 用的 JSON Schema。
 *
 * @param categoryCodes 允許的分類代碼;空字串一併列入 enum,代表「無法判斷」
 */
export function buildRecognitionJsonSchema(categoryCodes: readonly string[]): object {
  return {
    type: "object",
    properties: {
      docType: { type: "string", enum: [...RECEIPT_DOC_TYPES], description: "單據類型" },
      invoiceNumber: { type: "string", description: "統一發票號碼,如 AB12345678;無則空字串" },
      printedYear: { type: "string", description: "單據上印的年份,照抄不換算,如 69、115、2026;沒印則空字串" },
      printedDate: { type: "string", description: "單據上印的日期,照抄不調順序,如 10/12/2026;沒印則空字串" },
      invoiceDate: { type: "string", description: "西元 YYYY-MM-DD;判讀不出則空字串" },
      sellerName: { type: "string", description: "店名(招牌名)原文,不含公司名、分店名、地址、店號;無則空字串" },
      sellerNameZh: {
        type: "string",
        description: "賣方名稱的繁體中文;原文已是中文或無法翻譯則空字串",
      },
      sellerTaxId: { type: "string", description: "賣方統一編號 8 碼數字;無則空字串" },
      buyerTaxId: { type: "string", description: "買方統一編號 8 碼數字;無則空字串" },
      currency: { type: "string", description: "ISO 4217 幣別代碼,台灣單據為 TWD" },
      amount: { type: "string", description: "含稅總金額,純數字字串,如 1050.00" },
      taxAmount: { type: "string", description: "營業稅額,純數字字串;單據未印則空字串" },
      categoryCode: {
        type: "string",
        enum: [...categoryCodes, ""],
        description: "分類代碼;無法判斷則空字串",
      },
      summary: { type: "string", description: "消費內容摘要,10~30 字中文" },
      items: {
        type: "array",
        description: "單據上列出的品項明細;沒有列品項則空陣列",
        items: {
          type: "object",
          properties: {
            name: { type: "string", description: "品名,照抄單據上的文字" },
            translation: {
              type: "string",
              description: "品名的繁體中文翻譯;原文已是中文或無法翻譯則空字串",
            },
            amount: { type: "string", description: "該列金額,純數字字串;讀不出則空字串" },
            nonMeal: {
              type: "string",
              enum: ["yes", "no"],
              description: "不是吃喝的東西回 yes;食物飲料、購物袋、服務費、稅、折扣、看不懂的回 no",
            },
          },
          required: ["name", "translation", "amount", "nonMeal"],
        },
      },
    },
    required: [
      "docType",
      "invoiceNumber",
      "printedDate",
      "printedYear",
      "invoiceDate",
      "sellerName",
      "sellerNameZh",
      "sellerTaxId",
      "buyerTaxId",
      "currency",
      "amount",
      "taxAmount",
      "categoryCode",
      "summary",
      "items",
    ],
    propertyOrdering: [
      "docType",
      "printedDate",
      "printedYear",
      "invoiceDate",
      "sellerName",
      "sellerNameZh",
      "sellerTaxId",
      "buyerTaxId",
      "invoiceNumber",
      "currency",
      "amount",
      "taxAmount",
      "categoryCode",
      "summary",
      "items",
    ],
  };
}

/** 取字串欄位,非字串或空白一律視為「沒有」 */
function field(obj: Record<string, unknown>, key: string): string {
  const v = obj[key];
  return typeof v === "string" ? v.trim() : "";
}

/**
 * 日期正規化成西元 `YYYY-MM-DD`;無法判讀回 null。
 *
 * 印成「10/12/2026」這種日月順序看不出來的不走這裡(見 `resolveAmbiguousDate`)。
 * 其餘的月與日用模型讀的,**年份以單據上印的為準**(`printedYear`,換算規則在
 * `resolvePrintedYear`):模型看得懂哪個是日、哪個是月,但換算年份常常出錯。
 * 沒有印年份時才用模型給的年份,同樣過一次換算(它可能直接回 2569 或 115)。
 */
function normalizeDate(raw: string, printedYear: string, currency: string, today: string): string | null {
  const s = raw.replace(/[/.]/g, "-").trim();
  const parts =
    // YYYYMMDD / YYYMMDD(民國三碼)
    /^(\d{3,4})(\d{2})(\d{2})$/.exec(s.replace(/-/g, "")) ??
    /^(\d{2,4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (!parts) return null;
  const [, y, m, d] = parts as unknown as [string, string, string, string];
  const year =
    resolvePrintedYear(printedYear, currency, today) ?? resolvePrintedYear(y, currency, today);
  return year === null ? null : buildDate(year, Number(m), Number(d));
}

function buildDate(year: number, month: number, day: number): string | null {
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const iso = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  // 擋掉 2026-02-31 這種日期
  const probe = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(probe.getTime()) || probe.getUTCDate() !== day) return null;
  return iso;
}

/** 日期離今天太遠(超過一年前,或在未來):多半是年份讀錯,提醒人看一眼 */
function isSuspiciousDate(date: string, today: string): boolean {
  const days = (Date.parse(today) - Date.parse(date)) / 86_400_000;
  // 留一天給時差:在比台北早的時區拍的單據,日期可能是「明天」
  return days > 366 || days < -1;
}

/** 金額字串 → 兩位小數字串;非法回 null */
function normalizeAmount(raw: string): string | null {
  const s = raw.replace(/[,\s$NT元]/gi, "");
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  return n.toFixed(2);
}

/** 台灣統編:只留數字,必須剛好 8 碼 */
function normalizeTaxId(raw: string): string | null {
  const digits = raw.replace(/\D/g, "");
  return digits.length === 8 ? digits : null;
}

/** 國外統一編號:各國長度不同(如泰國 13 碼),只做寬鬆的合理性檢查 */
function normalizeForeignTaxId(raw: string): string | null {
  const digits = raw.replace(/\D/g, "");
  return digits.length >= 8 && digits.length <= 20 ? digits : null;
}

/** 台灣發票號碼:去空白與連字號、轉大寫,須為 2 英文字母 + 8 數字 */
function normalizeInvoiceNumber(raw: string): string | null {
  const s = raw.replace(/[\s-]/g, "").toUpperCase();
  return /^[A-Z]{2}\d{8}$/.test(s) ? s : null;
}

/**
 * 國外單據號碼:自由格式(如泰國 `501083100023776`、`260705-02-10267`)。
 * 只去頭尾空白並限長度 —— 它仍然吃發票號碼的唯一索引,能擋重複上傳。
 */
function normalizeForeignDocNumber(raw: string): string | null {
  const s = raw.trim().replace(/\s+/g, " ").toUpperCase();
  return s.length >= 3 && s.length <= 40 ? s : null;
}

/**
 * 翻譯:跟原文一樣(模型把中文原封不動抄一遍)就當成沒有翻譯,畫面上不重複顯示。
 */
function normalizeTranslation(raw: string, original: string): string | null {
  const s = raw.replace(/\s+/g, " ").slice(0, 120);
  return s === "" || s === original ? null : s;
}

/** 購物袋不算非伙食:提示詞已經交代過,這裡再擋一次,免得模型偶爾標錯 */
const SHOPPING_BAG_RE =
  /購物袋|塑膠袋|環保袋|紙袋|(?:shopping|plastic|paper|carrier) bag|ถุง(?:พลาสติก|หิ้ว|ผ้า|กระดาษ)/i;
/** 垃圾袋是日用品,不是購物袋 */
const GARBAGE_BAG_RE = /垃圾|garbage|trash|ขยะ/i;

function isShoppingBag(text: string): boolean {
  return SHOPPING_BAG_RE.test(text) && !GARBAGE_BAG_RE.test(text);
}

/** 伙食費的分類代碼(見 categories.ts) */
const MEALS_CATEGORY_CODE = "meals";

/** 有不是吃喝的東西時的提示;沒有就回 null */
function nonMealWarning(
  items: readonly ReceiptLineItem[],
  categoryCode: string | null,
  categoryCodes: readonly string[],
): string | null {
  const others = items.filter((i) => i.nonMeal);
  if (others.length > 0) {
    const names = others.map((i) => `${i.translation ?? i.name}${i.amount === null ? "" : ` ${i.amount}`}`);
    return `有非伙食的項目:${names.join("、")}`;
  }
  // 車票、住宿常常沒有列品項,只能從分類看
  if (
    items.length === 0 &&
    categoryCode !== null &&
    categoryCode !== MEALS_CATEGORY_CODE &&
    categoryCodes.includes(MEALS_CATEGORY_CODE)
  ) {
    return "這張看起來不是伙食費,請確認要不要報";
  }
  return null;
}

/** 舊單據上每張外幣都有的說明,不是要人核對的事(2026-12-23 起不再產生) */
const LEGACY_CURRENCY_NOTE = "外幣單據:金額";

/** 真的要人核對的提示。讀 `recognition_warnings` 的畫面都要經過這裡 */
export function reviewWarnings(warnings: readonly string[] | null): string[] {
  return (warnings ?? []).filter((w) => !w.startsWith(LEGACY_CURRENCY_NOTE));
}

/**
 * 品項明細:只留有品名的列,金額讀不出來就留空(不因為一列讀錯丟掉整張)。
 * 模型沒回或回的不是陣列時當成沒有品項。
 */
function normalizeLineItems(raw: unknown): ReceiptLineItem[] {
  if (!Array.isArray(raw)) return [];
  const items: ReceiptLineItem[] = [];
  for (const entry of raw) {
    if (items.length >= RECEIPT_LINE_ITEMS_MAX) break;
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) continue;
    const row = entry as Record<string, unknown>;
    const name = field(row, "name").replace(/\s+/g, " ").slice(0, 120);
    if (name === "") continue;
    const translation = normalizeTranslation(field(row, "translation"), name);
    const amountRaw = field(row, "amount");
    // 折扣列是負數:normalizeAmount 只收正數,這裡自己處理正負號
    const negative = /^[-−(]/.test(amountRaw);
    const amount = normalizeAmount(amountRaw.replace(/[-−()]/g, ""));
    items.push({
      name,
      translation,
      amount: amount === null ? null : negative ? `-${amount}` : amount,
      ...(field(row, "nonMeal") === "yes" && !isShoppingBag(`${name} ${translation ?? ""}`)
        ? { nonMeal: true }
        : {}),
    });
  }
  return items;
}

function isDocType(v: string): v is ReceiptDocType {
  return (RECEIPT_DOC_TYPES as readonly string[]).includes(v);
}

/**
 * 驗證與正規化模型回傳的辨識結果。
 *
 * 失敗(ok: false)只有兩種情況:回傳不是物件、或金額讀不出來 —— 金額是報帳的
 * 最小必要資訊,沒有它這筆單據無法成立,該讓人工接手而不是塞個 0 進帳。
 * 其他欄位讀不到都只是留空 + warning,不阻擋。
 */
export function normalizeRecognition(
  raw: unknown,
  options: {
    categoryCodes: readonly string[];
    companyTaxId: string | null;
    /** 單據上傳那天 `YYYY-MM-DD`(台北),判斷年份與日月順序用;重新辨識時也是上傳那天 */
    today: string;
  },
): RecognitionResult {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { ok: false, error: "辨識結果不是物件" };
  }
  const obj = raw as Record<string, unknown>;
  const warnings: string[] = [];

  const amount = normalizeAmount(field(obj, "amount"));
  if (amount === null) return { ok: false, error: "AI 未能讀出金額,請手動輸入" };

  const docTypeRaw = field(obj, "docType");
  let docType: ReceiptDocType;
  if (isDocType(docTypeRaw)) {
    docType = docTypeRaw;
  } else {
    docType = "other";
    warnings.push(`單據類型無法判斷(模型回「${docTypeRaw || "空白"}」),已歸為「其他」`);
  }
  if (docType === "einvoice") {
    // 走到 AI 這條路,代表 QR 沒解出來 —— 有可能是條碼糊掉,也有可能是模型看錯
    warnings.push("模型判定為電子發票,但條碼未能解讀,請核對發票號碼與金額");
  }

  let currency = field(obj, "currency").toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) {
    if (currency !== "") warnings.push(`幣別「${currency}」無法辨識,已視為 TWD`);
    currency = "TWD";
  }

  /**
   * 是否套用台灣專屬的欄位規則(8 碼統編、2 字母+8 數字發票號碼、5% 營業稅)。
   *
   * 國外單據不能套:泰國統編 13 碼、VAT 7%、收據號碼是自由格式。硬套只會讓
   * 每張海外單據都跳一串假警告 —— 警告一多就會被無視,反而害到真正該看的那些。
   */
  const isTaiwanDoc = currency === "TWD" && docType !== "foreign";

  const invoiceDateRaw = field(obj, "invoiceDate");
  const printedYear = field(obj, "printedYear");
  const ambiguous = resolveAmbiguousDate({
    printedDate: field(obj, "printedDate"),
    printedYear,
    currency,
    uploadedOn: options.today,
  });
  const invoiceDate =
    ambiguous !== null
      ? ambiguous.date
      : invoiceDateRaw === ""
        ? null
        : normalizeDate(invoiceDateRaw, printedYear, currency, options.today);
  if (ambiguous?.alternative) {
    warnings.push(`日期也可能是 ${ambiguous.alternative},請核對`);
  }
  if (invoiceDate === null) warnings.push("日期未讀出,請補填");
  else if (isSuspiciousDate(invoiceDate, options.today)) {
    warnings.push(`日期 ${invoiceDate} 離今天很遠,請核對年份`);
  }

  const invoiceNumberRaw = field(obj, "invoiceNumber");
  const invoiceNumber =
    invoiceNumberRaw === ""
      ? null
      : isTaiwanDoc
        ? normalizeInvoiceNumber(invoiceNumberRaw)
        : normalizeForeignDocNumber(invoiceNumberRaw);
  if (invoiceNumberRaw !== "" && invoiceNumber === null) {
    warnings.push(`單據號碼格式不正確(「${invoiceNumberRaw}」),已略去`);
  } else if (invoiceNumber === null && UNIFORM_INVOICE_TYPES.includes(docType)) {
    warnings.push("統一發票但未讀出發票號碼,請補填(去重與扣抵都靠它)");
  }

  const taxIdLabel = isTaiwanDoc ? "統編不是 8 碼數字" : "統一編號格式不正確";
  const parseTaxId = (raw: string) => (isTaiwanDoc ? normalizeTaxId(raw) : normalizeForeignTaxId(raw));

  const sellerTaxIdRaw = field(obj, "sellerTaxId");
  const sellerTaxId = sellerTaxIdRaw === "" ? null : parseTaxId(sellerTaxIdRaw);
  if (sellerTaxIdRaw !== "" && sellerTaxId === null) {
    warnings.push(`賣方${taxIdLabel}(「${sellerTaxIdRaw}」),已略去`);
  }

  const buyerTaxIdRaw = field(obj, "buyerTaxId");
  const buyerTaxId = buyerTaxIdRaw === "" ? null : parseTaxId(buyerTaxIdRaw);
  if (buyerTaxIdRaw !== "" && buyerTaxId === null) {
    warnings.push(`買方${taxIdLabel}(「${buyerTaxIdRaw}」),已略去`);
  }
  // 只有台灣單據、且有設定公司統編時才談「打錯本公司統編」
  if (
    isTaiwanDoc &&
    options.companyTaxId !== null &&
    buyerTaxId !== null &&
    buyerTaxId !== options.companyTaxId
  ) {
    warnings.push(`買方統編 ${buyerTaxId} 不是本公司統編,請確認是否打錯統編`);
  }

  // 國外單據不記稅額(見 core 的 taxAmountApplies):模型就算回了也不收
  const taxAmountRaw = taxAmountApplies(docType) ? field(obj, "taxAmount") : "";
  const taxAmount = taxAmountRaw === "" ? null : normalizeAmount(taxAmountRaw);
  if (taxAmountRaw !== "" && taxAmount === null) {
    warnings.push(`稅額格式不正確(「${taxAmountRaw}」),已略去`);
  }
  if (taxAmount !== null) {
    const net = Number(amount) - Number(taxAmount);
    if (net <= 0) {
      warnings.push(`稅額 ${taxAmount} 不小於總額 ${amount},其中一個應該讀錯了,請核對`);
    } else if (isTaiwanDoc && UNIFORM_INVOICE_TYPES.includes(docType)) {
      // 台灣營業稅 5%:未稅額 = 含稅總額 − 稅額,稅額應約等於未稅額 × 5%。
      //
      // 不要反推「含稅 ≈ 稅額 × 21」—— 發票上的稅額是進位到整數的,那個誤差
      // 乘 21 倍後可達 ±10 元,會讓正常發票(如 1050 + 53 = 1103)被誤判。
      // 稅率是各國各自的事(泰國 7%),所以這個檢查只對台幣台灣單據做。
      if (Math.abs(net * 0.05 - Number(taxAmount)) > 1) {
        warnings.push(`金額 ${amount} 與稅額 ${taxAmount} 不符 5% 營業稅比例,請核對`);
      }
    }
  }

  const categoryCodeRaw = field(obj, "categoryCode");
  const categoryCode =
    categoryCodeRaw !== "" && options.categoryCodes.includes(categoryCodeRaw) ? categoryCodeRaw : null;
  if (categoryCode === null) warnings.push("分類未能判斷,請手動選擇");

  const lineItems = normalizeLineItems(obj.items);
  const nonMeal = nonMealWarning(lineItems, categoryCode, options.categoryCodes);
  if (nonMeal !== null) warnings.push(nonMeal);

  const sellerNameRaw = field(obj, "sellerName");
  const summaryRaw = field(obj, "summary");

  return {
    ok: true,
    value: {
      docType,
      invoiceNumber,
      invoiceDate,
      sellerName: sellerNameRaw === "" ? null : sellerNameRaw,
      sellerNameZh:
        sellerNameRaw === "" ? null : normalizeTranslation(field(obj, "sellerNameZh"), sellerNameRaw),
      sellerTaxId,
      buyerTaxId,
      currency,
      amount,
      taxAmount,
      categoryCode,
      deductibility: assessDeductibility({ docType, buyerTaxId, companyTaxId: options.companyTaxId }),
      summary: summaryRaw === "" ? null : summaryRaw,
      lineItems,
      warnings,
    },
  };
}
