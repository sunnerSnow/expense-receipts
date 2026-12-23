/**
 * 匯率換算:把單據的原幣換成美金,用來跟當日上限比(ADR-0012)。
 *
 * 只有規則,不抓資料 —— 匯率從哪裡來、存在哪裡是 apps 層的事。
 * 匯率一律表示成「1 美金 = 多少外幣」。
 */

export const LIMIT_CURRENCY = "USD";

/** 某一天各幣別的匯率:幣別 → 1 美金等於多少。查不到的幣別不在裡面 */
export type DayRates = Readonly<Record<string, number>>;

/** 日期 → 那一天的匯率 */
export type RatesByDate = Readonly<Record<string, DayRates>>;

/** 匯率來源回的一筆 */
export interface RateQuote {
  /** 這個匯率是哪一天公布的 */
  date: string;
  perUsd: number;
}

/** 那一天沒有公布時,最多往前找幾天(要跨得過春節、宋干節這種長假) */
export const RATE_LOOKBACK_DAYS = 10;

/** 日期加減天數 */
export function shiftDate(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * 從一串報價裡挑出某一天適用的匯率:當天有就用當天,沒有(假日、還沒公布)就用
 * 之前最近的一筆。超過 `RATE_LOOKBACK_DAYS` 天以前的不算,當成查不到。
 */
export function pickRate(quotes: readonly RateQuote[], date: string): RateQuote | null {
  const earliest = shiftDate(date, -RATE_LOOKBACK_DAYS);
  let best: RateQuote | null = null;
  for (const q of quotes) {
    if (!Number.isFinite(q.perUsd) || q.perUsd <= 0) continue;
    if (q.date > date || q.date < earliest) continue;
    if (best === null || q.date > best.date) best = q;
  }
  return best;
}

/** 存著的匯率隔多久才值得再查一次 */
const RATE_RECHECK_MS = 6 * 60 * 60 * 1000;
/** 單據日期過了幾天之後,當天的匯率不會再補上來(是假日,不是還沒公布) */
const RATE_SETTLED_DAYS = 3;

/**
 * 存著的匯率要不要重查:當天拍的單據,當下通常只查得到前一天的匯率,
 * 隔天當天的匯率公布了就該換成正確的那一筆。
 */
export function shouldRecheckRate(
  stored: { date: string; rateDate: string; fetchedAt: Date },
  now: Date,
): boolean {
  if (stored.rateDate === stored.date) return false;
  const settled = new Date(`${shiftDate(stored.date, RATE_SETTLED_DAYS)}T00:00:00Z`);
  if (stored.fetchedAt >= settled) return false;
  return now.getTime() - stored.fetchedAt.getTime() > RATE_RECHECK_MS;
}

/** 原幣金額(分)→ 美金(分),四捨五入;沒有匯率時回 null,不猜 */
export function toUsdCents(cents: number, currency: string, rates: DayRates): number | null {
  if (currency === LIMIT_CURRENCY) return cents;
  const perUsd = rates[currency];
  if (perUsd === undefined || !Number.isFinite(perUsd) || perUsd <= 0) return null;
  return Math.round(cents / perUsd);
}
