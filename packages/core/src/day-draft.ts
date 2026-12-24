/** 當日報帳還沒存的勾選 */
export interface DayDraft {
  /** 跟資料庫不一樣的勾選:單據 id → 不列入 */
  changed: ReadonlyMap<string, boolean>;
  /** 自動挑選還沒確認時,使用者原本的勾選(不列入的 id);按取消就回到這裡 */
  beforePick: ReadonlySet<string> | null;
}

/**
 * 在別處(單據明細)把一張改成 `excluded` 並存檔後,更新還沒存的草稿:那一張以剛存的為準,
 * 其他的照舊。`beforePick` 也要改 —— 否則按「取消」會把剛存的設定蓋回去。
 * 沒有東西要記了就回 null。
 */
export function settleDraftItem(draft: DayDraft, id: string, excluded: boolean): DayDraft | null {
  const changed = new Map(draft.changed);
  changed.delete(id);
  if (draft.beforePick === null) return changed.size === 0 ? null : { changed, beforePick: null };
  const beforePick = new Set(draft.beforePick);
  if (excluded) beforePick.add(id);
  else beforePick.delete(id);
  return { changed, beforePick };
}
