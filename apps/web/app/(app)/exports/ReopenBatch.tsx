"use client";

import { useActionState } from "react";
import { reopenBatch, undoReopenBatch, type ExportActionState } from "./actions";

/** 解開這批單據,改完再重匯;`undo` 是解開後發現不用改,放回去 */
export function ReopenBatch({ batchId, undo = false }: { batchId: string; undo?: boolean }) {
  const [state, action, pending] = useActionState(undo ? undoReopenBatch : reopenBatch, {} as ExportActionState);
  return (
    <form action={action}>
      <input type="hidden" name="batchId" value={batchId} />
      <button type="submit" className="btn btn-sm" disabled={pending}>
        {pending ? "處理中…" : undo ? "不用改,取消解開" : "修改再重匯"}
      </button>
      {state.error ? <p className="error-text">{state.error}</p> : null}
    </form>
  );
}
