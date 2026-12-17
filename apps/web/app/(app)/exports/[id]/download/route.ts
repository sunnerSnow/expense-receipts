import { eq } from "drizzle-orm";
import { exportBatches } from "@expense-receipts/db";
import { dateRangeSlug, exportFileName, exportRangeFileName } from "@expense-receipts/core";
import { attachmentDisposition } from "@expense-receipts/storage";
import { getDb } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { getStores } from "@/lib/storage";

/** 轉址用的限時網址效期 */
const DOWNLOAD_URL_TTL_SEC = 60;

/**
 * 下載匯出檔(CSV 或影像 zip)。
 *
 * 位置取自 DB 而非 query,而且儲存層只認得匯出檔那一區的鍵值 ——
 * 任何情況下都不會把其他檔案讀出來。
 *
 * - R2:轉址到限時的 presigned 網址(zip 可能比 function 的回應上限大)
 * - 本機磁碟:直接回傳位元組
 */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const user = await getCurrentUser();
  if (!user) return new Response("unauthorized", { status: 401 });

  const { id } = await params;
  const which = new URL(req.url).searchParams.get("file") === "zip" ? "zip" : "csv";

  const rows = await getDb()
    .select({
      filePath: exportBatches.filePath,
      imageZipPath: exportBatches.imageZipPath,
      periodYear: exportBatches.periodYear,
      periodMonth: exportBatches.periodMonth,
      periodStart: exportBatches.periodStart,
      periodEnd: exportBatches.periodEnd,
    })
    .from(exportBatches)
    .where(eq(exportBatches.id, id))
    .limit(1);

  const batch = rows[0];
  if (!batch) return new Response("not found", { status: 404 });

  const filePath = which === "zip" ? batch.imageZipPath : batch.filePath;
  if (!filePath) return new Response("not found", { status: 404 });

  // DB 裡可能是相對鍵值(新)或某台機器上的絕對路徑(舊),儲存層會正規化(ADR-0007)
  const store = getStores().exports;

  const signed = await store.presignGet(filePath, DOWNLOAD_URL_TTL_SEC);
  if (signed !== null) {
    return new Response(null, {
      status: 302,
      headers: { location: signed, "cache-control": "private, no-store" },
    });
  }

  const bytes = await store.get(filePath);
  if (bytes === null) return new Response("匯出檔已不存在", { status: 404 });

  // 自訂區間的批次用起訖日命名;改成自訂區間之前的舊批次只有年月(ADR-0011)
  const range =
    batch.periodStart && batch.periodEnd
      ? { start: batch.periodStart, end: batch.periodEnd }
      : null;
  const period = range
    ? dateRangeSlug(range)
    : `${batch.periodYear}-${String(batch.periodMonth).padStart(2, "0")}`;
  return new Response(bytes as Uint8Array<ArrayBuffer>, {
    headers: {
      "content-type": which === "zip" ? "application/zip" : "text/csv; charset=utf-8",
      "content-disposition": attachmentDisposition(
        range
          ? exportRangeFileName(range, which)
          : exportFileName(batch.periodYear, batch.periodMonth, which),
        `export-${period}.${which}`,
      ),
      "cache-control": "private, no-store",
    },
  });
}
