import { settleDraftItem, type DayDraft } from "@expense-receipts/core";

/*
  還沒存的勾選:點進單據再回來時,元件會重新掛載、state 歸零,所以另外記在這裡。
  只在瀏覽器的事件處理裡寫入,重新整理就清掉;伺服器上永遠是空的,不會跨使用者共用。
*/

const dayDrafts = new Map<string, DayDraft>();

export function readDayDraft(date: string): DayDraft | undefined {
  return dayDrafts.get(date);
}

export function writeDayDraft(date: string, draft: DayDraft | null): void {
  if (draft === null || (draft.changed.size === 0 && draft.beforePick === null)) dayDrafts.delete(date);
  else dayDrafts.set(date, draft);
}

/** 在單據明細改過「不列入」的,以那邊的為準 */
export function settleDayDraft(date: string, id: string, excluded: boolean): void {
  const draft = dayDrafts.get(date);
  if (draft) writeDayDraft(date, settleDraftItem(draft, id, excluded));
}

let reviewPicks: ReadonlySet<string> = new Set();

export function readReviewPicks(): ReadonlySet<string> {
  return reviewPicks;
}

export function writeReviewPicks(picks: ReadonlySet<string>): void {
  reviewPicks = picks;
}

/** 重新辨識後的內容還沒有人看過,不能還勾著 */
export function forgetReviewPick(id: string): void {
  reviewPicks = new Set([...reviewPicks].filter((p) => p !== id));
}
