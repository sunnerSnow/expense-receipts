"use client";

import { useActionState } from "react";
import { setDailyLimit, type LimitActionState } from "./actions";

/** 設定當日上限(管理者才看得到)。留空 = 不設上限 */
export function LimitForm({ current }: { current: string }) {
  const [state, action, pending] = useActionState(setDailyLimit, {} as LimitActionState);

  return (
    <form action={action} className="stack stack-inset">
      <div className="field">
        <label htmlFor="daily-limit">當日上限(台幣)</label>
        <input
          id="daily-limit"
          className="input"
          name="limit"
          inputMode="decimal"
          placeholder="例如 4000"
          defaultValue={current}
        />
        <span className="field-hint">
          同一天列入報帳的台幣合計超過這個數字時會提醒你。留空就是不設上限。
        </span>
      </div>
      {state.error ? <p className="error-text">{state.error}</p> : null}
      {state.saved ? <p className="ok-text">已儲存。</p> : null}
      <button type="submit" className="btn btn-sm" disabled={pending}>
        {pending ? "儲存中…" : "儲存上限"}
      </button>
    </form>
  );
}
