import Link from "next/link";
import { formatCurrencyCents, type DailySpend } from "@expense-receipts/core";

/**
 * 超過當日上限的日子,一天一顆標籤(「09/06 超出 USD 12.50(約 THB 425.00)」;匯率在每日明細看),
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
      {days.map((d) => (
        <Link key={d.date} href={hrefFor(d.date)} className="chip chip-danger chip-wrap tnum">
          {d.date.slice(5).replace("-", "/")} 超出 {formatCurrencyCents(d.overCents, "USD")}
          {d.overByCurrency.length > 0
            ? `(約 ${d.overByCurrency.map((o) => formatCurrencyCents(o.cents, o.currency)).join(" 或 ")})`
            : ""}
        </Link>
      ))}
    </span>
  );
}
