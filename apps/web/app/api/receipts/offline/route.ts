import { checkCaptureUpload, normalizeCaptureNote, parseEInvoiceQr } from "@expense-receipts/core";
import { IntakeRejectedError } from "@expense-receipts/intake";
import { getCurrentUser } from "@/lib/auth";
import { createAiReceiptRecord, createQrReceiptRecord, receiptExists } from "@/lib/receipt-intake";

/**
 * 離線佇列與批次上傳共用的建單端點。照片已經由手機直傳到儲存空間(見 /api/uploads),
 * 這裡只收 id 與備註。
 *
 * 為什麼是 route handler 而不是沿用上傳頁的 server action:補送是程式在背景跑的,
 * 需要明確的 JSON 結果與冪等保證,而 server action 成功時會 `redirect()`。
 * 真正建立單據的邏輯兩邊共用 `createAiReceiptRecord`,不會走鐘。
 *
 * 批次上傳在瀏覽器掃到電子發票時會多帶 `qr`(條碼原文),由這裡重新解析 ——
 * 不收客戶端解好的欄位。解不出來就照樣交給 AI。
 *
 * **冪等**:`id` 由客戶端在離線存檔當下產生,補送時原樣帶上來。網路斷在
 * 「伺服器已寫入、回應沒回到手機」這個縫隙時,客戶端會重送 —— 這時 id 已存在,
 * 回 `duplicate` 讓客戶端安心把它從佇列移除,不會變成兩筆單據。
 */

// 建單後接著在同一次執行裡跑 AI 辨識(after),含排隊與重試最多 285 秒(見 core 的 recognition-pacing)
export const maxDuration = 300;

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

export async function POST(req: Request): Promise<Response> {
  const user = await getCurrentUser();
  // 沒登入回 401 而不是導向 /login:呼叫端是 fetch,拿到登入頁的 HTML 只會更混亂
  if (!user) return json({ error: "unauthorized" }, 401);

  let body: { id?: unknown; mimeType?: unknown; note?: unknown; qr?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return json({ error: "請求格式不正確" }, 400);
  }

  const id = typeof body.id === "string" ? body.id : "";
  const mimeType = typeof body.mimeType === "string" ? body.mimeType : "";
  // 大小在建單時向儲存空間查實際值,這裡只驗 id 與格式
  const check = checkCaptureUpload({ id, mimeType, size: 1 });
  if (!check.ok) return json({ error: check.error }, check.status);

  const note = normalizeCaptureNote(typeof body.note === "string" ? body.note : "");
  if (note === undefined) return json({ error: "備註太長" }, 400);

  // 電子發票左條碼不到幾百個字,太長的不是條碼
  const invoice =
    typeof body.qr === "string" && body.qr.length <= 2000 ? parseEInvoiceQr(body.qr) : null;

  // 冪等:同一個 id 重送不會變成兩筆
  if (await receiptExists(id)) return json({ ok: true, id, duplicate: true }, 200);

  try {
    if (invoice) {
      await createQrReceiptRecord({ id, uploaderId: user.id, mimeType, note, invoice });
    } else {
      await createAiReceiptRecord({
        id,
        uploaderId: user.id,
        mimeType,
        categoryId: null, // 這裡不選分類,由 AI 建議、之後核對
        note,
      });
    }
  } catch (err) {
    if (err instanceof IntakeRejectedError) return json({ error: err.message }, err.status);
    // 兩個請求同時補送同一筆時,existence 檢查可能都沒攔到 —— 主鍵會擋下來
    if (await receiptExists(id)) return json({ ok: true, id, duplicate: true }, 200);
    console.error(`[建單] ${id} 失敗:${(err as Error)?.message ?? "未知錯誤"}`);
    return json({ error: "建立失敗,請稍後再試" }, 500);
  }

  return json({ ok: true, id, duplicate: false }, 201);
}
