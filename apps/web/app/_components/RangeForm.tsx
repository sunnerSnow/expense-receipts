"use client";

import Form from "next/form";
import { useState } from "react";
import {
  calendarMonthDays,
  formatDateRange,
  pickRangeDay,
  shiftMonth,
  type DateRange,
  type DateRangeDraft,
} from "@expense-receipts/core";

const WEEKDAYS = ["日", "一", "二", "三", "四", "五", "六"];

/** `2026-12-03` → `12/03` */
function shortDate(date: string): string {
  return date.slice(5).replace("-", "/");
}

/** 這一天在選取裡的位置,決定月曆格子的樣子 */
function dayState(day: string, draft: DateRangeDraft): "single" | "start" | "end" | "in" | undefined {
  const end = draft.end ?? draft.start;
  if (day === draft.start && day === end) return "single";
  if (day === draft.start) return "start";
  if (day === end) return "end";
  return day > draft.start && day < end ? "in" : undefined;
}

/**
 * 選日期區間的月曆(每日明細與匯出頁共用,兩頁選區間的方式要一樣)。
 *
 * 直接在月曆上點:第一下是起點,第二下是終點;只點一下就送出 = 只看那一天。
 * 原生的日期欄位一次只能選一天,選一段期間得開兩次選擇器。
 *
 * 選取是這個元件自己的狀態,按「查看」才送出(網址帶 `from`、`to`;
 * 用 next/form,只換內容、不重新載入整個網站)。
 * 選取規則與月曆格子的算法在 core(`pickRangeDay`、`calendarMonthDays`)。
 * 呼叫端要用區間當 `key`:從別的連結換了區間時,這裡的選取才會跟著重設。
 */
export function RangeForm({
  action,
  range,
  today,
}: {
  /** 送出的頁面路徑,如 `/exports` */
  action: string;
  /** 目前頁面顯示的區間 */
  range: DateRange;
  /** 今天(台北時間)`YYYY-MM-DD`,由伺服器給,月曆上標出來 */
  today: string;
}) {
  const [draft, setDraft] = useState<DateRangeDraft>({ start: range.start, end: range.end });
  const [month, setMonth] = useState(range.start.slice(0, 7));

  const picked: DateRange = { start: draft.start, end: draft.end ?? draft.start };
  const [year, mon] = month.split("-");

  return (
    <details className="card-flat range-form">
      <summary>
        選日期 <span className="range-current tnum">{formatDateRange(range)}</span>
      </summary>
      <Form action={action} className="range-body">
        <input type="hidden" name="from" value={picked.start} />
        <input type="hidden" name="to" value={picked.end} />

        <div className="cal-head">
          <button
            type="button"
            className="cal-nav"
            aria-label="上個月"
            onClick={() => setMonth(shiftMonth(month, -1))}
          >
            ‹
          </button>
          <strong className="tnum" aria-live="polite">
            {year} 年 {Number(mon)} 月
          </strong>
          <button
            type="button"
            className="cal-nav"
            aria-label="下個月"
            onClick={() => setMonth(shiftMonth(month, 1))}
          >
            ›
          </button>
        </div>

        <div className="cal-grid">
          {WEEKDAYS.map((w) => (
            <span key={w} className="cal-weekday" aria-hidden="true">
              {w}
            </span>
          ))}
          {calendarMonthDays(month).map((day, i) =>
            day === null ? (
              <span key={`blank-${i}`} />
            ) : (
              <button
                key={day}
                type="button"
                className="cal-day tnum"
                data-state={dayState(day, draft)}
                data-today={day === today ? "true" : undefined}
                aria-label={day === today ? `${day}(今天)` : day}
                aria-pressed={dayState(day, draft) !== undefined}
                onClick={() => setDraft(pickRangeDay(draft, day))}
              >
                {Number(day.slice(8))}
              </button>
            ),
          )}
        </div>

        <p className="small muted" aria-live="polite">
          {draft.end === null
            ? `已選 ${shortDate(draft.start)}。再點一天就是一段期間,只看這一天就直接按下面的按鈕。`
            : "點一天開始重新選;同一天點兩下是只選那一天。"}
        </p>

        <button type="submit" className="btn btn-block">
          查看 {picked.start === picked.end ? shortDate(picked.start) : `${shortDate(picked.start)} ~ ${shortDate(picked.end)}`}
        </button>
      </Form>
    </details>
  );
}
