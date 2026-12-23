import "server-only";

import { after } from "next/server";
import {
  createAiReceiptRecord as createWithDeps,
  createQrReceiptRecord as createQrWithDeps,
  receiptExists as existsIn,
  type AiReceiptInput,
} from "@expense-receipts/intake";
import { getDb } from "@/lib/db";
import { env } from "@/lib/env";
import { getStores } from "@/lib/storage";
import { runRecognition } from "@/lib/recognize-receipt";

/**
 * 開始 AI 辨識:排到「回應送出之後」執行(ADR-0010)。
 *
 * 使用者不用等辨識跑完 —— 單據先以「辨識中」出現,畫面自己輪詢。
 * 只能在 server action 或 route handler 裡呼叫(`after` 的限制)。
 * 這條路徑上有用到的頁面與路由都要設 `maxDuration`,否則平台預設的時間
 * 可能不夠辨識加重試跑完。
 */
export function startRecognition(receiptId: string): void {
  after(() => runRecognition(receiptId));
}

/** 建立一筆待 AI 辨識的單據(鐵律 3:一律 pending_review) */
export function createAiReceiptRecord(input: AiReceiptInput): Promise<void> {
  return createWithDeps({ db: getDb(), uploads: getStores().uploads, startRecognition }, input);
}

/** 批次上傳掃到電子發票:用條碼內容建單,停在 pending_review */
export function createQrReceiptRecord(
  input: Parameters<typeof createQrWithDeps>[1],
): Promise<void> {
  return createQrWithDeps(
    { db: getDb(), uploads: getStores().uploads, companyTaxId: env.COMPANY_TAX_ID },
    input,
  );
}

/** 這個 id 是不是已經收過了(離線補送的冪等判斷) */
export function receiptExists(id: string): Promise<boolean> {
  return existsIn(getDb(), id);
}
