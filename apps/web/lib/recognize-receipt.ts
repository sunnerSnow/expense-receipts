import "server-only";

import { and, asc, count, eq, isNotNull, min, ne, sql } from "drizzle-orm";
import { categories, isUniqueViolation, receipts, type Db } from "@expense-receipts/db";
import {
  CAPTURE_MAX_IMAGE_BYTES,
  buildRecognitionJsonSchema,
  buildRecognitionPrompt,
  imageMimeTypeOf,
  normalizeRecognition,
  resolveShopName,
  type KnownShop,
} from "@expense-receipts/core";
import type { FileStore } from "@expense-receipts/storage";
import { todayInTaipei } from "./date-range";
import { getDb } from "./db";
import { env } from "./env";
import { createRecognizer, TransientRecognitionError, type ReceiptRecognizer } from "./recognizer";
import { getStores } from "./storage";
import { getUsdRates } from "./exchange-rates";

/** 單次辨識的結果,供 `runRecognition` 決定要不要重試 */
export type JobOutcome =
  | { kind: "done"; invoiceDate: string | null; currency: string }
  | { kind: "skipped"; reason: string }
  | { kind: "failed"; error: string }
  /** 暫時性錯誤:單據仍留在 queued,值得再試一次 */
  | { kind: "transient"; error: string };

/** 把單據標記為辨識失敗;錯誤訊息會顯示在明細頁,寫給人看不是給機器看 */
export async function markRecognitionFailed(
  db: Db,
  receiptId: string,
  error: string,
): Promise<void> {
  await db
    .update(receipts)
    .set({ recognitionStatus: "failed", recognitionError: error, updatedAt: new Date() })
    .where(eq(receipts.id, receiptId));
}

async function markFailed(db: Db, receiptId: string, error: string): Promise<JobOutcome> {
  await markRecognitionFailed(db, receiptId, error);
  return { kind: "failed", error };
}

/**
 * 去過的店與各種寫法用過幾次。不含這一張自己:重新辨識時,上次讀錯的店名
 * 會蓋掉這次讀對的
 */
async function loadKnownShops(db: Db, receiptId: string): Promise<KnownShop[]> {
  return db
    .select({
      sellerName: receipts.sellerName,
      sellerNameZh: receipts.sellerNameZh,
      sellerTaxId: receipts.sellerTaxId,
      count: count(),
      confirmedCount: sql<number>`(count(*) filter (where ${receipts.status} <> 'pending_review'))::int`,
    })
    .from(receipts)
    .where(and(isNotNull(receipts.sellerName), ne(receipts.id, receiptId)))
    .groupBy(receipts.sellerName, receipts.sellerNameZh, receipts.sellerTaxId)
    // 用得一樣多時取先出現的,結果才固定
    .orderBy(asc(min(receipts.createdAt)));
}

/**
 * AI 辨識一張單據。
 *
 * 鐵律 3:辨識完成後 status 一律維持 pending_review,不得直接 confirmed ——
 * 這個函式從不寫 status 欄位,只填欄位內容與 recognition_* 狀態。
 */
export async function recognizeReceiptJob(deps: {
  db: Db;
  uploads: FileStore;
  recognizer: ReceiptRecognizer;
  companyTaxId: string | null;
  receiptId: string;
}): Promise<JobOutcome> {
  const { db, uploads, recognizer, companyTaxId, receiptId } = deps;

  const today = todayInTaipei();
  // 分類清單跟單據互不相關,一起查
  const [rows, activeCategories] = await Promise.all([
    db.select().from(receipts).where(eq(receipts.id, receiptId)).limit(1),
    db
      .select({ id: categories.id, code: categories.code, name: categories.name })
      .from(categories)
      .where(eq(categories.isActive, true))
      .orderBy(asc(categories.sortOrder)),
  ]);
  const receipt = rows[0];
  if (!receipt) return { kind: "skipped", reason: "單據已不存在" };

  // 已確認或已匯出的單據不再碰(鐵律 5:已匯出不可修改)
  if (receipt.status !== "pending_review") {
    return { kind: "skipped", reason: `單據狀態為 ${receipt.status},不覆寫已核對過的資料` };
  }
  if (!receipt.imagePath) {
    return markFailed(db, receipt.id, "單據沒有影像可辨識");
  }

  const mimeType = imageMimeTypeOf(receipt.imagePath);

  // DB 裡可能是相對鍵值(新)或某台機器上的絕對路徑(舊),儲存層會正規化(ADR-0007)
  let bytes: Uint8Array | null;
  try {
    bytes = await uploads.get(receipt.imagePath);
  } catch (err) {
    // 儲存空間暫時讀不到(網路、平台故障):值得再試,不是這張單據的問題
    return { kind: "transient", error: (err as Error)?.message ?? "讀取影像失敗" };
  }
  if (bytes === null) {
    return markFailed(db, receipt.id, "找不到這張單據的影像檔(儲存空間裡沒有)");
  }
  // Gemini 的 inline 影像請求(含提示詞)總量上限 20MB;base64 會膨脹約 1/3。
  // 先在這裡擋下並給人看得懂的訊息,而不是讓 API 回一個難解的錯誤。
  if (bytes.byteLength > CAPTURE_MAX_IMAGE_BYTES) {
    return markFailed(
      db,
      receipt.id,
      `影像太大(${(bytes.byteLength / 1024 / 1024).toFixed(1)}MB,上限 ${
        CAPTURE_MAX_IMAGE_BYTES / 1024 / 1024
      }MB),請用較低解析度重拍或改手動輸入`,
    );
  }
  const imageBase64 = Buffer.from(bytes).toString("base64");

  const startedAt = Date.now();
  let response;
  try {
    response = await recognizer.recognize({
      imageBase64,
      mimeType,
      prompt: buildRecognitionPrompt({
        categories: activeCategories,
        companyTaxId,
        today,
      }),
      jsonSchema: buildRecognitionJsonSchema(activeCategories.map((c) => c.code)),
    });
  } catch (err) {
    if (err instanceof TransientRecognitionError) {
      return { kind: "transient", error: err.message };
    }
    return markFailed(db, receipt.id, (err as Error)?.message ?? "辨識失敗");
  }

  const result = normalizeRecognition(response.data, {
    categoryCodes: activeCategories.map((c) => c.code),
    companyTaxId,
    today,
  });

  // 不論成敗都留下模型原始回傳,供日後追溯與調整提示詞
  const rawData = {
    provider: recognizer.id,
    model: response.model,
    usage: response.usage ?? null,
    durationMs: Date.now() - startedAt,
    response: response.data,
  };

  if (!result.ok) {
    await db
      .update(receipts)
      .set({
        recognitionStatus: "failed",
        recognitionError: result.error,
        rawData,
        updatedAt: new Date(),
      })
      .where(eq(receipts.id, receipt.id));
    return { kind: "failed", error: result.error };
  }

  const v = result.value;
  const categoryId = v.categoryCode
    ? (activeCategories.find((c) => c.code === v.categoryCode)?.id ?? null)
    : null;

  /*
    同一間店每次讀出來的名字會有出入:只留招牌名,店名一樣的沿用既有寫法與中文名(ADR-0013)。
    這次實際讀到的原文留在 raw_data。
  */
  const shopName = resolveShopName(v, await loadKnownShops(db, receipt.id));

  try {
    await db
      .update(receipts)
      .set({
        docType: v.docType,
        invoiceNumber: v.invoiceNumber,
        invoiceDate: v.invoiceDate,
        sellerName: shopName?.sellerName ?? null,
        sellerNameZh: shopName?.sellerNameZh ?? null,
        sellerTaxId: v.sellerTaxId,
        buyerTaxId: v.buyerTaxId,
        currency: v.currency,
        amount: v.amount,
        taxAmount: v.taxAmount,
        // 重新辨識時整份換掉:品項是這一次讀到的結果,不跟上一次的混在一起
        lineItems: v.lineItems.length > 0 ? v.lineItems : null,
        deductibility: v.deductibility,
        // 上傳者自己填的備註優先,AI 摘要只在空白時補上
        note: receipt.note ?? v.summary,
        categoryId: receipt.categoryId ?? categoryId,
        recognitionStatus: "succeeded",
        recognitionError: null,
        recognitionWarnings: v.warnings,
        rawData,
        updatedAt: new Date(),
      })
      .where(and(eq(receipts.id, receipt.id), eq(receipts.status, "pending_review")));
  } catch (err) {
    if (isUniqueViolation(err)) {
      // 發票號碼部分唯一索引擋下(鐵律 4):同一張發票已經入過帳
      return markFailed(
        db,
        receipt.id,
        `發票號碼 ${v.invoiceNumber} 已經存在,這張可能是重複上傳;請確認後刪除本筆`,
      );
    }
    throw err;
  }

  return { kind: "done", invoiceDate: v.invoiceDate, currency: v.currency };
}

/**
 * 暫時性錯誤的重試間隔。
 *
 * 整個辨識要在 function 的執行時間內跑完(相關頁面與路由的 maxDuration 是 300 秒):
 * 3 次呼叫 × 90 秒逾時 + 2 + 6 秒等待 = 最壞 278 秒。要調這裡,先算過這個數字。
 */
const RETRY_DELAYS_MS = [2_000, 6_000] as const;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * 辨識一張單據,含暫時性錯誤的重試;**一定會把結果寫回 DB,不丟例外**。
 *
 * 這是 `after()` 的進入點(見 lib/receipt-intake.ts):它在回應送出之後執行,
 * 沒有人會接例外,所以任何失敗都要落成 `recognition_status='failed'` 加一句
 * 人看得懂的原因 —— 否則單據會停在「辨識中」,要等逾時才看得出問題。
 */
export async function runRecognition(receiptId: string): Promise<JobOutcome> {
  const db = getDb();
  try {
    const deps = {
      db,
      uploads: getStores().uploads,
      recognizer: createRecognizer(),
      companyTaxId: env.COMPANY_TAX_ID,
      receiptId,
    };

    for (let attempt = 0; ; attempt += 1) {
      const outcome = await recognizeReceiptJob(deps);
      if (outcome.kind !== "transient") {
        // 先把當天的匯率查好存著,之後開明細與匯出頁不用等(查不到也不影響辨識結果)
        if (outcome.kind === "done") {
          await getUsdRates([{ date: outcome.invoiceDate, currency: outcome.currency }]).catch(
            () => undefined,
          );
        }
        if (outcome.kind === "failed") console.warn(`[辨識] ${receiptId} 失敗:${outcome.error}`);
        return outcome;
      }
      const delay = RETRY_DELAYS_MS[attempt];
      if (delay === undefined) {
        const error = `${outcome.error}(已重試 ${attempt} 次,可稍後按「重新辨識」)`;
        console.error(`[辨識] ${receiptId} 重試用盡:${outcome.error}`);
        await markRecognitionFailed(db, receiptId, error);
        return { kind: "failed", error };
      }
      await sleep(delay);
    }
  } catch (err) {
    // 非預期的例外(DB 約束、程式錯誤…)
    const error = `辨識時發生未預期錯誤:${(err as Error)?.message ?? "未知錯誤"}`;
    console.error(`[辨識] ${receiptId} ${error}`);
    try {
      await markRecognitionFailed(db, receiptId, error);
    } catch {
      // 連失敗都寫不回去(資料庫掛了):單據會在逾時後開放重新辨識
    }
    return { kind: "failed", error };
  }
}
