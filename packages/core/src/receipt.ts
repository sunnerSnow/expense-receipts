/**
 * 單據的共用型別與進項稅額可扣抵判斷。
 *
 * 注意:這些 enum 值與 packages/db 的 schema 欄位 enum 手動保持同步
 * (db 不 import core,維持兩者互不依賴 —— 見 docs/conventions.md)。
 */

import { amountToCents } from "./money";

/** 單據類型 */
export const RECEIPT_DOC_TYPES = [
  "einvoice", // 電子發票證明聯
  "triplicate", // 手開三聯式統一發票
  "duplicate", // 手開二聯式統一發票
  "cash_register", // 收銀機統一發票(舊式,無 QR)
  "receipt", // 普通收據(小規模營業人)
  "foreign", // 國外單據
  "other",
] as const;
export type ReceiptDocType = (typeof RECEIPT_DOC_TYPES)[number];

/**
 * 給人看與給人選的單據類型只有兩種:發票、國外單據。
 *
 * 上面七種是記帳與稅務需要的細分(哪一種發票決定進項稅額能不能扣抵),由掃碼
 * 與 AI 辨識填。使用者報帳時在意的只有「國內的還是國外的」,所以畫面上把
 * 國外單據以外的全部歸成「發票」—— 細分的值仍然留在資料裡,不會因為畫面簡化
 * 而被改掉。
 */
export const DOC_TYPE_GROUPS = ["invoice", "foreign"] as const;
export type DocTypeGroup = (typeof DOC_TYPE_GROUPS)[number];

export function docTypeGroup(docType: ReceiptDocType): DocTypeGroup {
  return docType === "foreign" ? "foreign" : "invoice";
}

/**
 * 使用者把單據選成某一類時,實際要存的類型。
 *
 * 原本就在那一類裡的保持原值(AI 判成二聯式的,選「發票」仍是二聯式);
 * 從國外單據改成發票時沒有細分可以沿用,存成三聯式 —— 手動輸入的發票
 * 會填買方統編的就是這一種。
 */
export function docTypeForGroup(group: DocTypeGroup, current: ReceiptDocType | null): ReceiptDocType {
  if (current !== null && docTypeGroup(current) === group) return current;
  return group === "foreign" ? "foreign" : "triplicate";
}

/**
 * 這種單據要不要記稅額。
 *
 * 國外單據不記:各國稅制不同(泰國 VAT、日本消費稅),報帳只看總金額,
 * 那個稅也不能拿來扣抵台灣的進項稅額。
 */
export function taxAmountApplies(docType: ReceiptDocType): boolean {
  return docType !== "foreign";
}

/** 單據上的一個品項(AI 辨識讀出來的,給人核對用;不進匯出清單) */
export interface ReceiptLineItem {
  /** 單據上印的品名(原文) */
  name: string;
  /** 品名的繁體中文翻譯;原文就是中文、或沒有翻譯時是 null */
  translation: string | null;
  /** 這個品項的金額(原幣,兩位小數字串);讀不出來是 null */
  amount: string | null;
  /** AI 判斷不是吃喝的東西(購物袋、服務費、折扣不算);是伙食或舊資料時沒有這個欄位 */
  nonMeal?: boolean;
}

/** 一張單據最多留幾個品項:超市長收據也夠用,同時擋住模型亂回一大串 */
export const RECEIPT_LINE_ITEMS_MAX = 60;

/** 資料來源 */
export const RECEIPT_SOURCES = ["qr", "ai", "manual"] as const;
export type ReceiptSource = (typeof RECEIPT_SOURCES)[number];

/** 單據狀態:pending_review → confirmed → exported(單向;唯一的例外見 `canReopenExported`) */
export const RECEIPT_STATUSES = ["pending_review", "confirmed", "exported"] as const;
export type ReceiptStatus = (typeof RECEIPT_STATUSES)[number];

/**
 * AI 辨識工作的生命週期(只對 source='ai' 的單據有意義)。
 * - none:不走 AI(QR 或手動輸入)
 * - queued:辨識進行中 —— 此時單據欄位是空殼,不可確認入帳
 * - succeeded:辨識完成,欄位已填,等人工確認
 * - failed:辨識失敗(讀不出金額、API 錯誤、發票號碼撞去重),需人工接手
 */
export const RECOGNITION_STATUSES = ["none", "queued", "succeeded", "failed"] as const;
export type RecognitionStatus = (typeof RECOGNITION_STATUSES)[number];

/** 進項稅額可扣抵判定結果 */
export type Deductibility = "deductible" | "expense_only" | "review";

/** 可以主張進項稅額扣抵的憑證類型(必須是統一發票且買方統編為本公司) */
const TAX_CREDIT_DOC_TYPES: readonly ReceiptDocType[] = [
  "einvoice",
  "triplicate",
  "cash_register",
];

/**
 * 判斷單據的進項稅額可否扣抵。
 *
 * - 統一發票 + 買方統編 = 公司統編 → deductible(可扣抵)
 * - 統一發票 + 買方統編是別人的 → review(可能打錯統編,要人工確認)
 * - 其餘(收據、二聯式、國外單據、未打統編)→ expense_only(僅作費用憑證)
 *
 * `companyTaxId` 為 null 代表**沒有設定公司統編**(例如只報海外單據、或不主張
 * 進項扣抵)。此時遇到「有買方統編的統一發票」不猜可否扣抵,一律回 review 交人工
 * —— 沒有比對基準就宣告 deductible 會是憑空斷言。
 */
export function assessDeductibility(input: {
  docType: ReceiptDocType;
  buyerTaxId: string | null;
  companyTaxId: string | null;
}): Deductibility {
  if (!TAX_CREDIT_DOC_TYPES.includes(input.docType)) return "expense_only";
  if (input.buyerTaxId === null) return "expense_only";
  if (input.companyTaxId === null) return "review";
  if (input.buyerTaxId !== input.companyTaxId) return "review";
  return "deductible";
}

/** 往前走的狀態轉換(除此之外一律拒絕) */
const STATUS_TRANSITIONS: Readonly<Record<ReceiptStatus, readonly ReceiptStatus[]>> = {
  pending_review: ["confirmed"],
  confirmed: ["exported"],
  exported: [],
};

export function canTransitionStatus(from: ReceiptStatus, to: ReceiptStatus): boolean {
  return STATUS_TRANSITIONS[from].includes(to);
}

/**
 * 已匯出的能不能解開、回到 confirmed 再改(ADR-0014)。
 *
 * 刻意不放進 `canTransitionStatus`:那裡放了 exported → confirmed,「確認入帳」就會
 * 變成也能解開單張。解開一律以整批為單位,重匯的檔案才會是完整的一份。
 */
export function canReopenExported(receipt: {
  status: ReceiptStatus;
  exportBatchId: string | null;
}): boolean {
  return receipt.status === "exported" && receipt.exportBatchId !== null;
}

/**
 * 這張單據現在能不能確認入帳;不能就回給人看的原因,可以回 null。
 * 單張確認與批次確認共用。
 */
export function confirmBlocker(receipt: {
  status: ReceiptStatus;
  recognitionStatus: RecognitionStatus;
  invoiceDate: string | null;
  amount: string;
}): string | null {
  if (!canTransitionStatus(receipt.status, "confirmed")) return "此狀態無法確認";
  // 辨識還沒回來,欄位是空殼(金額 0),不能就這樣入帳
  if (receipt.recognitionStatus === "queued") return "AI 辨識中,請等辨識完成再確認";
  // 沒有日期的單據會落在所有月份篩選之外(匯出也撈不到),不可入帳
  if (receipt.invoiceDate === null) return "日期未填,請先補上日期再確認";
  if (amountToCents(receipt.amount) === 0) return "金額為 0,請先填入正確金額再確認";
  return null;
}

/**
 * 能不能在當日報帳「整天一起確認入帳」;可以回 null,不行回原因。
 *
 * 比 `confirmBlocker` 多擋一種:辨識失敗、還沒有人接手的。它可能還留著上一次的內容,
 * 要點進去看過(人改過之後失敗訊息會清掉)。待審核頁是一張一張勾的,不受這條限制。
 */
export function dayConfirmBlocker(
  receipt: Parameters<typeof confirmBlocker>[0] & { recognitionError: string | null },
): string | null {
  if (
    receipt.status === "pending_review" &&
    receipt.recognitionStatus === "failed" &&
    receipt.recognitionError
  ) {
    return `辨識失敗,請點進去核對:${receipt.recognitionError}`;
  }
  return confirmBlocker(receipt);
}

/**
 * 「不列入報帳」:單據與影像都留著,但不算進統計,匯出也不帶走。
 *
 * 用途:拍了才發現是私人消費、公司不給報的項目,或同一筆消費的第二張憑證。
 * 刻意做成與狀態機**無關**的旗標 —— 它不是流程的一關,而是「這張算不算數」,
 * 可以來回切換;狀態照樣是 pending_review → confirmed。
 *
 * 唯一的限制是鐵律 5:已匯出的單據不可修改,所以也不能改這個旗標。
 * (不列入的單據不會被匯出,所以實務上 exported 的單據旗標一定是 false。)
 */
export function canChangeReportInclusion(status: ReceiptStatus): boolean {
  return status !== "exported";
}

/**
 * 這張單據會不會被匯出帶走。
 *
 * 撈取條件的唯一出處:匯出頁的預覽與實際匯出都要問這裡,兩邊才不會對不起來。
 */
export function isExportable(receipt: {
  status: ReceiptStatus;
  excludedFromReport: boolean;
  exportBatchId: string | null;
}): boolean {
  return (
    receipt.status === "confirmed" &&
    !receipt.excludedFromReport &&
    receipt.exportBatchId === null
  );
}

/**
 * 解開的那一批能不能取消、放回已匯出(ADR-0015)。
 *
 * 要整批都還在、而且一張都沒動過:放回去之後,資料才跟已經交出去的檔案一致。
 * `receiptCount` 是匯出當時的張數,少一張就是被刪掉、或已經匯出到別批了。
 * 解開時兩個時間設成一樣,之後任何修改都會更新 `updatedAt`,不同就是動過。
 */
export function canUndoReopen(
  receiptCount: number,
  receipts: readonly {
    status: ReceiptStatus;
    excludedFromReport: boolean;
    exportBatchId: string | null;
    reopenedAt: Date | null;
    updatedAt: Date;
  }[],
): boolean {
  return (
    receiptCount > 0 &&
    receipts.length === receiptCount &&
    receipts.every(
      (r) => isExportable(r) && r.reopenedAt?.getTime() === r.updatedAt.getTime(),
    )
  );
}
