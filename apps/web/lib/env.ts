import "server-only";
import { parseEnv, resolveFromRepoRoot, z } from "@expense-receipts/config";

/**
 * 公司統編是**選填**:只用來比對買方統編、判斷進項稅額可否扣抵。
 * 只報海外單據(統編永遠不是台灣的)或不主張進項扣抵時,留空即可 ——
 * 留空時所有「有買方統編的統一發票」會落在 review 交人工判斷,不會亂猜。
 */
const OPTIONAL_TAX_ID = z
  .string()
  .refine((v) => v === "" || /^\d{8}$/.test(v), "統編須為 8 碼數字,或留空(不做扣抵比對)")
  .optional();

/**
 * Google AI Studio 金鑰的兩種合法形式:
 * - `AQ.` 開頭:新的 authorization key(2026 起 AI Studio 一律發這種)
 * - `AIzaSy` + 33 碼:舊的 standard key
 *
 * 檢查形狀的理由:貼錯字串(例如把 SESSION_SECRET 貼進來)只會換到
 * Google 回一個 `400 API_KEY_INVALID`,看不出是自己貼錯 —— 在啟動時就講清楚。
 */
const GEMINI_KEY_SHAPE = /^(AQ\.[A-Za-z0-9_-]{10,}|AIzaSy[A-Za-z0-9_-]{33})$/;

const R2_KEYS = ["R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_BUCKET"] as const;

const raw = parseEnv(
  z
    .object({
      DATABASE_URL: z.string().min(1),
      SESSION_SECRET: z.string().min(16),
      COMPANY_TAX_ID: OPTIONAL_TAX_ID,
      // AI 辨識。金鑰只從環境變數讀,不寫死、不進 log(鐵律 8)
      GEMINI_API_KEY: z
        .string()
        .min(1, "AI 辨識需要 Gemini API 金鑰")
        .regex(
          GEMINI_KEY_SHAPE,
          "看起來不是 Google AI Studio 的 API 金鑰(應為 `AQ.` 或 `AIzaSy` 開頭)。" +
            "請確認貼的是 https://aistudio.google.com/apikey 產生的金鑰,而不是其他密鑰",
        ),
      GEMINI_MODEL: z.string().min(1),
      /**
       * 檔案儲存(ADR-0010)。四個 R2 變數都有值 → 用 Cloudflare R2(雲端部署);
       * 都留空 → 用本機磁碟的 UPLOAD_DIR / EXPORT_DIR(開發、docker compose)。
       */
      R2_ACCOUNT_ID: z.string().optional(),
      R2_ACCESS_KEY_ID: z.string().optional(),
      R2_SECRET_ACCESS_KEY: z.string().optional(),
      R2_BUCKET: z.string().optional(),
      // R2 模式下只用來解讀舊資料的絕對路徑(取目錄名),所以有預設值
      UPLOAD_DIR: z.string().optional(),
      EXPORT_DIR: z.string().optional(),
    })
    .superRefine((v, ctx) => {
      const set = R2_KEYS.filter((k) => (v[k] ?? "") !== "");
      // 只設一半是最容易發生、也最難查的錯:會靜默退回磁碟,而 serverless 的磁碟不持久
      if (set.length > 0 && set.length < R2_KEYS.length) {
        for (const k of R2_KEYS.filter((key) => !set.includes(key))) {
          ctx.addIssue({
            code: "custom",
            path: [k],
            message: "R2 的四個變數要嘛全設、要嘛全留空(留空 = 用本機磁碟)",
          });
        }
      }
    }),
);

const r2 =
  raw.R2_ACCOUNT_ID && raw.R2_ACCESS_KEY_ID && raw.R2_SECRET_ACCESS_KEY && raw.R2_BUCKET
    ? {
        accountId: raw.R2_ACCOUNT_ID,
        accessKeyId: raw.R2_ACCESS_KEY_ID,
        secretAccessKey: raw.R2_SECRET_ACCESS_KEY,
        bucket: raw.R2_BUCKET,
      }
    : null;

export const env = {
  DATABASE_URL: raw.DATABASE_URL,
  SESSION_SECRET: raw.SESSION_SECRET,
  GEMINI_API_KEY: raw.GEMINI_API_KEY,
  GEMINI_MODEL: raw.GEMINI_MODEL,
  // 未設定與空字串都視為 null,下游只需判斷一種
  COMPANY_TAX_ID: raw.COMPANY_TAX_ID ? raw.COMPANY_TAX_ID : null,
  /** null = 用本機磁碟 */
  R2: r2,
  // 相對路徑一律以 monorepo 根目錄為基準
  UPLOAD_DIR: resolveFromRepoRoot(raw.UPLOAD_DIR || "./uploads"),
  EXPORT_DIR: resolveFromRepoRoot(raw.EXPORT_DIR || "./exports"),
};
