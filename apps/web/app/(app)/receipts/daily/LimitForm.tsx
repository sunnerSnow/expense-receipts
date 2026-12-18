"use client";

import { useActionState } from "react";
import { setDailyLimits, type LimitActionState } from "./actions";

/**
 * 設定各幣別的當日上限(管理者才看得到)。每個幣別一格,留空 = 那個幣別不設上限。
 *
 * 列出哪些幣別由伺服器決定(台幣、設過的、單據上出現過的,規則在 core 的
 * `limitCurrencies`)—— 去了新的國家,拍過一張收據之後那個幣別就會出現在這裡。
 */
export function LimitForm({ rows }: { rows: { currency: string; value: string }[] }) {
  const [state, action, pending] = useActionState(setDailyLimits, {} as LimitActionState);

  return (
    <form action={action} className="stack stack-inset">
      {rows.map((row) => (
        <div className="field" key={row.currency}>
          <label htmlFor={`daily-limit-${row.currency}`}>
            {row.currency === "TWD" ? "台幣(TWD)" : row.currency} 每天上限
          </label>
          <input
            id={`daily-limit-${row.currency}`}
            className="input"
            name={`limit:${row.currency}`}
            inputMode="decimal"
            placeholder="不設上限"
            defaultValue={row.value}
          />
        </div>
      ))}
      <span className="field-hint">
        上限跟著單據的幣別走,不換算匯率:泰銖的收據只跟泰銖的上限比。同一天列入報帳的合計超過時會提醒你;留空就是那個幣別不設上限。還沒出現過的幣別,先上傳一張那個幣別的單據,這裡就會多一格。
      </span>
      {state.error ? <p className="error-text">{state.error}</p> : null}
      {state.saved ? <p className="ok-text">已儲存。</p> : null}
      <button type="submit" className="btn btn-sm" disabled={pending}>
        {pending ? "儲存中…" : "儲存上限"}
      </button>
    </form>
  );
}
