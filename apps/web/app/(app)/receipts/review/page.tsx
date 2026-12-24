import type { Metadata } from "next";
import Link from "next/link";
import { and, asc, eq, inArray, or } from "drizzle-orm";
import { categories, receipts } from "@expense-receipts/db";
import { buildReviewDays, isRecognitionStale, reviewWarnings } from "@expense-receipts/core";
import { Mascot } from "../../../_components/Mascot";
import { requireUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { ReviewList } from "./ReviewList";

export const metadata: Metadata = { title: "待審核" };

// 批次「重新辨識」會在同一次執行裡跑 AI 辨識(after)
export const maxDuration = 300;

/** 待審核:所有還沒確認的單據,依日期、商店排好,一次處理好幾張 */
export default async function ReviewPage() {
  // 頁面要自己檢查登入:共用外框(layout)在用戶端導覽的請求裡可以被略過
  await requireUser();
  const db = getDb();

  // 標成不列入報帳的已經處理過,不用再審
  const needsReview = and(eq(receipts.status, "pending_review"), eq(receipts.excludedFromReport, false));
  // 同日期已經確認過的也要拿:重複的另一張可能早就入帳了
  const pendingDates = db
    .select({ date: receipts.invoiceDate })
    .from(receipts)
    .where(needsReview);
  const rows = await db
    .select({
      id: receipts.id,
      status: receipts.status,
      invoiceDate: receipts.invoiceDate,
      invoiceNumber: receipts.invoiceNumber,
      sellerName: receipts.sellerName,
      sellerNameZh: receipts.sellerNameZh,
      sellerTaxId: receipts.sellerTaxId,
      currency: receipts.currency,
      amount: receipts.amount,
      recognitionStatus: receipts.recognitionStatus,
      recognitionError: receipts.recognitionError,
      recognitionWarnings: receipts.recognitionWarnings,
      excludedFromReport: receipts.excludedFromReport,
      imagePath: receipts.imagePath,
      lineItems: receipts.lineItems,
      updatedAt: receipts.updatedAt,
      categoryName: categories.name,
    })
    .from(receipts)
    .leftJoin(categories, eq(receipts.categoryId, categories.id))
    .where(or(needsReview, inArray(receipts.invoiceDate, pendingDates)))
    .orderBy(asc(receipts.createdAt), asc(receipts.id));

  const now = new Date();
  const days = buildReviewDays(
    rows.map(({ imagePath, updatedAt, ...r }) => ({
      ...r,
      lineItems: (r.lineItems ?? []).map((i) => ({ ...i, translation: i.translation ?? null })),
      recognitionWarnings: reviewWarnings(r.recognitionWarnings),
      hasImage: imagePath !== null,
      isRecognizing: r.recognitionStatus === "queued" && !isRecognitionStale(updatedAt, now),
    })),
  );

  return (
    <>
      <div className="stack-sm">
        <p className="small">
          <Link href="/receipts" className="link-tap">
            ← 回列表
          </Link>
        </p>
        <h1>待審核</h1>
      </div>
      {days.length === 0 ? (
        <div className="empty">
          <Mascot />
          <p>都審完了,沒有待確認的單據。</p>
          <Link href="/receipts/new" className="btn btn-primary">
            ＋ 上傳單據
          </Link>
        </div>
      ) : (
        <ReviewList days={days} />
      )}
    </>
  );
}
