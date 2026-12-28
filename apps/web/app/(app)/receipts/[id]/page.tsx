import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { asc, eq } from "drizzle-orm";
import { categories, receipts } from "@expense-receipts/db";
import { isRecognitionStale, isUploadId, reviewWarnings } from "@expense-receipts/core";
import { requireUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { listReopenedBatches } from "@/lib/reopen-export";
import { readBack } from "@/lib/return-path";
import { ReceiptDetail } from "./ReceiptDetail";

export const metadata: Metadata = { title: "單據明細" };

// 「重新辨識」會在同一次執行裡跑 AI 辨識(after),含排隊與重試最多 285 秒(見 core 的 recognition-pacing)
export const maxDuration = 300;

export default async function ReceiptDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ back?: string | string[] }>;
}) {
  // 頁面要自己檢查登入:共用外框(layout)在用戶端導覽的請求裡可以被略過
  await requireUser();
  const { id } = await params;
  // 不是 UUID 的網址直接當作找不到,不要送進資料庫變成 500
  if (!isUploadId(id)) notFound();
  const back = readBack((await searchParams).back);
  const db = getDb();

  const [rows, cats] = await Promise.all([
    db.select().from(receipts).where(eq(receipts.id, id)).limit(1),
    db
      .select({ id: categories.id, name: categories.name })
      .from(categories)
      .where(eq(categories.isActive, true))
      .orderBy(asc(categories.sortOrder)),
  ]);
  const rec = rows[0];
  if (!rec) notFound();
  const undoable =
    rec.reopenedFromBatchId !== null &&
    (await listReopenedBatches(db)).some((b) => b.id === rec.reopenedFromBatchId && b.undoable);

  return (
    <ReceiptDetail
      categories={cats}
      back={back}
      receipt={{
        id: rec.id,
        status: rec.status,
        docType: rec.docType,
        source: rec.source,
        invoiceNumber: rec.invoiceNumber,
        invoiceDate: rec.invoiceDate,
        sellerName: rec.sellerName,
        sellerNameZh: rec.sellerNameZh,
        sellerTaxId: rec.sellerTaxId,
        buyerTaxId: rec.buyerTaxId,
        currency: rec.currency,
        amount: rec.amount,
        taxAmount: rec.taxAmount,
        // 加翻譯之前辨識的單據,品項沒有 translation 這個欄位
        lineItems: (rec.lineItems ?? []).map((i) => ({ ...i, translation: i.translation ?? null })),
        deductibility: rec.deductibility,
        categoryId: rec.categoryId,
        note: rec.note,
        hasImage: rec.imagePath !== null,
        recognitionStatus: rec.recognitionStatus,
        recognitionError: rec.recognitionError,
        recognitionWarnings: reviewWarnings(rec.recognitionWarnings),
        recognitionStale:
          rec.recognitionStatus === "queued" && isRecognitionStale(rec.updatedAt, new Date()),
        excludedFromReport: rec.excludedFromReport,
        undoable,
      }}
    />
  );
}
