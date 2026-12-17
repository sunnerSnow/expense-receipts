"use server";

import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth";
import { findOverLimitDays } from "@/lib/daily-limit";
import { getDb } from "@/lib/db";
import { generateExport } from "@/lib/generate-export";
import { getStores } from "@/lib/storage";

export type ExportActionState = { error?: string; done?: { period: string; count: number } };

/**
 * 產生月結匯出:按下去當場做完(ADR-0010)。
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

  const period = String(formData.get("period") ?? "").trim();
  const match = /^(\d{4})-(\d{2})$/.exec(period);
  if (!match) return { error: "請選擇要匯出的月份" };

  const year = Number(match[1]);
  const month = Number(match[2]);
  if (month < 1 || month > 12) return { error: "月份不正確" };

  // 超過當日上限不擋匯出,但匯出是終態 —— 要使用者明講「我知道」才做。
  // 在這裡重算一次,不信任畫面:勾選框可能是在別人加了單據之前載入的
  const overLimit = await findOverLimitDays(period);
  if (overLimit.days.length > 0 && formData.get("ackOverLimit") !== "on") {
    return {
      error: `${period} 有 ${overLimit.days.length} 天超過當日上限。請先到每日明細調整,或勾選「我知道」再匯出。`,
    };
  }

  const stores = getStores();
  let outcome;
  try {
    outcome = await generateExport({
      db: getDb(),
      uploads: stores.uploads,
      exports: stores.exports,
      periodYear: year,
      periodMonth: month,
      createdBy: user.id,
    });
  } catch (err) {
    console.error(`[匯出] ${period} 失敗:${(err as Error)?.message ?? "未知錯誤"}`);
    return { error: (err as Error)?.message ?? "匯出失敗,請再試一次" };
  }

  revalidatePath("/exports");
  switch (outcome.kind) {
    case "done":
      return { done: { period, count: outcome.count } };
    case "empty":
      return { error: `${period} 沒有可匯出的單據(需為已確認、列入報帳且未匯出)` };
    case "conflict":
      return { error: outcome.message };
  }
}
