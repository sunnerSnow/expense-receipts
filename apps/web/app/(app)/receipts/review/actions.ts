"use server";

import { revalidatePath } from "next/cache";
import { and, asc, eq, gt, inArray, isNotNull, isNull, lt, ne, or } from "drizzle-orm";
import { receipts } from "@expense-receipts/db";
import {
  BATCH_ACTION_MAX,
  RECOGNITION_STALE_AFTER_MS,
  confirmBlocker,
  dayConfirmBlocker,
  isRecognitionStale,
  isUploadId,
} from "@expense-receipts/core";
import { requireUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { startRecognition } from "@/lib/receipt-intake";

/** `done` 給人看的結果;`error` 是有沒處理到的 */
export type BatchState = { done?: string; error?: string };

/** 一次最多重新辨識幾張:都在同一次執行裡跑,太多會撞到 AI 的每分鐘限流 */
const RETRY_MAX = 10;

const BAD_INPUT = "資料不正確,請重新整理再試";

/** 勾選的單據 id;不合法就回 null。server action 是公開端點,不能相信畫面送來的東西 */
function readIds(formData: FormData): string[] | null {
  const ids = [...new Set(formData.getAll("id").map(String))];
  return ids.length > 0 && ids.length <= BATCH_ACTION_MAX && ids.every(isUploadId) ? ids : null;
}

function revalidateAll() {
  revalidatePath("/receipts", "layout");
  revalidatePath("/exports");
}

/** 批次動作:按哪一顆由 `intent` 決定。每一種都只碰條件符合的列,其餘原樣留著 */
export async function runBatch(_prev: BatchState, formData: FormData): Promise<BatchState> {
  await requireUser();
  if (new Set(formData.getAll("id")).size > BATCH_ACTION_MAX) {
    return { error: `一次最多處理 ${BATCH_ACTION_MAX} 張,請分批` };
  }
  const ids = readIds(formData);
  if (ids === null) return { error: BAD_INPUT };

  switch (formData.get("intent")) {
    case "confirm":
      return confirmMany(ids);
    case "confirm-day":
      return confirmMany(ids, true);
    case "delete":
      return deleteMany(ids);
    case "exclude":
      return excludeMany(ids);
    case "retry":
      return retryMany(ids);
    case "rename":
      return renameMany(ids, formData);
    default:
      return { error: BAD_INPUT };
  }
}

/** @param wholeDay 從當日報帳整天一起確認:還沒有人看過的辨識失敗、標成不列入的都不收 */
async function confirmMany(ids: string[], wholeDay = false): Promise<BatchState> {
  const db = getDb();
  const rows = await db
    .select({
      id: receipts.id,
      status: receipts.status,
      recognitionStatus: receipts.recognitionStatus,
      recognitionError: receipts.recognitionError,
      invoiceDate: receipts.invoiceDate,
      amount: receipts.amount,
    })
    .from(receipts)
    .where(inArray(receipts.id, ids));

  const ready = rows
    .filter((r) => (wholeDay ? dayConfirmBlocker(r) : confirmBlocker(r)) === null)
    .map((r) => r.id);
  // 條件在 UPDATE 再帶一次:檢查完到這裡之間,別人可能按了重新辨識或已經確認
  const updated =
    ready.length === 0
      ? []
      : await db
          .update(receipts)
          .set({ status: "confirmed", updatedAt: new Date() })
          .where(
            and(
              inArray(receipts.id, ready),
              eq(receipts.status, "pending_review"),
              ne(receipts.recognitionStatus, "queued"),
              isNotNull(receipts.invoiceDate),
              gt(receipts.amount, "0"),
              ...(wholeDay
                ? [
                    eq(receipts.excludedFromReport, false),
                    or(ne(receipts.recognitionStatus, "failed"), isNull(receipts.recognitionError)),
                  ]
                : []),
            ),
          )
          .returning({ id: receipts.id });

  revalidateAll();
  const skipped = ids.length - updated.length;
  return {
    done: updated.length > 0 ? `已確認入帳 ${updated.length} 張` : undefined,
    error: skipped > 0 ? `${skipped} 張沒有確認:缺日期或金額、還在辨識或辨識失敗,或已經處理過` : undefined,
  };
}

/** 只刪待審核的;影像檔保留(鐵律 6) */
async function deleteMany(ids: string[]): Promise<BatchState> {
  const deleted = await getDb()
    .delete(receipts)
    .where(and(inArray(receipts.id, ids), eq(receipts.status, "pending_review")))
    .returning({ id: receipts.id });
  revalidateAll();
  const skipped = ids.length - deleted.length;
  return {
    done: deleted.length > 0 ? `已刪除 ${deleted.length} 張` : undefined,
    error: skipped > 0 ? `${skipped} 張沒有刪除:已經確認或已經刪掉了` : undefined,
  };
}

async function excludeMany(ids: string[]): Promise<BatchState> {
  const updated = await getDb()
    .update(receipts)
    .set({ excludedFromReport: true, updatedAt: new Date() })
    .where(
      and(
        inArray(receipts.id, ids),
        eq(receipts.status, "pending_review"),
        // 辨識中的 updated_at 是「什麼時候開始辨識」的依據,不能動
        ne(receipts.recognitionStatus, "queued"),
      ),
    )
    .returning({ id: receipts.id });
  revalidateAll();
  const skipped = ids.length - updated.length;
  return {
    done: updated.length > 0 ? `已把 ${updated.length} 張標成不列入報帳;要改回來請到那張單據的明細頁` : undefined,
    error: skipped > 0 ? `${skipped} 張沒有更改:還在辨識,或已經處理過` : undefined,
  };
}

async function retryMany(ids: string[]): Promise<BatchState> {
  const db = getDb();
  const now = new Date();
  const rows = await db
    .select({
      id: receipts.id,
      recognitionStatus: receipts.recognitionStatus,
      updatedAt: receipts.updatedAt,
    })
    .from(receipts)
    .where(
      and(
        inArray(receipts.id, ids),
        eq(receipts.source, "ai"),
        eq(receipts.status, "pending_review"),
      ),
    )
    // 最久沒動的先做:再按一次時輪到還沒做的,不會重跑同一批
    .orderBy(asc(receipts.updatedAt), asc(receipts.id));
  const eligible = rows.filter(
    (r) => r.recognitionStatus !== "queued" || isRecognitionStale(r.updatedAt, now),
  );
  const batch = eligible.slice(0, RETRY_MAX).map((r) => r.id);
  if (batch.length === 0) return { error: "勾選的單據都不能重新辨識(辨識中,或不是 AI 辨識的)" };

  const queued = await db
    .update(receipts)
    .set({ recognitionStatus: "queued", recognitionError: null, updatedAt: now })
    // 兩個分頁同時按:只有一邊更新得到,同一張不會辨識兩次
    .where(
      and(
        inArray(receipts.id, batch),
        eq(receipts.status, "pending_review"),
        or(
          ne(receipts.recognitionStatus, "queued"),
          lt(receipts.updatedAt, new Date(now.getTime() - RECOGNITION_STALE_AFTER_MS)),
        ),
      ),
    )
    .returning({ id: receipts.id });
  for (const { id } of queued) startRecognition(id);

  revalidateAll();
  const rest = eligible.length - batch.length;
  const skipped = ids.length - eligible.length + (batch.length - queued.length);
  const problems = [
    rest > 0 ? `一次最多 ${RETRY_MAX} 張,還有 ${rest} 張請等這批好了再按` : "",
    skipped > 0 ? `${skipped} 張沒有重新辨識:辨識中、已經處理過,或不是 AI 辨識的` : "",
  ].filter((m) => m !== "");
  return {
    done: `開始重新辨識 ${queued.length} 張`,
    error: problems.length > 0 ? problems.join("。") : undefined,
  };
}

/** 把同一間店的不同寫法改成同一個店名;已確認的也可以改,已匯出的不行(鐵律 5) */
async function renameMany(ids: string[], formData: FormData): Promise<BatchState> {
  const sellerName = String(formData.get("sellerName") ?? "").trim();
  const sellerNameZh = String(formData.get("sellerNameZh") ?? "").trim();
  if (sellerName === "" || sellerName.length > 200 || sellerNameZh.length > 200) {
    return { error: BAD_INPUT };
  }
  const updated = await getDb()
    .update(receipts)
    .set({
      sellerName,
      // 代表名沒有中文名時,各自原有的留著
      ...(sellerNameZh === "" ? {} : { sellerNameZh }),
      updatedAt: new Date(),
    })
    .where(
      and(
        inArray(receipts.id, ids),
        ne(receipts.status, "exported"),
        ne(receipts.recognitionStatus, "queued"),
      ),
    )
    .returning({ id: receipts.id });
  revalidateAll();
  const skipped = ids.length - updated.length;
  return {
    done: updated.length > 0 ? `已把 ${updated.length} 張的店名統一成「${sellerName}」` : undefined,
    error: skipped > 0 ? `${skipped} 張沒有改:還在辨識、已匯出,或已經刪掉了` : undefined,
  };
}
