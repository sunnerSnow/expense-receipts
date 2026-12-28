/**
 * 「10/12/2026」是 10 月 12 日還是 12 月 10 日。
 *
 * 光看單據判斷不出來:同一個國家的不同店家,日/月/年與月/日/年都有人印。能用的線索
 * 是上傳日 —— 收據都是當月或前後不久上傳的,12 月上傳的 10/12 幾乎一定是 12 月 10 日。
 * 所以兩種讀法都列出來,先看哪個落在上傳當月或前一個月,再取不在未來、離上傳日最近的。
 */

import { isCalendarDate } from "./date-range";
import { resolvePrintedYear, toAsciiDigits } from "./local-calendar";

/** 開頭兩組都是一到兩碼、年份在最後或沒印;年份在最前面的(2026/12/10)順序是固定的,不算 */
const DAY_MONTH_RE = /^\D*(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{4}|\d{2}))?(?![/.-]?\d)/;

export interface AmbiguousDate {
  /** 判斷出來的日期 `YYYY-MM-DD` */
  date: string;
  /** 另一種讀法也說得通時是那個日期,要請人核對;否則 null */
  alternative: string | null;
}

/** 不在未來;留一天給時差 */
function notFuture(date: string, uploadedOn: string): boolean {
  return Date.parse(date) - Date.parse(uploadedOn) <= 86_400_000;
}

/** 上傳當月或前一個月 */
function isRecentMonth(date: string, uploadedOn: string): boolean {
  const months = (s: string) => Number(s.slice(0, 4)) * 12 + Number(s.slice(5, 7));
  const diff = months(uploadedOn) - months(date);
  return notFuture(date, uploadedOn) && diff <= 1;
}

/**
 * 日月順序看不出來的日期,依上傳日決定;順序本來就清楚(或根本不是這種格式)回 null。
 *
 * @param printedDate 單據上印的日期,照抄
 * @param printedYear 單據上印的年份,照抄(可能是佛曆,換算見 `resolvePrintedYear`)
 * @param uploadedOn 上傳那天 `YYYY-MM-DD`
 */
export function resolveAmbiguousDate(input: {
  printedDate: string;
  printedYear: string;
  currency: string;
  uploadedOn: string;
}): AmbiguousDate | null {
  const { currency, uploadedOn } = input;
  const s = toAsciiDigits(input.printedDate).replace(/\s*([/.-])\s*/g, "$1");
  const m = DAY_MONTH_RE.exec(s);
  if (!m) return null;
  const a = Number(m[1]);
  const b = Number(m[2]);
  // 日本固定是年月日或月日(「R8.12.7」「8.12.25」「12/7」),只有年份四碼印在最後的才看不出來
  if (currency === "JPY" && m[3]?.length !== 4) return null;
  // 其他地方把兩碼年份印在最前面的,順序同樣是固定的
  const yearDigits = Number(/\d+/.exec(toAsciiDigits(input.printedYear))?.[0] ?? NaN);
  if (m[3] !== undefined && yearDigits === a && yearDigits !== Number(m[3])) return null;
  if (a < 1 || b < 1 || a > 12 || b > 12 || a === b) return null;

  const year =
    resolvePrintedYear(m[3] ?? "", currency, uploadedOn) ??
    resolvePrintedYear(input.printedYear, currency, uploadedOn);
  const uploadYear = Number(uploadedOn.slice(0, 4));
  // 最後一組當年份差太遠:那一組多半不是年份
  if (m[3]?.length === 2 && year !== null && Math.abs(year - uploadYear) > 1) return null;
  // 沒印年份:今年或去年(一月上傳十二月的)
  const years = year === null ? [uploadYear, uploadYear - 1] : [year];

  const distance = (date: string) => Math.abs(Date.parse(uploadedOn) - Date.parse(date));
  const pad = (n: number) => String(n).padStart(2, "0");
  const candidates = years
    .flatMap((y) => [`${y}-${pad(b)}-${pad(a)}`, `${y}-${pad(a)}-${pad(b)}`])
    .filter(isCalendarDate)
    .sort(
      (x, y) =>
        Number(isRecentMonth(y, uploadedOn)) - Number(isRecentMonth(x, uploadedOn)) ||
        // 這裡不留時差:兩個都說得通時,已經過去的比「明天」可信
        Number(x > uploadedOn) - Number(y > uploadedOn) ||
        distance(x) - distance(y),
    );
  const [date, ...others] = candidates;
  if (date === undefined) return null;

  // 選中的是最近的月份、別的都不是,就不用再問人;提示太多會被忽略
  const isPlausible = isRecentMonth(date, uploadedOn) ? isRecentMonth : notFuture;
  const alternative = others.find((d) => isPlausible(d, uploadedOn));
  return { date, alternative: alternative ?? null };
}
