import Link from "next/link";
import { asc, eq } from "drizzle-orm";
import { categories } from "@expense-receipts/db";
import { getDb } from "@/lib/db";
import { UploadForm } from "./UploadForm";

// 上傳後的 AI 辨識在同一次執行裡跑(after),含重試最壞約 278 秒
export const maxDuration = 300;

export default async function NewReceiptPage() {
  const cats = await getDb()
    .select({ id: categories.id, name: categories.name })
    .from(categories)
    .where(eq(categories.isActive, true))
    .orderBy(asc(categories.sortOrder));

  return (
    <>
      <h1>上傳單據</h1>
      <p className="muted small">
        偵測到電子發票條碼會自動帶入欄位並直接入帳;其他單據交給 AI 辨識或手動輸入。
      </p>
      <UploadForm categories={cats} />
      <p className="small muted">
        沒訊號?用 <Link href="/receipts/new/offline">離線拍收據</Link>{" "}
        先存在手機裡,有網路時自動送出。
      </p>
    </>
  );
}
