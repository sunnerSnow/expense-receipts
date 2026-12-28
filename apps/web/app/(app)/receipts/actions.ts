"use server";

import { redirect, RedirectType } from "next/navigation";
import { revalidatePath } from "next/cache";
import { and, eq, ne } from "drizzle-orm";
import { receipts } from "@expense-receipts/db";
import { IntakeRejectedError, findUploadedImage } from "@expense-receipts/intake";
import {
  assessDeductibility,
  canChangeReportInclusion,
  confirmBlocker,
  checkCaptureUpload,
  isRecognitionStale,
  isValidAmount,
  DOC_TYPE_GROUPS,
  docTypeForGroup,
  taxAmountApplies,
  type DocTypeGroup,
  type ReceiptDocType,
} from "@expense-receipts/core";
import { getDb } from "@/lib/db";
import { env } from "@/lib/env";
import { requireUser } from "@/lib/auth";
import { createAiReceiptRecord, receiptExists, startRecognition } from "@/lib/receipt-intake";
import { backToDay, backToReceipt, isReviewPath, readBack, receiptHref } from "@/lib/return-path";
import { reopenExportBatch, undoReopen } from "@/lib/reopen-export";
import { getStores } from "@/lib/storage";

/** `goTo`:處理完要去的頁面。由畫面自己換頁 —— server action 的轉址會丟掉 `#` 後面的位置 */
export type ActionState = { error?: string; goTo?: string };

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function str(formData: FormData, key: string): string {
  return String(formData.get(key) ?? "").trim();
}

/** 空字串轉 null(給可選的 text 欄位用) */
function nullable(formData: FormData, key: string): string | null {
  const v = str(formData, key);
  return v === "" ? null : v;
}

function isDocTypeGroup(v: string): v is DocTypeGroup {
  return (DOC_TYPE_GROUPS as readonly string[]).includes(v);
}

/**
 * 建立單據。影像已經由瀏覽器直傳到儲存空間(見 /api/uploads,ADR-0010),
 * 表單只帶 `imageId` 與 `imageType`。
 *
 * - source='qr':電子發票掃碼,資料 100% 準確 → 直接 confirmed
 * - source='manual':人工輸入,由上傳者當場核對 → confirmed
 * - source='ai':只建空殼並開始辨識,欄位辨識後回填 → 一律 pending_review(鐵律 3)
 */
export async function createReceipt(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await requireUser();

  // 單據 id 就是上傳時用的 id:影像鍵值是由它決定的
  const id = str(formData, "imageId").toLowerCase();
  const mimeType = str(formData, "imageType");
  // 大小在下面向儲存空間查實際值,這裡只驗 id 與格式
  const check = checkCaptureUpload({ id, mimeType, size: 1 });
  if (!check.ok) return { error: id === "" ? "請選擇單據影像" : check.error };
  // 重複送出(連點、上一頁再送):那筆已經建好了,直接帶過去
  if (await receiptExists(id)) redirect(`/receipts/${id}`);

  const sourceRaw = str(formData, "source");
  if (sourceRaw === "ai") return createAiReceipt(user.id, id, mimeType, formData);

  const source = sourceRaw === "qr" ? "qr" : "manual";
  // 手動輸入只選「發票 / 國外單據」;實際存哪一種細分由 core 決定
  const group = str(formData, "docTypeGroup");
  if (source !== "qr" && !isDocTypeGroup(group)) return { error: "單據類型不正確" };
  const docType = source === "qr" ? "einvoice" : docTypeForGroup(group as DocTypeGroup, null);

  const invoiceDate = str(formData, "invoiceDate");
  if (!DATE_RE.test(invoiceDate)) return { error: "請填寫日期(YYYY-MM-DD)" };

  const amount = str(formData, "amount");
  if (!isValidAmount(amount)) return { error: "金額格式不正確" };

  const taxAmountRaw = str(formData, "taxAmount");
  if (taxAmountRaw !== "" && !isValidAmount(taxAmountRaw)) return { error: "稅額格式不正確" };

  const buyerTaxId = nullable(formData, "buyerTaxId");
  const sellerTaxId = nullable(formData, "sellerTaxId");

  const deductibility = assessDeductibility({
    docType,
    buyerTaxId,
    companyTaxId: env.COMPANY_TAX_ID,
  });

  // 沒有影像就不建單:單據不能沒有憑證
  const image = await findUploadedImage(getStores().uploads, id, mimeType);
  if (!image.ok) return { error: image.error };

  const rawDataRaw = str(formData, "rawData");
  let rawData: unknown = null;
  if (rawDataRaw !== "") {
    try {
      rawData = JSON.parse(rawDataRaw);
    } catch {
      rawData = null;
    }
  }

  await getDb().insert(receipts).values({
    id,
    uploaderId: user.id,
    context: "company",
    docType,
    source,
    status: "confirmed",
    invoiceNumber: nullable(formData, "invoiceNumber"),
    invoiceDate,
    sellerName: nullable(formData, "sellerName"),
    sellerTaxId,
    buyerTaxId,
    currency: str(formData, "currency") || "TWD",
    amount,
    // 國外單據不記稅額(core 的 taxAmountApplies);畫面上那一格是用 CSS 藏起來的,值可能還在
    taxAmount: taxAmountRaw === "" || !taxAmountApplies(docType) ? null : taxAmountRaw,
    deductibility,
    categoryId: nullable(formData, "categoryId"),
    note: nullable(formData, "note"),
    imagePath: image.key,
    rawData,
  });

  revalidatePath("/receipts");
  redirect(`/receipts/${id}`);
}

/**
 * AI 辨識路徑。實作在 `@expense-receipts/intake`(經 lib/receipt-intake 接線),
 * 與離線佇列的建單端點共用同一份
 */
async function createAiReceipt(
  uploaderId: string,
  id: string,
  mimeType: string,
  formData: FormData,
): Promise<ActionState> {
  try {
    await createAiReceiptRecord({
      id,
      uploaderId,
      mimeType,
      categoryId: nullable(formData, "categoryId"),
      note: nullable(formData, "note"),
    });
  } catch (err) {
    if (err instanceof IntakeRejectedError) return { error: err.message };
    throw err;
  }
  revalidatePath("/receipts");
  redirect(`/receipts/${id}`);
}

/**
 * 重新辨識(辨識失敗、結果不理想,或卡在辨識中太久時用)。
 *
 * 辨識中的單據平常不給重送,免得同一張被辨識兩次;但掛太久代表執行它的
 * function 已經被平台中止了(見 core 的 `isRecognitionStale`),這時要放行,
 * 否則單據會永遠停在「辨識中」。
 */
export async function retryRecognition(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  await requireUser();
  const id = str(formData, "id");
  const rec = await loadReceipt(id);
  if (!rec) return { error: "找不到單據" };
  if (rec.source !== "ai") return { error: "只有 AI 辨識的單據可以重新辨識" };
  if (rec.status !== "pending_review") return { error: "已確認的單據不再重新辨識" };
  if (rec.recognitionStatus === "queued" && !isRecognitionStale(rec.updatedAt, new Date())) {
    return { error: "辨識中,請稍候" };
  }

  await getDb()
    .update(receipts)
    // updatedAt 一定要更新:它是「什麼時候開始辨識」的依據,逾時判定靠它
    .set({ recognitionStatus: "queued", recognitionError: null, updatedAt: new Date() })
    .where(eq(receipts.id, id));

  startRecognition(id);

  revalidatePath(`/receipts/${id}`);
  stayOnReceipt(id, formData);
}

/** 存檔後留在同一頁。用 replace:按瀏覽器的上一頁要回到原本的清單,不是同一張單據 */
function stayOnReceipt(id: string, formData: FormData): never {
  const back = readBack(formData.get("back"));
  redirect(back ? receiptHref(id, back) : `/receipts/${id}`, RedirectType.replace);
}

async function loadReceipt(id: string) {
  const rows = await getDb().select().from(receipts).where(eq(receipts.id, id)).limit(1);
  return rows[0] ?? null;
}

/** 已匯出的單據要改:把同一批整批解開(ADR-0014),留在這一張 */
export async function reopenReceiptBatch(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  await requireUser();
  const id = str(formData, "id");
  const rec = await loadReceipt(id);
  if (!rec) return { error: "找不到單據" };
  if (rec.exportBatchId === null) return { error: "這批已經解開過了" };

  const result = await reopenExportBatch(getDb(), rec.exportBatchId);
  if (!result.ok) return { error: result.error };
  revalidatePath(`/receipts/${id}`);
  stayOnReceipt(id, formData);
}

/** 解開後發現不用改:整批放回已匯出(ADR-0015),留在這一張 */
export async function undoReopenReceiptBatch(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  await requireUser();
  const id = str(formData, "id");
  const rec = await loadReceipt(id);
  if (!rec) return { error: "找不到單據" };
  if (rec.reopenedFromBatchId === null) return { error: "已經取消或重新匯出了,請重新整理" };

  const result = await undoReopen(getDb(), [rec.reopenedFromBatchId]);
  if (!result.ok) return { error: result.error };
  revalidatePath(`/receipts/${id}`);
  stayOnReceipt(id, formData);
}

/** 編輯單據欄位;已匯出的要先解開才能改(鐵律 5) */
export async function updateReceipt(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireUser();
  const id = str(formData, "id");
  const rec = await loadReceipt(id);
  if (!rec) return { error: "找不到單據" };
  if (rec.status === "exported") return { error: "已匯出的單據不可修改" };
  // 辨識中就編輯,AI 回填時會蓋掉你剛打的字
  if (rec.recognitionStatus === "queued") return { error: "AI 辨識中,請稍候再編輯" };

  /*
    畫面只給選「發票 / 國外單據」。掃碼進來的電子發票類型固定不能改;其餘的
    同一類就保留原本的細分(AI 判成二聯式的不會因為按了儲存變成別的),規則在 core。
  */
  const group = str(formData, "docTypeGroup");
  let docType: ReceiptDocType;
  if (rec.docType === "einvoice") {
    docType = "einvoice";
  } else if (isDocTypeGroup(group)) {
    docType = docTypeForGroup(group, rec.docType);
  } else {
    return { error: "單據類型不正確" };
  }

  const invoiceDate = str(formData, "invoiceDate");
  if (!DATE_RE.test(invoiceDate)) return { error: "請填寫日期(YYYY-MM-DD)" };

  const amount = str(formData, "amount");
  if (!isValidAmount(amount)) return { error: "金額格式不正確" };

  // 國外單據不記稅額:那一格是用 CSS 藏起來的,送上來的值不看也不存
  const taxAmountRaw = taxAmountApplies(docType) ? str(formData, "taxAmount") : "";
  if (taxAmountRaw !== "" && !isValidAmount(taxAmountRaw)) return { error: "稅額格式不正確" };

  const buyerTaxId = nullable(formData, "buyerTaxId");
  const sellerName = nullable(formData, "sellerName");
  const deductibility = assessDeductibility({ docType, buyerTaxId, companyTaxId: env.COMPANY_TAX_ID });

  const updated = await getDb()
    .update(receipts)
    .set({
      docType,
      invoiceNumber: nullable(formData, "invoiceNumber"),
      invoiceDate,
      sellerName,
      // 店名被人改過之後,AI 翻的中文名稱對不上了,不留
      sellerNameZh: sellerName === rec.sellerName ? rec.sellerNameZh : null,
      sellerTaxId: nullable(formData, "sellerTaxId"),
      buyerTaxId,
      amount,
      taxAmount: taxAmountRaw === "" ? null : taxAmountRaw,
      deductibility,
      categoryId: nullable(formData, "categoryId"),
      note: nullable(formData, "note"),
      // 人工已接手核對,AI 的待核對提示與失敗訊息不再需要顯示
      recognitionWarnings: null,
      recognitionError: null,
      updatedAt: new Date(),
    })
    // 條件再帶一次:檢查完到這裡之間,匯出可能剛好把它帶走
    .where(and(eq(receipts.id, id), ne(receipts.status, "exported")))
    .returning({ id: receipts.id });
  if (updated.length === 0) return { error: "已匯出的單據不可修改" };

  revalidatePath(`/receipts/${id}`);
  stayOnReceipt(id, formData);
}

/** 待確認 → 已確認(能不能確認由 core 的 confirmBlocker 判斷) */
export async function confirmReceipt(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireUser();
  const id = str(formData, "id");
  const rec = await loadReceipt(id);
  if (!rec) return { error: "找不到單據" };
  const blocker = confirmBlocker(rec);
  if (blocker !== null) return { error: blocker };

  await getDb()
    .update(receipts)
    .set({ status: "confirmed", updatedAt: new Date() })
    .where(and(eq(receipts.id, id), eq(receipts.status, "pending_review")));

  revalidatePath(`/receipts/${id}`);
  revalidatePath("/receipts");
  // 從清單點進來的回到原本那一頁(日期、篩選都還在);確認完的不會留在待審核,所以停在那一天
  const back = readBack(formData.get("back"));
  if (back) {
    return { goTo: isReviewPath(back) ? backToDay(back, rec.invoiceDate) : backToReceipt(back, id) };
  }
  // 剛上傳完的回上傳頁:報帳是一張接一張拍,下一步幾乎都是再傳一張
  redirect("/receipts/new?confirmed=1");
}

/** 刪除單據;已匯出的不可刪。影像檔保留(鐵律 6:憑證只增不刪) */
export async function deleteReceipt(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireUser();
  const id = str(formData, "id");
  const rec = await loadReceipt(id);
  if (!rec) return { error: "找不到單據" };
  if (rec.status === "exported") return { error: "已匯出的單據不可刪除" };

  const deleted = await getDb()
    .delete(receipts)
    .where(and(eq(receipts.id, id), ne(receipts.status, "exported")))
    .returning({ id: receipts.id });
  if (deleted.length === 0) return { error: "已匯出的單據不可刪除" };
  revalidatePath("/receipts");
  redirect(readBack(formData.get("back")) ?? "/receipts", RedirectType.replace);
}

/**
 * 切換「不列入報帳」。與狀態機無關:不動 `status`,可以來回切換;
 * 已匯出的不可改(鐵律 5,規則在 core 的 `canChangeReportInclusion`)。
 */
export async function setReportInclusion(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  await requireUser();
  const id = str(formData, "id");
  const excluded = str(formData, "excluded") === "true";
  const rec = await loadReceipt(id);
  if (!rec) return { error: "找不到單據" };
  if (!canChangeReportInclusion(rec.status)) return { error: "已匯出的單據不可修改" };

  // 條件再帶一次「還沒匯出」:上面檢查完到這裡之間,匯出可能剛好把它帶走(鐵律 5)
  const updated = await getDb()
    .update(receipts)
    .set({ excludedFromReport: excluded, updatedAt: new Date() })
    .where(and(eq(receipts.id, id), ne(receipts.status, "exported")))
    .returning({ id: receipts.id });
  if (updated.length === 0) return { error: "已匯出的單據不可修改" };

  revalidatePath(`/receipts/${id}`);
  revalidatePath("/receipts");
  revalidatePath("/exports");
  stayOnReceipt(id, formData);
}
