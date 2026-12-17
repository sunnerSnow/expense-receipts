import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { OfflineCapture } from "./OfflineCapture";

/**
 * 離線拍收據。
 *
 * 這頁刻意**不從伺服器取任何資料**(沒有分類清單、沒有單據列表)——
 * 它必須在完全沒網路時也能打開,而 service worker 只快取得了靜態內容。
 * 分類交給 AI 建議,之後核對時再改。
 */
export default async function OfflineCapturePage() {
  await requireUser();

  return (
    <>
      <h1>離線拍收據</h1>
      <p className="muted small">
        沒訊號的時候用這頁(飛機上、地下室):照片先存在手機裡,有網路時打開這個
        App 就會自動送出、進 AI 辨識。這頁要先在有網路時開過一次,之後離線才打得開。
      </p>

      <OfflineCapture />

      <p className="small muted">
        有網路的時候用 <Link href="/receipts/new">一般上傳</Link>{" "}
        比較快(會當場掃電子發票條碼)。
      </p>
    </>
  );
}
