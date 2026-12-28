/**
 * 「收單據進來」的唯一入口(只給 Node 端用)。
 *
 * 為什麼獨立成一個 package:建立 AI 辨識單據有兩條路 —— 上傳頁的 server action
 * 與離線佇列的補送端點。兩條路如果各寫一份,遲早會有一邊忘了設 `status`、
 * 忘了開始辨識、或忘了辨識起不來要寫回 DB,而那些都是鐵律。
 *
 * 不放 `packages/core`:這裡要查儲存空間、寫 DB,core 禁止任何 IO。
 * DB 連線、儲存空間、「開始辨識」都由呼叫端注入,測試時可以換成替身。
 *
 * 影像**不經過這裡**:手機直接傳到儲存空間(ADR-0010),這裡只確認它真的到了。
 */

import { eq } from "drizzle-orm";
import {
  CAPTURE_MAX_IMAGE_BYTES,
  assessDeductibility,
  captureImageKey,
  einvoiceTaxAmount,
  type EInvoiceQr,
} from "@expense-receipts/core";
import { isUniqueViolation, receipts, type Db } from "@expense-receipts/db";
import type { FileStore } from "@expense-receipts/storage";

export interface IntakeDeps {
  db: Db;
  /** 憑證影像的儲存空間 */
  uploads: FileStore;
  /**
   * 開始 AI 辨識。只負責「起得來」—— 辨識本身的成敗由辨識流程自己寫回 DB。
   * 起不來要丟例外,這裡會把失敗寫回 DB。
   */
  startRecognition: (receiptId: string) => void | Promise<void>;
}

export interface AiReceiptInput {
  /** 由呼叫端決定:上傳頁與離線補送都拿客戶端產生的 UUID 當冪等鍵 */
  id: string;
  uploaderId: string;
  mimeType: string;
  categoryId: string | null;
  note: string | null;
}

export type UploadedImage =
  | { ok: true; key: string }
  | { ok: false; status: 409 | 413; error: string };

/**
 * 確認這個 id 的影像已經在儲存空間裡,回傳要存進資料庫的鍵值。
 *
 * 建單前一定要過這一關:手機直傳代表伺服器沒親手收過影像,不確認就建單的話,
 * 上傳失敗或被中斷時會留下一筆「有單據、沒憑證」的紀錄。
 *
 * 大小也在這裡擋:presigned 網址沒辦法限制上傳大小,只能事後檢查。
 */
export async function findUploadedImage(
  uploads: FileStore,
  id: string,
  mimeType: string,
): Promise<UploadedImage> {
  const key = captureImageKey(id, mimeType);
  const size = await uploads.size(key);
  if (size === null || size === 0) {
    return { ok: false, status: 409, error: "影像還沒上傳完成,請重新上傳" };
  }
  if (size > CAPTURE_MAX_IMAGE_BYTES) {
    return {
      ok: false,
      status: 413,
      error: `影像太大(${(size / 1024 / 1024).toFixed(1)}MB,上限 ${
        CAPTURE_MAX_IMAGE_BYTES / 1024 / 1024
      }MB)`,
    };
  }
  return { ok: true, key };
}

/** 建單被拒(影像沒到、太大);`status` 是給 HTTP 端點用的狀態碼 */
export class IntakeRejectedError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "IntakeRejectedError";
  }
}

/**
 * 建立一筆待 AI 辨識的單據:確認影像已上傳 → 建空殼 → 開始辨識。
 *
 * 為什麼先建空殼:使用者上傳完就能在列表看到「辨識中」,不用停在上傳頁等;
 * 辨識結果靠 receiptId 寫回。金額先放 0 —— 它是 NOT NULL,而
 * recognition_status='queued' 才是「還沒有資料」的真正判準,確認入帳會被擋住
 * (見 confirmReceipt)。
 *
 * 鐵律 3:一律落在 pending_review,不得直接 confirmed。
 *
 * @throws IntakeRejectedError 影像沒上傳或太大
 */
export async function createAiReceiptRecord(deps: IntakeDeps, input: AiReceiptInput): Promise<void> {
  const image = await findUploadedImage(deps.uploads, input.id, input.mimeType);
  if (!image.ok) throw new IntakeRejectedError(image.error, image.status);

  await deps.db.insert(receipts).values({
    id: input.id,
    uploaderId: input.uploaderId,
    context: "company",
    docType: "other", // 佔位,辨識後更正
    source: "ai",
    status: "pending_review",
    currency: "TWD",
    amount: "0",
    categoryId: input.categoryId,
    note: input.note,
    imagePath: image.key,
    recognitionStatus: "queued",
  });

  try {
    await deps.startRecognition(input.id);
  } catch (err) {
    // 辨識起不來要寫回 DB,否則單據會停在「辨識中」直到逾時才看得出問題
    await deps.db
      .update(receipts)
      .set({
        recognitionStatus: "failed",
        recognitionError: `辨識沒有開始:${(err as Error)?.message ?? "未知錯誤"}`,
        updatedAt: new Date(),
      })
      .where(eq(receipts.id, input.id));
  }
}

/**
 * 批次上傳時掃到電子發票條碼的單據:欄位直接用條碼的內容,不經過 AI。
 *
 * 落在 **pending_review** 而不是直接 confirmed(鐵律 3 允許、不要求):批次上傳就是
 * 要之後一起審,而且上傳時沒有人看過條碼解出來的內容。
 *
 * @throws IntakeRejectedError 影像沒上傳、太大,或這張發票已經有了
 */
export async function createQrReceiptRecord(
  deps: Pick<IntakeDeps, "db" | "uploads"> & { companyTaxId: string | null },
  input: Omit<AiReceiptInput, "categoryId"> & { invoice: EInvoiceQr },
): Promise<void> {
  const image = await findUploadedImage(deps.uploads, input.id, input.mimeType);
  if (!image.ok) throw new IntakeRejectedError(image.error, image.status);

  const { invoice } = input;
  try {
    await deps.db.insert(receipts).values({
      id: input.id,
      uploaderId: input.uploaderId,
      context: "company",
      docType: "einvoice",
      source: "qr",
      status: "pending_review",
      invoiceNumber: invoice.invoiceNumber,
      invoiceDate: invoice.invoiceDate,
      sellerTaxId: invoice.sellerTaxId,
      buyerTaxId: invoice.buyerTaxId,
      currency: "TWD",
      amount: invoice.totalAmount.toFixed(2),
      taxAmount: einvoiceTaxAmount(invoice)?.toFixed(2) ?? null,
      deductibility: assessDeductibility({
        docType: "einvoice",
        buyerTaxId: invoice.buyerTaxId,
        companyTaxId: deps.companyTaxId,
      }),
      note: input.note,
      // 條碼的品項沒有經過 AI 判斷,要人自己看一眼
      recognitionWarnings: ["電子發票掃碼不會檢查品項,請自己看有沒有非伙食的項目"],
      imagePath: image.key,
      rawData: invoice,
    });
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    // 同一筆重送會撞主鍵(其實已經成功了);其餘是發票號碼重複(鐵律 4)
    if (await receiptExists(deps.db, input.id)) return;
    throw new IntakeRejectedError(`發票 ${invoice.invoiceNumber} 已經有了,這張是重複的`, 409);
  }
}

/** 這個 id 是不是已經收過了(離線補送的冪等判斷;發上傳網址前也要問) */
export async function receiptExists(db: Db, id: string): Promise<boolean> {
  const rows = await db
    .select({ id: receipts.id })
    .from(receipts)
    .where(eq(receipts.id, id))
    .limit(1);
  return rows.length > 0;
}
