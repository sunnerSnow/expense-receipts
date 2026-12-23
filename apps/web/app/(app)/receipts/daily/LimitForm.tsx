"use client";

import { useActionState } from "react";
import { setDailyLimit, type LimitActionState } from "./actions";

/** 設定當日上限(管理者才看得到)。只有一個數字,以美金計;留空 = 不設上限 */
export function LimitForm({ value }: { value: string }) {
  const [state, action, pending] = useActionState(setDailyLimit, {} as LimitActionState);

  return (
    <form action={action} className="stack stack-inset">
      <div className="field">
        <label htmlFor="daily-limit">每天上限(美金)</label>
        <input
          id="daily-limit"
          className="input"
          name="limit"
          inputMode="decimal"
          placeholder="不設上限"
          defaultValue={value}
        />
      </div>
      {state.error ? <p className="error-text">{state.error}</p> : null}
      {state.saved ? <p className="ok-text">已儲存。</p> : null}
      <button type="submit" className="btn btn-sm" disabled={pending}>
        {pending ? "儲存中…" : "儲存上限"}
      </button>
    </form>
  );
}
