/**
 * 日期區間:每日明細與匯出都用「從哪一天到哪一天」選單據(ADR-0011)。
 *
 * 報帳不一定照月份走 —— 一趟出差可能跨月(11/20–12/3),同一個月也可能有兩趟。
 * 所以期間是使用者自己指定的起訖日,兩端都包含。
 *
 * 日期一律是 `YYYY-MM-DD` 字串(與 `receipts.invoice_date` 相同),字串比較就是
 * 日期比較,不經過 `Date` 的時區換算。
 */

/** 兩端都包含的日期區間 */
export interface DateRange {
  /** 起日 `YYYY-MM-DD` */
  start: string;
  /** 訖日 `YYYY-MM-DD`(包含這一天) */
  end: string;
}

/** 一次最多選幾天:一趟出差用不到這麼長,上限是用來擋打錯年份的 */
export const DATE_RANGE_MAX_DAYS = 366;

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** 是不是真的存在的日期(`2026-02-30` 不是) */
export function isCalendarDate(value: string): boolean {
  const m = DATE_RE.exec(value);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (year < 2000 || year > 2100) return false;
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

function toUtcDay(date: string): number {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return Date.UTC(y, m - 1, d) / 86_400_000;
}

/** 區間有幾天(兩端都算;同一天是 1) */
export function dateRangeDays(range: DateRange): number {
  return toUtcDay(range.end) - toUtcDay(range.start) + 1;
}

export type DateRangeResult = { ok: true; range: DateRange } | { ok: false; error: string };

/**
 * 檢查使用者輸入的起訖日。
 *
 * 只填一邊時當成「只看那一天」—— 查某一天的明細是常見用法,不該逼人填兩次。
 */
export function parseDateRange(from: string, to: string): DateRangeResult {
  const start = from.trim() || to.trim();
  const end = to.trim() || from.trim();
  if (start === "") return { ok: false, error: "請選擇日期" };
  if (!isCalendarDate(start) || !isCalendarDate(end)) return { ok: false, error: "日期格式不正確" };
  if (start > end) return { ok: false, error: "開始日期不能晚於結束日期" };
  const range = { start, end };
  if (dateRangeDays(range) > DATE_RANGE_MAX_DAYS) {
    return { ok: false, error: `一次最多選 ${DATE_RANGE_MAX_DAYS} 天` };
  }
  return { ok: true, range };
}

/** `YYYY-MM` 那個月的第一天到最後一天;格式不對時回 null */
export function monthToDateRange(month: string): DateRange | null {
  const m = /^(\d{4})-(\d{2})$/.exec(month);
  if (!m) return null;
  const year = Number(m[1]);
  const mon = Number(m[2]);
  if (mon < 1 || mon > 12) return null;
  // 下個月的第 0 天 = 這個月的最後一天
  const last = new Date(Date.UTC(year, mon, 0)).getUTCDate();
  const start = `${month}-01`;
  const end = `${month}-${String(last).padStart(2, "0")}`;
  return isCalendarDate(start) ? { start, end } : null;
}

/** 給人看的區間:`2026-11-20 ~ 2026-12-03`;同一天只寫一次 */
export function formatDateRange(range: DateRange): string {
  return range.start === range.end ? range.start : `${range.start} ~ ${range.end}`;
}

/** 區間的檔名片段:`2026-11-20_2026-12-03`;同一天只寫一次 */
export function dateRangeSlug(range: DateRange): string {
  return range.start === range.end ? range.start : `${range.start}_${range.end}`;
}

/** `YYYY-MM` 往後(正數)或往前(負數)移幾個月 */
export function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split("-").map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

/**
 * 月曆的格子:一週從週日開始,每格是 `YYYY-MM-DD`,不屬於這個月的位置是 null。
 * 長度一定是 7 的倍數;月份格式不對時回空陣列。
 */
export function calendarMonthDays(month: string): (string | null)[] {
  const range = monthToDateRange(month);
  if (!range) return [];
  const [y, m] = month.split("-").map(Number) as [number, number];
  const lead = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
  const count = Number(range.end.slice(8));
  const cells: (string | null)[] = Array.from({ length: lead }, () => null);
  for (let d = 1; d <= count; d += 1) cells.push(`${month}-${String(d).padStart(2, "0")}`);
  while (cells.length % 7 !== 0) cells.push(null);
  return cells;
}

/** 在月曆上選到一半的區間:只點了一天時 `end` 是 null */
export interface DateRangeDraft {
  start: string;
  end: string | null;
}

/**
 * 在月曆上點一天之後,選取變成什麼。
 *
 * - 還沒選、或已經選好一段:這一天當新的起點(重新選)
 * - 已經點了起點:這一天當終點;點到比起點早的日子就自動對調
 * - 同一天點兩下 = 只選那一天
 */
export function pickRangeDay(draft: DateRangeDraft | null, day: string): DateRangeDraft {
  if (!draft || draft.end !== null) return { start: day, end: null };
  return day < draft.start ? { start: day, end: draft.start } : { start: draft.start, end: day };
}
