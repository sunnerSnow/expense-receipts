"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

export interface NavItem {
  href: string;
  label: string;
}

/**
 * 導覽列的連結。
 *
 * 獨立成 client component 只為了一件事:知道目前在哪一頁,好在那個連結底下
 * 畫波浪線(`aria-current`,樣式在 globals.css)。路徑直接在 render 時讀,
 * 不需要 state 或 effect。
 */
export function NavLinks({ items }: { items: NavItem[] }) {
  const pathname = usePathname();
  const matches = (href: string) => pathname === href || pathname.startsWith(`${href}/`);

  return (
    <>
      {items.map((item) => {
        /*
          子頁面也算在同一區(/receipts/123 屬於「單據」)。
          兩個例外:
          - 上傳頁在導覽列有自己的按鈕,不該讓「單據」也亮起來
          - 有更貼近的項目時讓給它:/receipts/daily 是「明細」,不是「單據」
        */
        const closerItemMatches = items.some(
          (other) => other.href.length > item.href.length && matches(other.href),
        );
        const current =
          matches(item.href) && !closerItemMatches && !pathname.startsWith("/receipts/new");
        return (
          <Link
            key={item.href}
            href={item.href}
            className="nav-link"
            aria-current={current ? "page" : undefined}
          >
            {item.label}
          </Link>
        );
      })}
    </>
  );
}
