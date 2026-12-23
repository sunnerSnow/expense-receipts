import { eq } from "drizzle-orm";
import { receipts } from "@expense-receipts/db";
import { imageMimeTypeOf, isUploadId } from "@expense-receipts/core";
import { getDb } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { getStores } from "@/lib/storage";

/** 轉址用的限時網址效期:夠瀏覽器把圖抓完,外流也很快失效 */
const IMAGE_URL_TTL_SEC = 60;

/**
 * 憑證影像不公開,經此 route 驗證登入後才給:
 * - R2:轉址到限時的 presigned 網址(影像不經過 function,不受回應大小上限限制)
 * - 本機磁碟:直接回傳位元組
 */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const user = await getCurrentUser();
  if (!user) return new Response("unauthorized", { status: 401 });

  const { id } = await params;
  if (!isUploadId(id)) return new Response("not found", { status: 404 });
  const rows = await getDb()
    .select({ imagePath: receipts.imagePath })
    .from(receipts)
    .where(eq(receipts.id, id))
    .limit(1);

  const imagePath = rows[0]?.imagePath;
  if (!imagePath) return new Response("not found", { status: 404 });

  // DB 裡可能是相對鍵值(新)或某台機器上的絕對路徑(舊),儲存層會正規化並擋掉
  // 路徑逃逸(見 ADR-0007)
  const uploads = getStores().uploads;

  const signed = await uploads.presignGet(imagePath, IMAGE_URL_TTL_SEC);
  if (signed !== null) {
    return new Response(null, {
      status: 302,
      // 轉址本身不可快取:網址一分鐘就失效,快取住會變成破圖
      headers: { location: signed, "cache-control": "private, no-store" },
    });
  }

  const bytes = await uploads.get(imagePath);
  if (bytes === null) return new Response("not found", { status: 404 });

  return new Response(bytes as Uint8Array<ArrayBuffer>, {
    headers: {
      "content-type": imageMimeTypeOf(imagePath),
      "cache-control": "private, max-age=3600",
    },
  });
}
