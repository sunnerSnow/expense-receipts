import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { MascotFace } from "../_components/Mascot";
import { NavLinks, type NavItem } from "./NavLinks";
import { OfflineSync } from "./OfflineSync";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser();

  const items: NavItem[] = [
    { href: "/receipts", label: "單據" },
    { href: "/receipts/daily", label: "明細" },
    { href: "/exports", label: "匯出" },
    { href: "/categories", label: "分類" },
  ];

  return (
    <>
      {/*
        導覽列吸頂並可橫向滑動:手機寬度放不下所有項目,擠成兩行比可滑動更難用。
        「上傳」是這個工具唯一的高頻動作,做成實心 pill 與其他項目區隔。
        目前所在的頁面由 NavLinks 標上 aria-current(底下畫波浪線)。
        登出刻意不放這裡 —— 導覽列的位置要留給每天都會用到的東西,
        登出放在 /account(點頭像進去);管理者的「使用者管理」也收在那裡 ——
        手機寬度只放得下四個項目,要讓給每日明細。
      */}
      <nav className="app-nav" aria-label="主要">
        <Link href="/receipts" className="nav-logo" aria-label="報帳單據首頁">
          <MascotFace />
        </Link>
        <NavLinks items={items} />
        <Link href="/receipts/new" className="nav-cta spread">
          ＋ 上傳
        </Link>
        {/* 帳號入口縮成一個圓形頭像(名字的第一個字):名字長短不一,整個放上去會把導覽列擠出螢幕 */}
        <Link href="/account" className="nav-avatar" aria-label={`帳號:${user.name}`}>
          {Array.from(user.name.trim())[0] ?? "我"}
        </Link>
      </nav>
      <main>
        <OfflineSync />
        {children}
      </main>
    </>
  );
}
