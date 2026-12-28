import "server-only";

import { revalidatePath } from "next/cache";
import { eq, inArray } from "drizzle-orm";
import { exportBatches, receipts, type Db } from "@expense-receipts/db";
import {
  canReopenExported,
  canTransitionStatus,
  canUndoReopen,
  isExportable,
  monthToDateRange,
  type DateRange,
} from "@expense-receipts/core";

/** 批次涵蓋的期間;自訂區間之前的舊批次只有年月(ADR-0011) */
function batchRange(b: {
  periodStart: string | null;
  periodEnd: string | null;
  periodYear: number;
  periodMonth: number;
}): DateRange | null {
  if (b.periodStart && b.periodEnd) return { start: b.periodStart, end: b.periodEnd };
  return monthToDateRange(`${b.periodYear}-${String(b.periodMonth).padStart(2, "0")}`);
}

export type ReopenResult = { ok: true; range: DateRange } | { ok: false; error: string };

/**
 * 把一批已匯出的單據整批解開,回到「已確認」(ADR-0014)。
 *
 * 批次紀錄與檔案都不動(鐵律 5:`export_batches` 只允許 INSERT),
 * 所以交出去過的版本永遠下載得到。單據會記下是從哪一批解開的,沒改過就能取消。
 */
export async function reopenExportBatch(db: Db, batchId: string): Promise<ReopenResult> {
  const result = await db.transaction(async (tx): Promise<ReopenResult> => {
    const [batch] = await tx
      .select({
        periodStart: exportBatches.periodStart,
        periodEnd: exportBatches.periodEnd,
        periodYear: exportBatches.periodYear,
        periodMonth: exportBatches.periodMonth,
      })
      .from(exportBatches)
      .where(eq(exportBatches.id, batchId))
      .limit(1);
    const range = batch ? batchRange(batch) : null;
    if (!range) return { ok: false, error: "找不到這筆匯出紀錄" };

    // 鎖住這批單據再判斷:連按兩次時,第二次會看到已經解開了
    const rows = await tx
      .select({ id: receipts.id, status: receipts.status, exportBatchId: receipts.exportBatchId })
      .from(receipts)
      .where(eq(receipts.exportBatchId, batchId))
      .for("update");
    const ids = rows.filter(canReopenExported).map((r) => r.id);
    if (ids.length === 0) return { ok: false, error: "這批已經解開過了" };

    // 兩個時間要一模一樣:之後 updatedAt 變了就是有人改過(ADR-0015)
    const now = new Date();
    await tx
      .update(receipts)
      .set({
        status: "confirmed",
        exportBatchId: null,
        reopenedFromBatchId: batchId,
        reopenedAt: now,
        updatedAt: now,
      })
      .where(inArray(receipts.id, ids));
    return { ok: true, range };
  });

  revalidateReopened();
  return result;
}

function revalidateReopened() {
  revalidatePath("/exports");
  revalidatePath("/receipts");
  revalidatePath("/receipts/daily");
}

/** 解開後還沒重新匯出的一批 */
export interface ReopenedBatch {
  id: string;
  range: DateRange;
  /** 整批都沒改過,可以取消解開 */
  undoable: boolean;
}

const reopenedColumns = {
  id: receipts.id,
  status: receipts.status,
  excludedFromReport: receipts.excludedFromReport,
  exportBatchId: receipts.exportBatchId,
  reopenedFromBatchId: receipts.reopenedFromBatchId,
  reopenedAt: receipts.reopenedAt,
  updatedAt: receipts.updatedAt,
};

/** 目前解開中的每一批;剩下的都不列入報帳、沒有東西要重匯的不算 */
export async function listReopenedBatches(db: Db): Promise<ReopenedBatch[]> {
  const rows = await db
    .select({
      receipt: reopenedColumns,
      batch: {
        id: exportBatches.id,
        periodStart: exportBatches.periodStart,
        periodEnd: exportBatches.periodEnd,
        periodYear: exportBatches.periodYear,
        periodMonth: exportBatches.periodMonth,
        receiptCount: exportBatches.receiptCount,
      },
    })
    .from(receipts)
    .innerJoin(exportBatches, eq(receipts.reopenedFromBatchId, exportBatches.id));

  const groups = new Map<string, typeof rows>();
  for (const row of rows) {
    const group = groups.get(row.batch.id);
    if (group) group.push(row);
    else groups.set(row.batch.id, [row]);
  }
  return [...groups.values()].flatMap((group) => {
    const batch = group[0]?.batch;
    const range = batch ? batchRange(batch) : null;
    if (!batch || !range || !group.some((g) => isExportable(g.receipt))) return [];
    const undoable = canUndoReopen(
      batch.receiptCount,
      group.map((g) => g.receipt),
    );
    return [{ id: batch.id, range, undoable }];
  });
}

export type UndoReopenResult = { ok: true } | { ok: false; error: string };

/** 解開後發現不用改:把這幾批放回已匯出(ADR-0015)。有一批不行就全部不動 */
export async function undoReopen(db: Db, batchIds: readonly string[]): Promise<UndoReopenResult> {
  const result = await db.transaction(async (tx): Promise<UndoReopenResult> => {
    const batches = await tx
      .select({ id: exportBatches.id, receiptCount: exportBatches.receiptCount })
      .from(exportBatches)
      .where(inArray(exportBatches.id, [...batchIds]));
    // 鎖住再判斷:同時有人在改或在匯出時,等對方做完再看一次
    const rows = await tx
      .select(reopenedColumns)
      .from(receipts)
      .where(inArray(receipts.reopenedFromBatchId, [...batchIds]))
      .for("update");

    const ok =
      batches.length > 0 &&
      batches.every((b) =>
        canUndoReopen(
          b.receiptCount,
          rows.filter((r) => r.reopenedFromBatchId === b.id),
        ),
      ) &&
      rows.every((r) => canTransitionStatus(r.status, "exported"));
    if (!ok) return { ok: false, error: "已經有單據改過或匯出了,不能取消,請重新匯出" };

    for (const b of batches) {
      await tx
        .update(receipts)
        .set({
          status: "exported",
          exportBatchId: b.id,
          reopenedFromBatchId: null,
          reopenedAt: null,
          updatedAt: new Date(),
        })
        .where(eq(receipts.reopenedFromBatchId, b.id));
    }
    return { ok: true };
  });

  revalidateReopened();
  return result;
}
