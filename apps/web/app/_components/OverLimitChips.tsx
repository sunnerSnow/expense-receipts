import Link from "next/link";
import { formatCurrencyCents, type DailySpend } from "@expense-receipts/core";

/**
 * 超過當日上限的日子,一個超過的幣別一顆標籤(「09/06 超出 THB 210」),
 * 點下去到每日明細的那一天。單據列表、每日明細、匯出頁共用。
 */
export function OverLimitChips({
  days,
  hrefFor,
}: {
  days: DailySpend[];
  /** 那一天在每日明細的連結 */
  hrefFor: (date: string) => string;
}) {
  return (
    <span className="row small">
      {days.flatMap((d) =>
        d.currencies
          .filter((c) => c.isOver)
          .map((c) => (
            <Link
              key={`${d.date}-${c.currency}`}
              href={hrefFor(d.date)}
              className="chip chip-danger tnum"
            >
              {d.date.slice(5).replace("-", "/")} 超出 {formatCurrencyCents(c.overCents, c.currency)}
            </Link>
          )),
      )}
    </span>
  );
}
