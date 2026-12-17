import { and, eq, gte, lte } from "drizzle-orm";
import { appSettings, receipts } from "@expense-receipts/db";
import {
  amountToCents,
  summarizeDailySpend,
  type DailySpend,
  type DateRange,
} from "@expense-receipts/core";
import { getDb } from "./db";

/** 目前的當日上限(分);沒設定時為 null */
export async function getDailyLimitCents(): Promise<number | null> {
  const [row] = await getDb()
    .select({ dailyLimit: appSettings.dailyLimit })
    .from(appSettings)
    .where(eq(appSettings.id, 1))
    .limit(1);
  return row?.dailyLimit ? amountToCents(row.dailyLimit) : null;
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
 * 某個日期區間裡(兩端都包含)超過當日上限的日子(由新到舊)。沒設上限時一律是空的。
 *
 * 列表頁、每日明細、匯出頁、匯出動作都用這一個:三個地方對「哪幾天超過」的答案必須一樣。
 * 所有狀態的單據都算(待確認的也是花掉的錢);不列入報帳與外幣不算,規則在 core。
 */
export async function findOverLimitDays(
  range: DateRange,
): Promise<{ limitCents: number | null; days: DailySpend[] }> {
  const limitCents = await getDailyLimitCents();
  if (limitCents === null) return { limitCents, days: [] };

  const rows = await getDb()
    .select({
      invoiceDate: receipts.invoiceDate,
      amount: receipts.amount,
      currency: receipts.currency,
      excludedFromReport: receipts.excludedFromReport,
    })
    .from(receipts)
    .where(and(gte(receipts.invoiceDate, range.start), lte(receipts.invoiceDate, range.end)));

  return { limitCents, days: summarizeDailySpend(rows, limitCents).filter((d) => d.isOver) };
}
