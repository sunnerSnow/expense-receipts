"use client";

import { useActionState } from "react";
import { requestExport, type ExportActionState } from "./actions";

/**
 * 匯出按鈕。按下去當場產生(ADR-0010),完成後 server action 會重新整理這一頁,
 * 新的批次直接出現在下方紀錄。
 */
export function ExportForm({ month, count }: { month: string; count: number }) {
  const [state, action, pending] = useActionState(requestExport, {} as ExportActionState);

  // 零筆時不再重複一次空狀態:頁面上方已經說明「要先確認入帳」。
  // 但剛匯出完也是零筆 —— 這時要把結果講出來
  if (count === 0 && !state.done && !state.error) return null;

  return (
    <form action={action} className="card">
      <input type="hidden" name="period" value={month} />
      <h2>產生匯出檔</h2>
      {count > 0 ? (
        <p className="small">
          將匯出 <strong className="tnum">{month}</strong> 的 <strong>{count}</strong> 筆已確認單據,
          並把它們標記為<strong>已匯出(不可再修改或刪除)</strong>。
        </p>
      ) : null}
      {state.error ? <p className="error-text">{state.error}</p> : null}
      {state.done ? (
        <p className="ok-text">
          已匯出 {state.done.period} 的 {state.done.count} 筆單據,檔案在下方的匯出紀錄。
        </p>
      ) : null}
      {count > 0 ? (
        <button type="submit" className="btn btn-primary btn-block" disabled={pending}>
          {pending ? (
            <>
              <span className="spinner" aria-hidden="true" /> 產生中,請不要關閉這一頁…
            </>
          ) : (
            `產生 ${month} 匯出檔`
          )}
        </button>
      ) : null}
    </form>
  );
}
