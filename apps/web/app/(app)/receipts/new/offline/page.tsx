import type { Metadata } from "next";
import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { OfflineCapture } from "./OfflineCapture";

export const metadata: Metadata = { title: "離線拍收據" };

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
      <p className="muted small">照片先存手機,有網路時打開 App 自動送出。這頁要先連網開過一次。</p>

      <OfflineCapture />

      <p className="small muted">
        有網路請用{" "}
        <Link href="/receipts/new" className="link-tap">
          一般上傳
        </Link>
      </p>
    </>
  );
}
