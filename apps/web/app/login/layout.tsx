import type { Metadata } from "next";

// 登入頁是 client component,不能自己 export metadata,所以標題放在這裡
export const metadata: Metadata = { title: "登入" };

export default function LoginLayout({ children }: { children: React.ReactNode }) {
  return children;
}
