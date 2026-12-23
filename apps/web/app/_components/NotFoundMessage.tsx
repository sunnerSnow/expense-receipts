import Link from "next/link";
import { Mascot } from "./Mascot";

/** 找不到頁面或單據時的畫面 */
export function NotFoundMessage({ title }: { title: string }) {
  return (
    <div className="empty">
      <Mascot />
      <h1>{title}</h1>
      <p>網址可能打錯,或資料已經刪除。</p>
      <Link href="/receipts" className="btn btn-primary">
        回單據列表
      </Link>
    </div>
  );
}
