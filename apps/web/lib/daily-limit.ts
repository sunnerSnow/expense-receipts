import { and, eq, gte, lte } from "drizzle-orm";
import { dailyLimits, receipts } from "@expense-receipts/db";
import {
  LIMIT_CURRENCY,
  amountToCents,
  summarizeDailySpend,
  type DailySpend,
  type DateRange,
} from "@expense-receipts/core";
import { getDb } from "./db";
import { getUsdRates } from "./exchange-rates";

/** 目前的當日上限(美金分);沒設是 null */
export async function getDailyLimit(): Promise<number | null> {
  const rows = await getDb()
    .select({ amount: dailyLimits.amount })
    .from(dailyLimits)
    .where(eq(dailyLimits.currency, LIMIT_CURRENCY));
  return rows[0] ? amountToCents(rows[0].amount) : null;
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

export interface LimitCheck {
  /** 超過上限的日子 */
  over: DailySpend[];
  /** 有單據查不到當天匯率、無法判斷有沒有超過的日子 */
  uncertain: DailySpend[];
}

/**
 * 檢查某個日期區間(兩端都包含)有哪幾天超過當日上限(由新到舊)。沒設上限時一律是空的。
 *
 * 列表頁、匯出頁、匯出動作都用這一個:幾個地方對「哪幾天超過」的答案必須一樣。
 * 所有狀態的單據都算(待確認的也是花掉的錢);不列入報帳的不算;各幣別用當天匯率
 * 換成美金再加總,規則在 core。
 */
export async function checkDailyLimit(range: DateRange): Promise<LimitCheck> {
  const limitCents = await getDailyLimit();
  if (limitCents === null) return { over: [], uncertain: [] };

  const rows = await getDb()
    .select({
      invoiceDate: receipts.invoiceDate,
      amount: receipts.amount,
      currency: receipts.currency,
      excludedFromReport: receipts.excludedFromReport,
    })
    .from(receipts)
    .where(and(gte(receipts.invoiceDate, range.start), lte(receipts.invoiceDate, range.end)));

  const rates = await getUsdRates(rows.map((r) => ({ date: r.invoiceDate, currency: r.currency })));
  const days = summarizeDailySpend(rows, limitCents, rates);
  return { over: days.filter((d) => d.isOver), uncertain: days.filter((d) => d.isUncertain) };
}
