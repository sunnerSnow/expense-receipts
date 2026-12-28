"use server";

import { revalidatePath } from "next/cache";
import { and, eq, inArray, isNotNull, ne } from "drizzle-orm";
import { dailyLimits, receipts } from "@expense-receipts/db";
import { LIMIT_CURRENCY, isUploadId, parseDailyLimit } from "@expense-receipts/core";
import { requireAdmin, requireUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { reopenExportBatch, undoReopen } from "@/lib/reopen-export";

export type DayActionState = { error?: string; saved?: boolean };
export type LimitActionState = { error?: string; saved?: boolean };

/** 一次最多處理幾張:一天不會有這麼多單據,超過就是有人亂送 */
const MAX_IDS = 200;

function revalidateAll() {
  revalidatePath("/receipts");
  revalidatePath("/receipts/daily");
  revalidatePath("/exports");
}

/**
 * 儲存某一天的勾選:表單帶上那天所有可改的單據(`id`),以及其中不列入
 * 的(`exclude`)。其餘的會被改回列入 —— 所以可以來回調整。
 *
 * 「不列入報帳」是獨立旗標,不碰 `status`(鐵律 3);已匯出的不可改(鐵律 5),
 * 兩個 UPDATE 都帶著「還沒匯出」的條件,不靠畫面上有沒有把勾選框鎖住。
 */
export async function saveDayExclusions(
  _prev: DayActionState,
  formData: FormData,
): Promise<DayActionState> {
  await requireUser();

  const ids = [...new Set(formData.getAll("id").map(String))];
  if (ids.length === 0) return { saved: true };
  if (ids.length > MAX_IDS || !ids.every(isUploadId)) return { error: "資料不正確,請重新整理再試" };

  const checked = new Set(formData.getAll("exclude").map(String));
  const toExclude = ids.filter((id) => checked.has(id));
  const toInclude = ids.filter((id) => !checked.has(id));
  const now = new Date();

  await getDb().transaction(async (tx) => {
    if (toExclude.length > 0) {
      await tx
        .update(receipts)
        .set({ excludedFromReport: true, updatedAt: now })
        .where(
          and(
            inArray(receipts.id, toExclude),
            ne(receipts.status, "exported"),
            ne(receipts.excludedFromReport, true),
          ),
        );
    }
    if (toInclude.length > 0) {
      await tx
        .update(receipts)
        .set({ excludedFromReport: false, updatedAt: now })
        .where(
          and(
            inArray(receipts.id, toInclude),
            ne(receipts.status, "exported"),
            ne(receipts.excludedFromReport, false),
          ),
        );
    }
  });

  revalidateAll();
  return { saved: true };
}

/** 這一天已匯出的要改:把它們所屬的每一批整批解開(ADR-0014),留在當日頁 */
export async function reopenDay(
  _prev: DayActionState,
  formData: FormData,
): Promise<DayActionState> {
  await requireUser();
  const ids = [...new Set(formData.getAll("id").map(String))];
  if (ids.length === 0 || ids.length > MAX_IDS || !ids.every(isUploadId)) {
    return { error: "資料不正確,請重新整理再試" };
  }

  const db = getDb();
  const batches = await db
    .selectDistinct({ id: receipts.exportBatchId })
    .from(receipts)
    .where(and(inArray(receipts.id, ids), isNotNull(receipts.exportBatchId)));
  // 查不到批次、或某一批已經在別的分頁解開了:不算錯,重新整理畫面就好
  if (batches.length === 0) revalidateAll();
  for (const { id } of batches) {
    if (id !== null) await reopenExportBatch(db, id);
  }
  return {};
}

/** 解開後發現不用改:這一天解開的那幾批放回已匯出(ADR-0015) */
export async function undoReopenDay(
  _prev: DayActionState,
  formData: FormData,
): Promise<DayActionState> {
  await requireUser();
  const ids = [...new Set(formData.getAll("batchId").map(String))];
  if (ids.length === 0 || ids.length > MAX_IDS || !ids.every(isUploadId)) {
    return { error: "資料不正確,請重新整理再試" };
  }
  const result = await undoReopen(getDb(), ids);
  return result.ok ? {} : { error: result.error };
}

/**
 * 設定當日上限(美金)。留空 = 不設上限。這是公司的規定,只有管理者能改。
 */
export async function setDailyLimit(
  _prev: LimitActionState,
  formData: FormData,
): Promise<LimitActionState> {
  const user = await requireAdmin();

  const value = formData.get("limit");
  const parsed = parseDailyLimit(typeof value === "string" ? value : "");
  if (!parsed.ok) return { error: parsed.error };

  if (parsed.cents === null) {
    await getDb().delete(dailyLimits).where(eq(dailyLimits.currency, LIMIT_CURRENCY));
  } else {
    const row = {
      amount: (parsed.cents / 100).toFixed(2),
      updatedBy: user.id,
      updatedAt: new Date(),
    };
    await getDb()
      .insert(dailyLimits)
      .values({ currency: LIMIT_CURRENCY, ...row })
      .onConflictDoUpdate({ target: dailyLimits.currency, set: row });
  }

  revalidateAll();
  return { saved: true };
}
