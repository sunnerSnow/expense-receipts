import type { DateRange } from "@expense-receipts/core";

/**
 * 選日期區間的表單(GET):每日明細與匯出頁共用,兩頁選區間的方式要一樣。
 *
 * 只填一邊就是只看那一天(規則在 core 的 `parseDateRange`)。
 */
export function RangeForm({
  action,
  range,
  idPrefix,
}: {
  /** 送出的頁面路徑,如 `/exports` */
  action: string;
  range: DateRange;
  /** 欄位 id 的前綴,同一頁不會撞 */
  idPrefix: string;
}) {
  return (
    <form method="get" action={action} className="card-flat range-form">
      <div className="grid-2">
        <div className="field">
          <label htmlFor={`${idPrefix}-from`}>從</label>
          <input
            id={`${idPrefix}-from`}
            className="input"
            type="date"
            name="from"
            defaultValue={range.start}
          />
        </div>
        <div className="field">
          <label htmlFor={`${idPrefix}-to`}>到</label>
          <input
            id={`${idPrefix}-to`}
            className="input"
            type="date"
            name="to"
            defaultValue={range.end}
          />
        </div>
      </div>
      <button type="submit" className="btn btn-block">
        查看這段期間
      </button>
    </form>
  );
}
