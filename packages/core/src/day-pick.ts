import { normalizeCurrency } from "./daily-limit";
import { LIMIT_CURRENCY, type DayRates } from "./exchange-rate";
import { amountToCents } from "./money";
import { groupBySimilarShop, type ShopIdentity } from "./shop";

/** 自動挑選所需的最小單據形狀;都是同一天的 */
export interface ReceiptForDayPick extends ShopIdentity {
  id: string;
  amount: string;
  currency: string;
  /** 現在是不是「不列入」;只影響已匯出與無法比較的 */
  excluded: boolean;
  /** 已匯出,不能再改 */
  locked: boolean;
}

/** 組合太多時,把金額相近的合併成這麼多格再算 */
const MAX_STEPS = 20_000;

/** 換成美金分,無條件進位:逐張進位後加起來沒超過,合計就一定沒超過 */
function usdCostCents(r: ReceiptForDayPick, rates: DayRates): number | null {
  const currency = normalizeCurrency(r.currency);
  const perUsd = currency === LIMIT_CURRENCY ? 1 : rates[currency];
  if (perUsd === undefined || !Number.isFinite(perUsd) || perUsd <= 0) return null;
  // 先去掉浮點誤差,免得 100.0000001 進位成 101
  return Math.ceil(Number((amountToCents(r.amount) / perUsd).toFixed(4)));
}

/**
 * 從一天的單據裡挑出最接近、但不超過當日上限的組合,同一間店(看店名)最多一張。
 * 只是建議,要由人確認後才存檔;不要的話回到人原本挑的。
 *
 * - 整天的都拿來重新組合,已經勾「不列入」的也算 —— 只從剩下的挑,會比人自己挑的還差
 * - 已匯出的照算進合計,同一間店也不再挑
 * - 沒有金額、查不到匯率的無法比較,維持原樣
 *
 * @returns 該「不列入」的 id(其餘都列入);沒有任何一張放得進上限時回 null
 */
export function pickForDailyLimit(
  receipts: readonly ReceiptForDayPick[],
  limitCents: number,
  rates: DayRates,
): string[] | null {
  let budget = limitCents;
  const shops: { id: string; cost: number }[][] = [];
  for (const group of groupBySimilarShop(receipts.filter((r) => !(r.locked && r.excluded)))) {
    const priced = group.flatMap((r) => {
      const cost = usdCostCents(r, rates);
      return cost === null || cost <= 0 ? [] : [{ id: r.id, cost, locked: r.locked }];
    });
    const locked = priced.filter((r) => r.locked);
    budget -= locked.reduce((sum, r) => sum + r.cost, 0);
    // 這間店已經匯出過一張:其餘的都不挑
    shops.push(priced.filter((r) => !r.locked).map((r) => ({ ...r, cost: locked.length > 0 ? Infinity : r.cost })));
  }

  // 每一格只留最接近上限的一種組合;一間店一間店加進去
  const step = Math.max(1, Math.ceil(limitCents / MAX_STEPS));
  let best = new Map<number, { sum: number; ids: string[] }>([[0, { sum: 0, ids: [] }]]);
  for (const shop of shops) {
    const next = new Map(best);
    for (const { sum, ids } of best.values()) {
      for (const r of shop) {
        const total = sum + r.cost;
        if (total > budget) continue;
        const slot = Math.floor(total / step);
        if (total > (next.get(slot)?.sum ?? -1)) next.set(slot, { sum: total, ids: [...ids, r.id] });
      }
    }
    best = next;
  }

  const picked = [...best.values()].reduce((a, b) => (b.sum > a.sum ? b : a)).ids;
  if (picked.length === 0) return null;
  const compared = new Set(shops.flat().map((r) => r.id));
  return receipts
    .filter((r) => (compared.has(r.id) ? !picked.includes(r.id) : r.excluded))
    .map((r) => r.id);
}
