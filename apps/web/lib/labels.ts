import type {
  Deductibility,
  DocTypeGroup,
  ReceiptStatus,
  ReceiptSource,
} from "@expense-receipts/core";

export const STATUS_LABELS: Record<ReceiptStatus, string> = {
  pending_review: "待確認",
  confirmed: "已確認",
  exported: "已匯出",
};

export const DEDUCTIBILITY_LABELS: Record<Deductibility, string> = {
  deductible: "可扣抵",
  expense_only: "費用憑證",
  review: "統編待確認",
};

export const SOURCE_LABELS: Record<ReceiptSource, string> = {
  qr: "掃碼",
  ai: "AI 辨識",
  manual: "手動輸入",
};

/**
 * 狀態的 chip 樣式。
 *
 * 狀態同時用顏色與形狀編碼,才能在列表裡一眼掃出「哪些還要處理」:
 * 待確認=琥珀(要你動作)、已確認=綠(完成)、已匯出=灰(鎖定)。
 */
export const STATUS_CHIP: Record<ReceiptStatus, string> = {
  pending_review: "chip chip-warn",
  confirmed: "chip chip-ok",
  exported: "chip chip-locked",
};

export const DEDUCTIBILITY_CHIP: Record<Deductibility, string> = {
  deductible: "chip chip-ok",
  expense_only: "chip",
  review: "chip chip-warn",
};

/**
 * 畫面上的單據類型只有兩種(歸類規則在 core 的 `docTypeGroup`)。
 * 資料裡的七種細分是給扣抵判斷與匯出清單用的,不給人選。
 */
export const DOC_TYPE_GROUP_LABELS: Record<DocTypeGroup, string> = {
  invoice: "發票",
  foreign: "國外單據",
};

/**
 * 列表上顯示的賣方:有中文名稱時寫成「原文(中文)」,外文店名才看得懂是哪一家。
 * 沒有店名時退回統編,再沒有就用 `fallback`。
 */
export function sellerTitle(
  seller: { sellerName: string | null; sellerNameZh: string | null; sellerTaxId?: string | null },
  fallback: string,
): string {
  if (seller.sellerName) {
    return seller.sellerNameZh ? `${seller.sellerName}(${seller.sellerNameZh})` : seller.sellerName;
  }
  return seller.sellerTaxId ?? fallback;
}
