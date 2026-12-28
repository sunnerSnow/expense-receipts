import "server-only";

import { randomUUID } from "node:crypto";
import { Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
// archiver 8 是純 ESM 並改用具名 class,沒有舊版的 archiver('zip') 工廠函式
import { ZipArchive } from "archiver";
import { and, asc, eq, gte, isNull, lte, inArray } from "drizzle-orm";
import { categories, exportBatches, receipts, users, type Db } from "@expense-receipts/db";
import {
  EXPORT_IMAGE_FOLDER,
  buildExportRows,
  canTransitionStatus,
  dateRangeSlug,
  exportRangeFileName,
  isExportable,
  toCsv,
  type DateRange,
  type ExportBundle,
  type ReceiptForExport,
} from "@expense-receipts/core";
import { attachmentDisposition, type FileStore } from "@expense-receipts/storage";

export type ExportOutcome =
  | { kind: "done"; batchId: string; count: number; hasZip: boolean }
  | { kind: "empty" }
  | { kind: "conflict"; message: string };

/**
 * 把清單與影像打包成 zip(在記憶體裡組);沒有任何影像時回 null,那時 CSV 就是全部。
 *
 * 解開後最上層是 CSV 清單,照片都在「收據照片」資料夾裡,檔名以清單的編號開頭 ——
 * 資料夾依檔名排序就跟清單的順序一模一樣。
 *
 * 在記憶體裡組的前提是量不大:個人用一次幾十張、每張幾 MB。一次上百張大圖
 * 時要改成串流上傳(見 ADR-0010 的代價)。
 *
 * 讀不到影像就**整批失敗**而不是跳過:匯出之後單據會鎖成 exported,
 * 少一張憑證的 zip 交給會計,事後補不回來。
 */
async function buildExportZip(
  bundle: ExportBundle,
  csv: { name: string; bytes: Uint8Array },
  uploads: FileStore,
): Promise<Uint8Array | null> {
  const withImage = bundle.rows.filter((r) => r.imagePath !== null && r.imageFileName !== "");
  if (withImage.length === 0) return null;

  // 影像(JPEG/HEIC/PNG)本身已經壓縮過,再用高壓縮等級只是白花 CPU
  const archive = new ZipArchive({ zlib: { level: 1 } });
  const chunks: Buffer[] = [];
  const sink = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      chunks.push(chunk);
      callback();
    },
  });
  const done = pipeline(archive, sink);

  archive.append(Buffer.from(csv.bytes), { name: csv.name });

  // 一張一張讀:並行會讓記憶體高峰變成所有影像的總和再加一倍
  for (const row of withImage) {
    const bytes = await uploads.get(row.imagePath as string);
    if (bytes === null) {
      archive.abort();
      await done.catch(() => undefined);
      throw new Error(`第 ${row.seq} 列的影像讀不到(${row.imageFileName}),已取消這次匯出`);
    }
    // 檔名用清單的流水號前綴,會計看第 007 列就找 007 開頭那張
    archive.append(Buffer.from(bytes), {
      name: `${EXPORT_IMAGE_FOLDER}/${row.imageFileName}`,
    });
  }

  // finalize 不要 await 在 pipeline 之前,否則資料寫不進串流
  await archive.finalize();
  await done;
  return new Uint8Array(Buffer.concat(chunks));
}

/**
 * 產生某個日期區間的匯出(區間由使用者指定,兩端都包含,見 ADR-0011)。
 *
 * 鐵律 5 的落實方式:
 * - `export_batches` 只 INSERT —— 先把檔案產出來,再插入帶路徑的批次紀錄
 * - 批次紀錄與「單據轉 exported」在**同一個交易**內,不會出現
 *   「單據標記已匯出但查不到批次」或反之
 * - 可否匯出與狀態轉換一律問過 core 的 `isExportable()` / `canTransitionStatus()`
 */
export async function generateExport(deps: {
  db: Db;
  /** 憑證影像(讀) */
  uploads: FileStore;
  /** 匯出檔(寫) */
  exports: FileStore;
  /** 要匯出的日期區間(呼叫端已用 core 的 `parseDateRange` 檢查過) */
  range: DateRange;
  /** 發起匯出的使用者(寫進 export_batches.created_by) */
  createdBy: string;
}): Promise<ExportOutcome> {
  const { db, range } = deps;

  // 只撈已確認、列入報帳、且還沒被任何批次帶走的單據(與 core 的 isExportable 同一組條件)
  const rows = await db
    .select({
      id: receipts.id,
      invoiceDate: receipts.invoiceDate,
      docType: receipts.docType,
      invoiceNumber: receipts.invoiceNumber,
      sellerName: receipts.sellerName,
      sellerNameZh: receipts.sellerNameZh,
      sellerTaxId: receipts.sellerTaxId,
      buyerTaxId: receipts.buyerTaxId,
      currency: receipts.currency,
      amount: receipts.amount,
      taxAmount: receipts.taxAmount,
      deductibility: receipts.deductibility,
      categoryName: categories.name,
      uploaderName: users.name,
      note: receipts.note,
      imagePath: receipts.imagePath,
      status: receipts.status,
      excludedFromReport: receipts.excludedFromReport,
      exportBatchId: receipts.exportBatchId,
    })
    .from(receipts)
    .leftJoin(categories, eq(receipts.categoryId, categories.id))
    .leftJoin(users, eq(receipts.uploaderId, users.id))
    .where(
      and(
        eq(receipts.status, "confirmed"),
        eq(receipts.excludedFromReport, false),
        isNull(receipts.exportBatchId),
        gte(receipts.invoiceDate, range.start),
        lte(receipts.invoiceDate, range.end),
      ),
    )
    // 跟當日頁同一個順序(上傳先後),清單的編號才對得上畫面
    .orderBy(asc(receipts.createdAt), asc(receipts.id));

  if (rows.length === 0) return { kind: "empty" };

  // 可否匯出由 core 判斷(SQL 條件已經篩過,但不繞過唯一出口)
  const illegal = rows.find(
    (r) => !isExportable(r) || !canTransitionStatus(r.status, "exported"),
  );
  if (illegal) {
    return { kind: "conflict", message: `單據 ${illegal.id} 狀態為 ${illegal.status},無法匯出` };
  }

  const bundle = buildExportRows(rows as ReceiptForExport[]);

  /*
    存進 DB 的是相對鍵值(如 `2026-11-20_2026-12-03/<批次資料夾>/報帳清單_….csv`),不是絕對路徑或網址:
    儲存空間換地方之後舊的位置會全部失效,而 export_batches 受鐵律 5 保護只允許
    INSERT,事後改不了。見 ADR-0007。
  */
  const period = dateRangeSlug(range);
  const csvName = exportRangeFileName(range, "csv");
  const zipName = exportRangeFileName(range, "zip");
  /*
    每一批放在自己的資料夾:同一個區間可以匯出不只一次(匯出後又補確認了幾張),
    鍵值只用起訖日的話,後一批會蓋掉前一批的檔案 —— 而前一批的紀錄改不了(鐵律 5),
    會變成紀錄還在、內容卻是別批的。
  */
  const folder = `${period}/${randomUUID()}`;
  const csvKey = `${folder}/${csvName}`;
  const zipKey = `${folder}/${zipName}`;

  // 先組 zip:影像讀不到就在這裡失敗,什麼都還沒寫出去
  const csvBytes = new TextEncoder().encode(toCsv(bundle));
  const zip = await buildExportZip(bundle, { name: csvName, bytes: csvBytes }, deps.uploads);

  await deps.exports.put(csvKey, csvBytes, {
    contentType: "text/csv; charset=utf-8",
    contentDisposition: attachmentDisposition(csvName, `export-${period}.csv`),
  });
  if (zip !== null) {
    await deps.exports.put(zipKey, zip, {
      contentType: "application/zip",
      contentDisposition: attachmentDisposition(zipName, `export-${period}.zip`),
    });
  }

  const ids = bundle.rows.map((r) => r.receiptId);

  // 檔案已就緒 → 批次紀錄與狀態轉換一起進交易
  const batchId = await db.transaction(async (tx) => {
    const inserted = await tx
      .insert(exportBatches)
      .values({
        // 舊欄位(NOT NULL):放起日的年月;實際區間以 period_start / period_end 為準
        periodYear: Number(range.start.slice(0, 4)),
        periodMonth: Number(range.start.slice(5, 7)),
        periodStart: range.start,
        periodEnd: range.end,
        createdBy: deps.createdBy,
        filePath: csvKey,
        imageZipPath: zip === null ? null : zipKey,
        receiptCount: bundle.count,
        currencyTotals: bundle.currencyTotals,
      })
      .returning({ id: exportBatches.id });

    const batch = inserted[0];
    if (!batch) throw new Error("匯出批次寫入失敗");

    const updated = await tx
      .update(receipts)
      .set({
        status: "exported",
        exportBatchId: batch.id,
        reopenedFromBatchId: null,
        reopenedAt: null,
        updatedAt: new Date(),
      })
      // 再次以 confirmed 且列入報帳為條件:期間內若有人剛好改了狀態或按了
      // 「不列入報帳」,這裡會少更新,下面就整批取消
      .where(
        and(
          inArray(receipts.id, ids),
          eq(receipts.status, "confirmed"),
          eq(receipts.excludedFromReport, false),
        ),
      )
      .returning({ id: receipts.id });

    if (updated.length !== ids.length) {
      // 交易回滾:寧可整批失敗重跑,也不要清單與實際入帳不一致
      throw new Error(
        `匯出過程中有單據被變更(預期 ${ids.length} 筆、實際 ${updated.length} 筆),已取消這次匯出,請重試`,
      );
    }

    return batch.id;
  });

  return { kind: "done", batchId, count: bundle.count, hasZip: zip !== null };
}
