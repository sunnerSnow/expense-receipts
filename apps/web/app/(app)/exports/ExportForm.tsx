"use client";

import { useActionState } from "react";
import { requestExport, type ExportActionState } from "./actions";

/**
 * 匯出按鈕。按下去當場產生(ADR-0010),完成後 server action 會重新整理這一頁,
 * 新的批次直接出現在下方紀錄。
 */
export function ExportForm({
  from,
  to,
  label,
  count,
  overLimitDays,
  uncertainDays,
}: {
  /** 要匯出的區間(兩端都包含) */
  from: string;
  to: string;
  /** 給人看的區間,如 `2026-11-20 ~ 2026-12-03` */
  label: string;
  count: number;
  /** 這個區間超過當日上限的天數;大於 0 時要先勾「我知道」才能匯出 */
  overLimitDays: number;
  /** 查不到匯率、無法判斷有沒有超過的天數;同樣要先勾 */
  uncertainDays: number;
}) {
  const [state, action, pending] = useActionState(requestExport, {} as ExportActionState);

  // 零筆時不再重複一次空狀態:頁面上方已經說明「要先確認入帳」。
  // 但剛匯出完也是零筆 —— 這時要把結果講出來
  if (count === 0 && !state.done && !state.error) return null;

  return (
    <form action={action} className="card">
      <input type="hidden" name="from" value={from} />
      <input type="hidden" name="to" value={to} />
      <h2>產生匯出檔</h2>
      {count > 0 ? (
        <p className="small">
          將匯出 <strong className="tnum">{label}</strong> 的 <strong>{count}</strong> 筆已確認單據,
          並把它們標記為<strong>已匯出(不可再修改或刪除)</strong>。
        </p>
      ) : null}
      {/*
        上限只是提醒:超過也可以匯出,但匯出是終態,所以要使用者明講「我知道」。
        伺服器端會再檢查一次這個勾選(見 actions.ts)。
      */}
      {count > 0 && overLimitDays + uncertainDays > 0 ? (
        <label className="ack">
          <input type="checkbox" name="ackOverLimit" required />
          <span>
            我知道
            {[
              overLimitDays > 0 ? `有 ${overLimitDays} 天超過當日上限` : null,
              uncertainDays > 0 ? `有 ${uncertainDays} 天查不到匯率、無法判斷` : null,
            ]
              .filter(Boolean)
              .join(",")}
            ,仍要照這樣匯出。
          </span>
        </label>
      ) : null}
      {state.error ? <p className="error-text">{state.error}</p> : null}
      {state.done ? (
        <p className="ok-text">
          已匯出 {state.done.label} 的 {state.done.count} 筆單據,檔案在下方的匯出紀錄。
        </p>
      ) : null}
      {count > 0 ? (
        <button type="submit" className="btn btn-primary btn-block" disabled={pending}>
          {pending ? (
            <>
              <span className="spinner" aria-hidden="true" /> 產生中,請不要關閉這一頁…
            </>
          ) : (
            "產生匯出檔"
          )}
        </button>
      ) : null}
    </form>
  );
}
