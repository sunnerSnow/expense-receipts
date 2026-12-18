import { amountToCents, isValidAmount } from "./money";

/**
 * 當日上限:公司對「同一天可以報多少」的規定(例如每天 4,000)。
 *
 * 這是**提醒**,不是鎖:超過時把那一天標出來,由使用者勾選哪幾張不列入報帳,
 * 最後要不要照樣匯出仍由使用者決定。所以這裡只算數字,不擋任何動作。
 */

/** 計算當日合計所需的最小單據形狀(對應 DB receipts 的子集) */
export interface ReceiptForDailyLimit {
  /** 單據日期 `YYYY-MM-DD`;還沒有日期的單據不屬於任何一天,會被略過 */
  invoiceDate: string | null;
  amount: string;
  currency: string;
  excludedFromReport: boolean;
}

export interface DailySpend {
  date: string;
  /** 這一天的單據總張數(含不列入、含外幣) */
  count: number;
  /** 列入報帳的台幣合計 —— 拿來跟上限比的就是這個數字 */
  totalCents: number;
  /** 已勾選「不列入報帳」的台幣合計(讓人看得到自己剔掉了多少) */
  excludedCents: number;
  /** 列入報帳的外幣單據張數。外幣不換算,所以**不計入**當日合計 */
  foreignCount: number;
  /**
   * 列入報帳的外幣合計,每個幣別一筆(依幣別代碼排序)。不換算、不跟上限比,
   * 但要讓人看得到 —— 整天都是泰銖單據時,只顯示「NT$0」會讓人以為沒算到。
   */
  foreignTotals: CurrencyTotal[];
  /** 超過上限多少;沒超過或沒設上限時為 0 */
  overCents: number;
  isOver: boolean;
}

/** 某個幣別的合計(分) */
export interface CurrencyTotal {
  currency: string;
  cents: number;
}

const BASE_CURRENCY = "TWD";

/** 上限的合理範圍上界(NT$1,000,000):擋掉多打幾個零的手誤 */
export const DAILY_LIMIT_MAX_CENTS = 100_000_000;

/**
 * 把單據依日期分組,算出每天列入報帳的台幣合計,並與上限比較。
 *
 * - 「不列入報帳」的單據不算進合計(這正是用來把當日金額壓回上限內的手段)
 * - 外幣單據不算進合計:340 泰銖不是 340 台幣,匯率是會計的決定
 * - 剛好等於上限不算超過
 * - `limitCents` 為 null 表示沒設上限:照樣回傳每日合計,但沒有任何一天算超過
 *
 * 純函式,金額以「分」運算。結果依日期由新到舊排序。
 */
export function summarizeDailySpend(
  receipts: readonly ReceiptForDailyLimit[],
  limitCents: number | null,
): DailySpend[] {
  const days = new Map<string, DailySpend>();
  const foreignByDay = new Map<string, Map<string, number>>();

  for (const r of receipts) {
    if (!r.invoiceDate) continue;
    let day = days.get(r.invoiceDate);
    if (!day) {
      day = {
        date: r.invoiceDate,
        count: 0,
        totalCents: 0,
        excludedCents: 0,
        foreignCount: 0,
        foreignTotals: [],
        overCents: 0,
        isOver: false,
      };
      days.set(r.invoiceDate, day);
    }
    day.count += 1;

    const currency = r.currency.trim() === "" ? BASE_CURRENCY : r.currency.trim().toUpperCase();
    if (currency !== BASE_CURRENCY) {
      if (!r.excludedFromReport) {
        day.foreignCount += 1;
        const byCurrency = foreignByDay.get(r.invoiceDate) ?? new Map<string, number>();
        byCurrency.set(currency, (byCurrency.get(currency) ?? 0) + amountToCents(r.amount));
        foreignByDay.set(r.invoiceDate, byCurrency);
      }
      continue;
    }

    const cents = amountToCents(r.amount);
    if (r.excludedFromReport) day.excludedCents += cents;
    else day.totalCents += cents;
  }

  const result = [...days.values()].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  for (const day of result) {
    day.foreignTotals = sortedTotals(foreignByDay.get(day.date) ?? new Map());
  }
  if (limitCents !== null) {
    for (const day of result) {
      day.overCents = Math.max(0, day.totalCents - limitCents);
      day.isOver = day.overCents > 0;
    }
  }
  return result;
}

function sortedTotals(byCurrency: Map<string, number>): CurrencyTotal[] {
  return [...byCurrency.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, cents]) => ({ currency, cents }));
}

/**
 * 把幾天的列入報帳金額加總成「每個幣別一筆」,台幣排最前面、外幣依代碼排序。
 *
 * 台幣是 0 而且有外幣時不列台幣那一筆(整趟都在國外,「NT$0」只是雜訊);
 * 什麼都沒有時回一筆台幣 0,畫面上才有數字可以顯示。
 */
export function totalsByCurrency(days: readonly DailySpend[]): CurrencyTotal[] {
  let twd = 0;
  const foreign = new Map<string, number>();
  for (const day of days) {
    twd += day.totalCents;
    for (const t of day.foreignTotals) {
      foreign.set(t.currency, (foreign.get(t.currency) ?? 0) + t.cents);
    }
  }
  const rest = sortedTotals(foreign);
  return twd > 0 || rest.length === 0 ? [{ currency: BASE_CURRENCY, cents: twd }, ...rest] : rest;
}

export type DailyLimitInput =
  | { ok: true; cents: number | null }
  | { ok: false; error: string };

/**
 * 驗證使用者輸入的當日上限。留空 = 不設上限(回傳 null)。
 *
 * 0 不接受:上限是 0 等於每一天都超過,幾乎一定是手誤 —— 要取消請留空。
 */
export function parseDailyLimit(input: string): DailyLimitInput {
  const s = input.trim().replace(/,/g, "");
  if (s === "") return { ok: true, cents: null };
  if (!isValidAmount(s)) return { ok: false, error: "上限請填數字,例如 4000" };
  const cents = amountToCents(s);
  if (cents <= 0) return { ok: false, error: "上限要大於 0;不想設上限請留空" };
  if (cents > DAILY_LIMIT_MAX_CENTS) return { ok: false, error: "上限最多 1,000,000" };
  return { ok: true, cents };
}
