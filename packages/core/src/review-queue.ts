/**
 * 待審核清單:依日期、商店排好,標出疑似重複的單據。
 *
 * 發票號碼相同的由資料庫唯一索引擋(鐵律 4);這裡處理的是**沒有號碼可以比**的
 * 收據 —— 只能從「同一天、同一間店」推測,所以一律只提醒,不自動刪。
 */

import { normalizeCurrency } from "./daily-limit";
import { amountToCents } from "./money";
import { confirmBlocker, type ReceiptStatus, type RecognitionStatus } from "./receipt";
import { reviewWarnings } from "./recognition";
import { canUnifyShopName, groupByShop, pickShopName, type ShopIdentity, type ShopName } from "./shop";

/** 一次最多選幾張上傳 */
export const BATCH_UPLOAD_MAX = 50;
/** 批次動作一次最多處理幾張 */
export const BATCH_ACTION_MAX = 200;

export interface ReviewReceipt extends ShopIdentity {
  id: string;
  status: ReceiptStatus;
  invoiceDate: string | null;
  invoiceNumber: string | null;
  currency: string;
  amount: string;
  recognitionStatus: RecognitionStatus;
  recognitionWarnings: readonly string[] | null;
  excludedFromReport: boolean;
}

/**
 * - same-amount:同日同店同金額,很可能是同一張拍了兩次(單據號碼不同的不算)
 * - same-shop:同日同店有好幾張,金額不同,要看一下合不合理
 */
export type DuplicateHint = "same-amount" | "same-shop" | null;

export interface ReviewItem<T> {
  receipt: T;
  duplicate: DuplicateHint;
  /** 還不能確認入帳的原因 */
  blocker: string | null;
  /** 可以放心一起勾的:沒有缺資料(含店名)、沒有辨識失敗、沒有疑似重複、AI 也沒有要人核對的提示 */
  isClean: boolean;
}

export interface ReviewShop<T> {
  name: ShopName | null;
  /** 有單據的店名跟代表名不一樣,要把各自的店名列出來 */
  hasNameVariants: boolean;
  /** 店名不一樣、而且可以改成代表名的;沒把握是同一間的不在裡面 */
  renamable: T[];
  /** 待審核的;標成不列入報帳的已經處理過,不在這裡 */
  items: ReviewItem<T>[];
  /** 同一天同一間店、已經確認、匯出或不列入的,給人對照 */
  settled: T[];
}

export interface ReviewDay<T> {
  /** null = 還沒有日期(辨識中、辨識失敗、沒讀到) */
  date: string | null;
  shops: ReviewShop<T>[];
}

/** 還要人審的:標成不列入報帳的就是審過了 */
function needsReview(r: ReviewReceipt): boolean {
  return r.status === "pending_review" && !r.excludedFromReport;
}

function buildShop<T extends ReviewReceipt>(date: string | null, group: readonly T[]): ReviewShop<T> {
  // 不列入報帳的不會被報出去,不算重複;金額 0 是還沒讀到,沒得比
  const counted =
    date === null
      ? []
      : group.filter((r) => !r.excludedFromReport && amountToCents(r.amount) !== 0);
  const amountKey = (r: T) => `${normalizeCurrency(r.currency)}:${amountToCents(r.amount)}`;
  // 兩張都有號碼而且不一樣,就一定是兩張不同的單據
  const isTwin = (a: T, b: T) =>
    a !== b &&
    amountKey(a) === amountKey(b) &&
    (a.invoiceNumber === null || b.invoiceNumber === null || a.invoiceNumber === b.invoiceNumber);
  const items = group
    .filter(needsReview)
    .map((receipt): ReviewItem<T> => {
      const isCounted = counted.includes(receipt);
      const twins = isCounted ? counted.filter((r) => isTwin(r, receipt)) : [];
      const duplicate: DuplicateHint =
        twins.length > 0 ? "same-amount" : isCounted && counted.length > 1 ? "same-shop" : null;
      const blocker = confirmBlocker(receipt);
      return {
        receipt,
        duplicate,
        blocker,
        isClean:
          blocker === null &&
          // 重新辨識失敗的還留著上一次的內容,要人看過失敗原因
          receipt.recognitionStatus !== "failed" &&
          // 沒有店名就比不出重複
          receipt.sellerName !== null &&
          duplicate === null &&
          reviewWarnings(receipt.recognitionWarnings).length === 0,
      };
    })
    .sort((a, b) => amountToCents(b.receipt.amount) - amountToCents(a.receipt.amount));

  const counts = new Map<string, { shop: T; count: number; confirmedCount: number }>();
  for (const r of group) {
    const key = JSON.stringify([r.sellerName, r.sellerNameZh]);
    const entry = counts.get(key) ?? { shop: r, count: 0, confirmedCount: 0 };
    entry.count += 1;
    if (r.status !== "pending_review") entry.confirmedCount += 1;
    counts.set(key, entry);
  }

  const name = pickShopName([...counts.values()].map(({ shop, ...n }) => ({ ...shop, ...n })));
  const variants =
    name === null
      ? []
      : group.filter(
          (r) =>
            r.sellerName !== name.sellerName ||
            (name.sellerNameZh !== null && r.sellerNameZh !== name.sellerNameZh),
        );
  return {
    name,
    hasNameVariants: variants.length > 0,
    renamable: variants.filter(
      (r) => name !== null && r.status !== "exported" && canUnifyShopName(r, name, group),
    ),
    items,
    // 沒有日期的不是「同一天」,沒得對照
    settled: date === null ? [] : group.filter((r) => !needsReview(r)),
  };
}

/**
 * @param receipts 所有待審核的單據,加上同日期的其他單據(拿來比對重複);
 *                 請依建立時間由舊到新
 */
export function buildReviewDays<T extends ReviewReceipt>(receipts: readonly T[]): ReviewDay<T>[] {
  const byDate = new Map<string | null, T[]>();
  for (const r of receipts) byDate.set(r.invoiceDate, [...(byDate.get(r.invoiceDate) ?? []), r]);

  return [...byDate]
    .map(([date, list]) => ({
      date,
      shops: groupByShop(list)
        .map((g) => buildShop(date, g))
        .filter((s) => s.items.length > 0)
        .sort((a, b) => {
          // 沒有店名的排最後
          if (a.name === null || b.name === null) return Number(a.name === null) - Number(b.name === null);
          return a.name.sellerName.localeCompare(b.name.sellerName, "zh-Hant");
        }),
    }))
    .filter((d) => d.shops.length > 0)
    .sort((a, b) => {
      // 沒有日期的要先補資料,放最上面;其餘新的在前
      if (a.date === null) return -1;
      if (b.date === null) return 1;
      return b.date.localeCompare(a.date);
    });
}
