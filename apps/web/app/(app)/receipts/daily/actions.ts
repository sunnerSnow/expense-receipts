"use server";

import { revalidatePath } from "next/cache";
import { and, inArray, ne } from "drizzle-orm";
import { dailyLimits, receipts } from "@expense-receipts/db";
import { isCurrencyCode, isUploadId, parseDailyLimit } from "@expense-receipts/core";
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

/** 一次最多送幾個幣別:畫面上只會有個位數,超過就是有人亂送 */
const MAX_LIMIT_CURRENCIES = 40;

/**
 * 設定各幣別的當日上限。表單每個幣別一格(`limit:THB`),留空 = 那個幣別不設上限。
 * 這是公司的規定,只有管理者能改。只動表單裡有送來的幣別,其他幣別的上限不受影響。
 */
export async function setDailyLimits(
  _prev: LimitActionState,
  formData: FormData,
): Promise<LimitActionState> {
  const user = await requireAdmin();

  const toSet: { currency: string; amount: string }[] = [];
  const toClear: string[] = [];
  const seen = new Set<string>();
  for (const [key, value] of formData.entries()) {
    if (!key.startsWith("limit:")) continue;
    const currency = key.slice("limit:".length);
    if (!isCurrencyCode(currency) || seen.has(currency)) {
      return { error: "資料不正確,請重新整理再試" };
    }
    seen.add(currency);
    if (seen.size > MAX_LIMIT_CURRENCIES) return { error: "資料不正確,請重新整理再試" };

    const parsed = parseDailyLimit(typeof value === "string" ? value : "");
    if (!parsed.ok) return { error: `${currency}:${parsed.error}` };
    if (parsed.cents === null) toClear.push(currency);
    else toSet.push({ currency, amount: (parsed.cents / 100).toFixed(2) });
  }

  const now = new Date();
  await getDb().transaction(async (tx) => {
    if (toClear.length > 0) {
      await tx.delete(dailyLimits).where(inArray(dailyLimits.currency, toClear));
    }
    for (const { currency, amount } of toSet) {
      await tx
        .insert(dailyLimits)
        .values({ currency, amount, updatedBy: user.id, updatedAt: now })
        .onConflictDoUpdate({
          target: dailyLimits.currency,
          set: { amount, updatedBy: user.id, updatedAt: now },
        });
    }
  });

  revalidateAll();
  return { saved: true };
}
