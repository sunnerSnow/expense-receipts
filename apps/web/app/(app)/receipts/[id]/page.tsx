import { notFound } from "next/navigation";
import { asc, eq } from "drizzle-orm";
import { categories, receipts } from "@expense-receipts/db";
import { isRecognitionStale } from "@expense-receipts/core";
import { getDb } from "@/lib/db";
import { ReceiptDetail } from "./ReceiptDetail";

// 「重新辨識」會在同一次執行裡跑 AI 辨識(after),含重試最壞約 278 秒
export const maxDuration = 300;

export default async function ReceiptDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const db = getDb();

  const rows = await db.select().from(receipts).where(eq(receipts.id, id)).limit(1);
  const rec = rows[0];
  if (!rec) notFound();

  const cats = await db
    .select({ id: categories.id, name: categories.name })
    .from(categories)
    .where(eq(categories.isActive, true))
    .orderBy(asc(categories.sortOrder));

  return (
    <ReceiptDetail
      categories={cats}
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
        recognitionWarnings: rec.recognitionWarnings ?? null,
        recognitionStale:
          rec.recognitionStatus === "queued" && isRecognitionStale(rec.updatedAt, new Date()),
        excludedFromReport: rec.excludedFromReport,
      }}
    />
  );
}
