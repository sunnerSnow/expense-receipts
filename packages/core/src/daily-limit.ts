import { amountToCents, isValidAmount } from "./money";

/**
 * 當日上限:公司對「同一天可以報多少」的規定(例如每天 4,000)。
 *
 * **上限跟著單據的幣別走,不換算匯率**:台灣的發票跟台幣的上限比,泰國的收據跟
 * 泰銖的上限比。每個幣別各設一個數字,沒設的幣別就沒有上限。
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

/** 各幣別的當日上限:幣別代碼(大寫)→ 上限(分)。沒列出的幣別 = 沒有上限 */
export type DailyLimits = Readonly<Record<string, number>>;

/** 某個幣別的合計(分) */
export interface CurrencyTotal {
  currency: string;
  cents: number;
}

/** 一天裡某個幣別的花費,以及跟那個幣別的上限比的結果 */
export interface CurrencySpend {
  currency: string;
  /** 列入報帳的合計 —— 拿來跟上限比的就是這個數字 */
  totalCents: number;
  /** 已勾選「不列入報帳」的合計(讓人看得到自己剔掉了多少) */
  excludedCents: number;
  /** 這個幣別的當日上限;沒設是 null */
  limitCents: number | null;
  /** 超過上限多少;沒超過或沒設上限時為 0 */
  overCents: number;
  isOver: boolean;
}

export interface DailySpend {
  date: string;
  /** 這一天的單據總張數(含不列入、所有幣別) */
  count: number;
  /** 這一天出現的每個幣別各一筆:台幣在前,其餘依代碼排序 */
  currencies: CurrencySpend[];
  /** 有任何一個幣別超過它的上限 */
  isOver: boolean;
}

const BASE_CURRENCY = "TWD";

/** 上限的合理範圍上界(1,000,000):擋掉多打幾個零的手誤 */
export const DAILY_LIMIT_MAX_CENTS = 100_000_000;

/** 幣別代碼:三個大寫英文字母(ISO 4217 的樣子,不查表) */
export function isCurrencyCode(value: string): boolean {
  return /^[A-Z]{3}$/.test(value);
}

/** 單據上的幣別整理成代碼:去空白、轉大寫,空的視為台幣(舊資料的防守) */
export function normalizeCurrency(raw: string): string {
  const code = raw.trim().toUpperCase();
  return code === "" ? BASE_CURRENCY : code;
}

/** 台幣排最前面,其餘依代碼排序 —— 畫面上的順序要穩定 */
function byCurrency(a: string, b: string): number {
  if (a === b) return 0;
  if (a === BASE_CURRENCY) return -1;
  if (b === BASE_CURRENCY) return 1;
  return a.localeCompare(b);
}

/**
 * 把單據依日期、幣別分組,算出每天每個幣別列入報帳的合計,並各自與該幣別的上限比較。
 *
 * - 「不列入報帳」的單據不算進合計(這正是用來把當日金額壓回上限內的手段)
 * - 不同幣別分開算、不換算:340 泰銖不是 340 台幣,匯率是會計的決定
 * - 剛好等於上限不算超過
 * - 沒設上限的幣別照樣回傳合計,但不會算超過
 *
 * 純函式,金額以「分」運算。結果依日期由新到舊排序。
 */
export function summarizeDailySpend(
  receipts: readonly ReceiptForDailyLimit[],
  limits: DailyLimits,
): DailySpend[] {
  const days = new Map<string, { count: number; byCurrency: Map<string, CurrencySpend> }>();

  for (const r of receipts) {
    if (!r.invoiceDate) continue;
    let day = days.get(r.invoiceDate);
    if (!day) {
      day = { count: 0, byCurrency: new Map() };
      days.set(r.invoiceDate, day);
    }
    day.count += 1;

    const currency = normalizeCurrency(r.currency);
    let spend = day.byCurrency.get(currency);
    if (!spend) {
      spend = {
        currency,
        totalCents: 0,
        excludedCents: 0,
        limitCents: limits[currency] ?? null,
        overCents: 0,
        isOver: false,
      };
      day.byCurrency.set(currency, spend);
    }

    const cents = amountToCents(r.amount);
    if (r.excludedFromReport) spend.excludedCents += cents;
    else spend.totalCents += cents;
  }

  return [...days.entries()]
    .sort(([a], [b]) => (a < b ? 1 : a > b ? -1 : 0))
    .map(([date, day]) => {
      const currencies = [...day.byCurrency.values()].sort((a, b) =>
        byCurrency(a.currency, b.currency),
      );
      for (const c of currencies) {
        if (c.limitCents === null) continue;
        c.overCents = Math.max(0, c.totalCents - c.limitCents);
        c.isOver = c.overCents > 0;
      }
      return { date, count: day.count, currencies, isOver: currencies.some((c) => c.isOver) };
    });
}

/**
 * 把幾天的列入報帳金額加總成「每個幣別一筆」,台幣排最前面、外幣依代碼排序。
 *
 * 合計是 0 的幣別不列(整趟都在國外時,「NT$0」只是雜訊;全部被勾成不列入的幣別也一樣);
 * 什麼都沒有時回一筆台幣 0,畫面上才有數字可以顯示。
 */
export function totalsByCurrency(days: readonly DailySpend[]): CurrencyTotal[] {
  const totals = new Map<string, number>();
  for (const day of days) {
    for (const c of day.currencies) {
      totals.set(c.currency, (totals.get(c.currency) ?? 0) + c.totalCents);
    }
  }
  const result = [...totals.entries()]
    .filter(([, cents]) => cents > 0)
    .sort(([a], [b]) => byCurrency(a, b))
    .map(([currency, cents]) => ({ currency, cents }));
  return result.length > 0 ? result : [{ currency: BASE_CURRENCY, cents: 0 }];
}

/**
 * 設定上限的畫面要列出哪些幣別:台幣、已經設了上限的、單據上出現過的。
 * 這樣去了新的國家,拍過一張收據之後那個幣別就會自己出現,不用手打代碼。
 * 不像幣別代碼的(辨識讀錯的字)不列。
 */
export function limitCurrencies(limits: DailyLimits, seen: readonly string[]): string[] {
  const all = new Set<string>([BASE_CURRENCY, ...Object.keys(limits), ...seen.map(normalizeCurrency)]);
  return [...all].filter(isCurrencyCode).sort(byCurrency);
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
