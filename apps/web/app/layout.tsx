import type { Metadata, Viewport } from "next";
import { Huninn } from "next/font/google";
import "./globals.css";

/*
  標題、導覽、按鈕用的粉圓(jf open 粉圓)。內文不換字體:手機上系統黑體已經夠好,
  不必再多載一套中文字。
  preload 關掉:中文字體是照字元範圍切成很多小檔,瀏覽器只會抓頁面上用到的那幾塊,
  預先載入反而會把整套都抓下來。
*/
const huninn = Huninn({
  weight: "400",
  display: "swap",
  preload: false,
  variable: "--font-huninn",
});

export const metadata: Metadata = {
  // 各頁只寫自己的名稱,開多個分頁時才分得出來
  title: { default: "報帳單據", template: "%s|報帳單據" },
  description: "拍照上傳、辨識、分類、匯出的公司報帳單據管理",
  manifest: "/manifest.webmanifest",
  icons: {
    icon: [
      { url: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
    apple: "/icons/apple-touch-icon.png",
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  // 讓內容延伸到瀏海 / 動態島底下,黃色導覽帶才會頂到螢幕最上面(安全區由 CSS 留白)
  viewportFit: "cover",
  themeColor: "#FFDD00",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-Hant" className={huninn.variable}>
      <body>{children}</body>
    </html>
  );
}
