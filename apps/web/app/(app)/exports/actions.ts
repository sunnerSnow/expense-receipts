"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { formatDateRange, isUploadId, parseDateRange } from "@expense-receipts/core";
import { requireUser } from "@/lib/auth";
import { checkDailyLimit } from "@/lib/daily-limit";
import { getDb } from "@/lib/db";
import { generateExport } from "@/lib/generate-export";
import { rangeQuery } from "@/lib/date-range";
import { reopenExportBatch, undoReopen } from "@/lib/reopen-export";
import { getStores } from "@/lib/storage";

export type ExportActionState = { error?: string; done?: { label: string; count: number } };

/**
 * 產生匯出:按下去當場做完(ADR-0010)。期間是使用者自己指定的起訖日(ADR-0011)。
 *
 * 撈單據、產檔、轉狀態都在 `lib/generate-export.ts` —— 那裡用交易保護終態的寫入。
 * 這裡只做檢查輸入與把結果翻成畫面上的話。
 * 執行時間上限設在匯出頁(`maxDuration`):要讀每一張影像來打包 zip。
 */
export async function requestExport(
  _prev: ExportActionState,
  formData: FormData,
): Promise<ExportActionState> {
  const user = await requireUser();

  const parsed = parseDateRange(
    String(formData.get("from") ?? ""),
    String(formData.get("to") ?? ""),
  );
  if (!parsed.ok) return { error: parsed.error };
  const range = parsed.range;
  const label = formatDateRange(range);

  // 超過當日上限不擋匯出,但要使用者明講「我知道」才做。
  // 在這裡重算一次,不信任畫面:勾選框可能是在別人加了單據之前載入的
  const { over, uncertain } = await checkDailyLimit(range);
  if (over.length + uncertain.length > 0 && formData.get("ackOverLimit") !== "on") {
    // 重新整理這一頁:畫面是在超過之前載入的話,上面根本沒有「我知道」可以勾
    revalidatePath("/exports");
    return {
      error: over.length > 0
          ? `${label} 有 ${over.length} 天超過當日上限。請先到當日報帳調整,或勾選「我知道」再匯出。`
          : `${label} 有 ${uncertain.length} 天查不到匯率,無法判斷有沒有超過上限。請稍後再試,或勾選「我知道」再匯出。`,
    };
  }

  const stores = getStores();
  let outcome;
  try {
    outcome = await generateExport({
      db: getDb(),
      uploads: stores.uploads,
      exports: stores.exports,
      range,
      createdBy: user.id,
    });
  } catch (err) {
    console.error(`[匯出] ${label} 失敗:${(err as Error)?.message ?? "未知錯誤"}`);
    return { error: (err as Error)?.message ?? "匯出失敗,請再試一次" };
  }

  revalidatePath("/exports");
  revalidatePath("/receipts");
  revalidatePath("/receipts/daily");
  switch (outcome.kind) {
    case "done":
      return { done: { label, count: outcome.count } };
    case "empty":
      return { error: `${label} 沒有可匯出的單據(需為已確認、列入報帳且未匯出)` };
    case "conflict":
      return { error: outcome.message };
  }
}

/** 解開一批已匯出的單據,回到同一段期間,改完可以直接重匯(ADR-0014) */
export async function reopenBatch(
  _prev: ExportActionState,
  formData: FormData,
): Promise<ExportActionState> {
  await requireUser();
  const id = String(formData.get("batchId") ?? "");
  if (!isUploadId(id)) return { error: "找不到這筆匯出紀錄" };

  const result = await reopenExportBatch(getDb(), id);
  if (!result.ok) return { error: result.error };
  redirect(`/exports?${rangeQuery(result.range)}`);
}

/** 解開後發現不用改:放回已匯出(ADR-0015) */
export async function undoReopenBatch(
  _prev: ExportActionState,
  formData: FormData,
): Promise<ExportActionState> {
  await requireUser();
  const id = String(formData.get("batchId") ?? "");
  if (!isUploadId(id)) return { error: "找不到這筆匯出紀錄" };
  const result = await undoReopen(getDb(), [id]);
  return result.ok ? {} : { error: result.error };
}
