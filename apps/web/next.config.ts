import path from "node:path";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /**
   * 建置輸出目錄,可用環境變數覆寫。
   *
   * 為什麼需要:對著同一個 `.next` 跑 production build 或砍掉它,會讓正在執行的
   * `next dev` 找不到自己的 chunk —— 頁面 HTML 還出得來,但所有 JS 變成
   * ERR_ABORTED、React 不會 hydrate,症狀是「按鈕點不動」這種很難聯想的錯。
   * 要在開發中並行驗證時,用 `NEXT_DIST_DIR=.next-verify` 開另一個目錄。
   */
  distDir: process.env.NEXT_DIST_DIR ?? ".next",
  /**
   * standalone:把 server 與「真正用到的」node_modules 一起輸出成可自帶執行的
   * 目錄,容器裡不必再放整份 node_modules(映像從 GB 級降到百 MB 級)。
   * 對本機 `next start` 與 Vercel 都沒有影響(Vercel 用自己的輸出格式)。
   */
  output: "standalone",
  // monorepo 根目錄(避免 Next 誤把家目錄的雜散 lockfile 當成 workspace root)。
  // standalone 也用它決定輸出的目錄結構,所以 workspace 套件才會被一起帶進去。
  outputFileTracingRoot: path.join(__dirname, "..", ".."),
  transpilePackages: [
    "@expense-receipts/auth",
    "@expense-receipts/config",
    "@expense-receipts/core",
    "@expense-receipts/db",
    "@expense-receipts/intake",
    "@expense-receipts/storage",
  ],
  // 不讓 `next dev` 自動產生 AGENTS.md:這個專案的規範寫在 CLAUDE.md
  agentRules: false,
  experimental: {
    agentUpgrade: false,
    /**
     * 看過的頁面 30 秒內切回去直接顯示,不再等伺服器(預設是 0:每次都重抓)。
     * 有改到資料的 server action 都要呼叫 `revalidatePath`,那會讓這份快取失效 ——
     * 漏掉的話,使用者剛改完會看到舊的畫面。
     */
    staleTimes: { dynamic: 30 },
  },
  // 影像不經過 server action:瀏覽器直傳儲存空間(ADR-0010),表單只帶 id 與欄位,
  // 所以不需要調高 serverActions.bodySizeLimit
};

export default nextConfig;
