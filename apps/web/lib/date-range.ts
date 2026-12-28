import { monthToDateRange, parseDateRange, type DateRange } from "@expense-receipts/core";

/**
 * 某個時間點在台北是哪一天;不給就是今天。
 *
 * 伺服器跑在 UTC:直接用 `new Date()` 取年月日,台灣早上八點前會拿到昨天。
 */
export function dateInTaipei(at: Date = new Date()): string {
  // en-CA 的日期格式就是 YYYY-MM-DD
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Taipei" }).format(at);
}

/** 今天的日期(台北時間) */
export function todayInTaipei(): string {
  return dateInTaipei();
}

/** 這個月(台北時間)的第一天到最後一天 */
export function currentMonthRange(): DateRange {
  const today = todayInTaipei();
  return monthToDateRange(today.slice(0, 7)) ?? { start: today, end: today };
}

export type RequestedRange =
  /** 網址沒有指定區間 */
  | { kind: "none" }
  | { kind: "ok"; range: DateRange }
  /** 有指定但不合法(起訖顛倒、日期不存在…) */
  | { kind: "invalid"; error: string };

/**
 * 從網址參數讀出使用者要看的日期區間。
 *
 * 認兩種寫法:`?from=2026-11-20&to=2026-12-03`(區間;只給一邊就是那一天),
 * 以及 `?month=2026-12`(整個月)。檢查規則在 core 的 `parseDateRange`。
 */
export function readRequestedRange(sp: {
  from?: string;
  to?: string;
  month?: string;
}): RequestedRange {
  const from = (sp.from ?? "").trim();
  const to = (sp.to ?? "").trim();
  if (from !== "" || to !== "") {
    const parsed = parseDateRange(from, to);
    return parsed.ok ? { kind: "ok", range: parsed.range } : { kind: "invalid", error: parsed.error };
  }
  if (sp.month) {
    const range = monthToDateRange(sp.month);
    if (range) return { kind: "ok", range };
  }
  return { kind: "none" };
}

/** 涵蓋所有區間的那一段;沒有區間時是 null */
export function coverRanges(ranges: readonly DateRange[]): DateRange | null {
  return ranges.reduce<DateRange | null>(
    (all, r) =>
      all === null
        ? r
        : {
            start: r.start < all.start ? r.start : all.start,
            end: r.end > all.end ? r.end : all.end,
          },
    null,
  );
}

/** 區間的網址參數,如 `from=2026-11-20&to=2026-12-03` */
export function rangeQuery(range: DateRange): string {
  return `from=${range.start}&to=${range.end}`;
}
