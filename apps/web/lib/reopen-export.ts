import "server-only";

import { revalidatePath } from "next/cache";
import { eq, inArray } from "drizzle-orm";
import { exportBatches, receipts, type Db } from "@expense-receipts/db";
import { canReopenExported, monthToDateRange, type DateRange } from "@expense-receipts/core";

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
 * 所以交出去過的版本永遠下載得到。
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

    await tx
      .update(receipts)
      .set({ status: "confirmed", exportBatchId: null, updatedAt: new Date() })
      .where(inArray(receipts.id, ids));
    return { ok: true, range };
  });

  revalidatePath("/exports");
  revalidatePath("/receipts");
  revalidatePath("/receipts/daily");
  return result;
}
