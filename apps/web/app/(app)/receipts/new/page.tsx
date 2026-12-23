import Link from "next/link";
import { asc, eq } from "drizzle-orm";
import { categories } from "@expense-receipts/db";
import { requireUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { UploadForm } from "./UploadForm";

// 上傳後的 AI 辨識在同一次執行裡跑(after),含重試最壞約 278 秒
export const maxDuration = 300;

export default async function NewReceiptPage({
  searchParams,
}: {
  searchParams: Promise<{ confirmed?: string }>;
}) {
  // 頁面要自己檢查登入:共用外框(layout)在用戶端導覽的請求裡可以被略過
  await requireUser();
  const sp = await searchParams;
  const cats = await getDb()
    .select({ id: categories.id, name: categories.name })
    .from(categories)
    .where(eq(categories.isActive, true))
    .orderBy(asc(categories.sortOrder));

  return (
    <>
      <h1>上傳單據</h1>
      {/* 從明細頁按「確認入帳」之後會回到這裡(見 confirmReceipt),告訴使用者上一張已經存好 */}
      {sp.confirmed === "1" ? (
        <p className="banner banner-ok">
          <span>上一張已確認入帳,可以接著傳下一張。</span>
        </p>
      ) : null}
      <p className="muted small">
        偵測到電子發票條碼會自動帶入欄位並直接入帳;其他單據交給 AI 辨識或手動輸入。
        一次選好幾張會先全部收下,再到<Link href="/receipts/review">待審核</Link>一起看。
      </p>
      <UploadForm categories={cats} />
      <p className="small muted">
        沒訊號?用 <Link href="/receipts/new/offline">離線拍收據</Link>{" "}
        先存在手機裡,有網路時自動送出。
      </p>
    </>
  );
}
