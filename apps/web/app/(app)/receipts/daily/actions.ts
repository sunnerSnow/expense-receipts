"use server";

import { revalidatePath } from "next/cache";
import { and, inArray, ne } from "drizzle-orm";
import { appSettings, receipts } from "@expense-receipts/db";
import { isUploadId, parseDailyLimit } from "@expense-receipts/core";
import { requireAdmin, requireUser } from "@/lib/auth";
import { getDb } from "@/lib/db";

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
 * 儲存某一天的勾選:表單帶上那天所有可改的單據(`id`),以及其中勾了「不列入」
 * 的(`exclude`)。沒勾的會被改回列入 —— 所以可以來回調整。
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

/** 設定當日上限(留空 = 不設)。這是公司的規定,只有管理者能改 */
export async function setDailyLimit(
  _prev: LimitActionState,
  formData: FormData,
): Promise<LimitActionState> {
  const user = await requireAdmin();

  const parsed = parseDailyLimit(String(formData.get("limit") ?? ""));
  if (!parsed.ok) return { error: parsed.error };
  const dailyLimit = parsed.cents === null ? null : (parsed.cents / 100).toFixed(2);

  const now = new Date();
  await getDb()
    .insert(appSettings)
    .values({ id: 1, dailyLimit, updatedBy: user.id, updatedAt: now })
    .onConflictDoUpdate({
      target: appSettings.id,
      set: { dailyLimit, updatedBy: user.id, updatedAt: now },
    });

  revalidateAll();
  return { saved: true };
}
