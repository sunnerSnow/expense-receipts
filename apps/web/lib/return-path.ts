import { safeReturnPath } from "@expense-receipts/core";

const DAILY = "/receipts/daily";
const REVIEW = "/receipts/review";
const RETURN_PAGES = ["/receipts", DAILY, REVIEW];

/** 單據明細的連結,帶上「從哪一頁來」(含那頁的日期、篩選),處理完才回得去 */
export function receiptHref(id: string, back: string): string {
  return `/receipts/${id}?back=${encodeURIComponent(back)}`;
}

/** 讀網址或表單帶來的 `back`;沒帶或不合格是 null */
export function readBack(value: unknown): string | null {
  return safeReturnPath(value, RETURN_PAGES);
}

/** 回去時停在那一張單據 */
export function backToReceipt(back: string, id: string): string {
  // 首頁一天一列,沒有單張單據可以停
  return back.startsWith("/receipts/") ? `${back}#r-${id}` : back;
}

/** 那一張已經不在原本的清單上時,停在那一天 */
export function backToDay(back: string, date: string | null): string {
  return date ? `${back}#d-${date}` : back;
}

export function isReviewPath(back: string): boolean {
  return back === REVIEW;
}

export function backLabel(back: string | null): string {
  if (back?.startsWith(DAILY)) return "← 回當日報帳";
  if (back && isReviewPath(back)) return "← 回待審核";
  return "← 回列表";
}
