"use client";

import { useActionState } from "react";
import { reopenBatch, type ExportActionState } from "./actions";

/** 解開這批單據,改完再重匯 */
export function ReopenBatch({ batchId }: { batchId: string }) {
  const [state, action, pending] = useActionState(reopenBatch, {} as ExportActionState);
  return (
    <form action={action}>
      <input type="hidden" name="batchId" value={batchId} />
      <button type="submit" className="btn btn-sm" disabled={pending}>
        {pending ? "處理中…" : "修改再重匯"}
      </button>
      {state.error ? <p className="error-text">{state.error}</p> : null}
    </form>
  );
}
