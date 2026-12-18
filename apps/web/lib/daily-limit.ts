import { and, gte, lte } from "drizzle-orm";
import { dailyLimits, receipts } from "@expense-receipts/db";
import {
  amountToCents,
  summarizeDailySpend,
  type DailyLimits,
  type DailySpend,
  type DateRange,
} from "@expense-receipts/core";
import { getDb } from "./db";

/** 目前各幣別的當日上限(幣別 → 分);沒設的幣別不在裡面 */
export async function getDailyLimits(): Promise<DailyLimits> {
  const rows = await getDb()
    .select({ currency: dailyLimits.currency, amount: dailyLimits.amount })
    .from(dailyLimits);
  return Object.fromEntries(rows.map((r) => [r.currency, amountToCents(r.amount)]));
}

/** `YYYY-MM` 的起訖日期(含起、不含訖) */
export function monthBounds(month: string): { start: string; next: string } {
  const [y, m] = month.split("-").map(Number);
  const year = y ?? new Date().getFullYear();
  const mon = m ?? 1;
  const next =
    mon === 12 ? `${year + 1}-01-01` : `${year}-${String(mon + 1).padStart(2, "0")}-01`;
  return { start: `${month}-01`, next };
}

/**
 * 某個日期區間裡(兩端都包含)超過當日上限的日子(由新到舊)。沒設任何上限時一律是空的。
 *
 * 列表頁、每日明細、匯出頁、匯出動作都用這一個:幾個地方對「哪幾天超過」的答案必須一樣。
 * 所有狀態的單據都算(待確認的也是花掉的錢);不列入報帳的不算;每個幣別跟自己的上限比,
 * 規則在 core。
 */
export async function findOverLimitDays(range: DateRange): Promise<DailySpend[]> {
  const limits = await getDailyLimits();
  if (Object.keys(limits).length === 0) return [];

  const rows = await getDb()
    .select({
      invoiceDate: receipts.invoiceDate,
      amount: receipts.amount,
      currency: receipts.currency,
      excludedFromReport: receipts.excludedFromReport,
    })
    .from(receipts)
    .where(and(gte(receipts.invoiceDate, range.start), lte(receipts.invoiceDate, range.end)));

  return summarizeDailySpend(rows, limits).filter((d) => d.isOver);
}
