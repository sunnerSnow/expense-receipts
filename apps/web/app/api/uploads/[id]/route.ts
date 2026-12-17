import { captureImageKey, checkCaptureUpload } from "@expense-receipts/core";
import { getCurrentUser } from "@/lib/auth";
import { receiptExists } from "@/lib/receipt-intake";
import { getStores } from "@/lib/storage";

/**
 * 本機磁碟模式的上傳端點(開發、docker compose 自架)。
 *
 * 雲端部署用 R2 時手機直接傳到 R2,這個端點**不存在**(回 404)——
 * 它要把整張照片收進 function,正是直傳要避開的事(ADR-0010)。
 */
export async function PUT(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const uploads = getStores().uploads;
  if (uploads.kind !== "local") return new Response("not found", { status: 404 });

  const user = await getCurrentUser();
  if (!user) return new Response("unauthorized", { status: 401 });

  const { id } = await params;
  const mimeType = new URL(req.url).searchParams.get("type") ?? "";

  // 先看標頭擋掉明顯過大的請求,不必把本文讀進記憶體才知道
  const declared = Number(req.headers.get("content-length") ?? Number.NaN);
  if (Number.isFinite(declared)) {
    const early = checkCaptureUpload({ id, mimeType, size: declared });
    if (!early.ok) return new Response(early.error, { status: early.status });
  }

  const bytes = new Uint8Array(await req.arrayBuffer());
  const check = checkCaptureUpload({ id, mimeType, size: bytes.byteLength });
  if (!check.ok) return new Response(check.error, { status: check.status });

  // 已經建過單據的 id 不可覆寫:影像是憑證(鐵律 6)
  if (await receiptExists(id)) return new Response("這個 id 已經建過單據", { status: 409 });

  /*
    只新建、不覆寫:單據被刪除後影像仍然保留,只看「有沒有單據」擋不住
    「刪單再重傳」把留下來的憑證蓋掉。回 412,與 R2 對條件式寫入的回應一致,
    客戶端當成「已經傳過了」。
  */
  const created = await uploads.putNew(captureImageKey(id, mimeType), bytes, {
    contentType: mimeType,
  });
  if (!created) return new Response("這個 id 已經有影像", { status: 412 });
  return new Response(null, { status: 204 });
}
