/**
 * 預設分類(會計科目式)。
 *
 * 這是 db seed 的資料來源;實際分類存在 DB,可增減改名。
 * AI 辨識(Phase 2)的分類建議也以 DB 中的現行清單為準,不是這份常數。
 */
export interface CategorySeed {
  code: string;
  name: string;
}

export const DEFAULT_CATEGORIES: readonly CategorySeed[] = [
  { code: "transport", name: "交通費" },
  { code: "meals", name: "伙食費" },
];
