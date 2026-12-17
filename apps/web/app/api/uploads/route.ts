import { captureImageKey, checkCaptureUpload } from "@expense-receipts/core";
import { getCurrentUser } from "@/lib/auth";
import { receiptExists } from "@/lib/receipt-intake";
import { getStores } from "@/lib/storage";

/**
 * 發上傳目的地:手機把照片直接送到儲存空間,不經過這台伺服器(ADR-0010)。
 *
 * 為什麼要繞這一圈:平台對 function 的請求本文有大小上限(約 4.5MB),
 * 而手機照片常常超過;照片又是報帳憑證,不能為了塞進上限而縮圖。
 *
 * 回傳的目的地有兩種,客戶端不需要分辨,照著 `PUT` 就好:
 * - R2:限時的 presigned 網址
 * - 本機磁碟(開發、自架):本站的 `/api/uploads/:id`
 *
 * 影像鍵值由這裡用 id 與 MIME 決定,客戶端不能指定路徑。
 *
 * 憑證不可覆寫(鐵律 6),靠三層擋:
 * 1. 已經建過單據的 id 不發目的地
 * 2. 儲存空間裡已經有這個鍵值的檔案也不發 —— 單據被刪除後影像仍然保留,
 *    只看「有沒有單據」的話,刪單再重傳就能把留下來的憑證蓋掉
 * 3. 發出去的目的地本身只能新建(見 `FileStore.presignPut`):網址在效期內可以
 *    重複使用,前兩層都只在「發的當下」檢查,擋不住建單之後的第二次 PUT
 */

/** presigned 網址的效期。慢速行動網路上傳 14MB 也夠,又不至於外流後長期有效 */
const UPLOAD_URL_TTL_SEC = 5 * 60;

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

  let body: { id?: unknown; mimeType?: unknown; size?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return json({ error: "請求格式不正確" }, 400);
  }

  const id = typeof body.id === "string" ? body.id : "";
  const mimeType = typeof body.mimeType === "string" ? body.mimeType : "";
  const size = typeof body.size === "number" ? body.size : Number.NaN;

  const check = checkCaptureUpload({ id, mimeType, size });
  if (!check.ok) return json({ error: check.error }, check.status);

  /*
    已經建過單據的 id 不再發上傳網址:影像是憑證,不能讓人事後覆寫(鐵律 6)。
    回 200 + duplicate 而不是錯誤 —— 離線佇列重送時會走到這裡(伺服器已經收下,
    但回應沒回到手機),客戶端看到 duplicate 就知道這一件可以安心移除了。
  */
  if (await receiptExists(id)) return json({ duplicate: true }, 200);

  const key = captureImageKey(id, mimeType);
  const uploads = getStores().uploads;

  /*
    影像已經在儲存空間了(上次傳完、但建單那一步沒成功):不用也不能再傳,
    請客戶端直接去建單。大小對不上代表這個 id 底下是另一張照片 —— 不能覆寫,
    也不能拿別張照片來建單,只能請使用者重新選檔(會換一個新的 id)。
  */
  const existingSize = await uploads.size(key);
  if (existingSize !== null) {
    if (existingSize !== size) {
      return json({ error: "這個編號已經有另一張照片,請重新選一次照片" }, 409);
    }
    return json({ duplicate: false, uploaded: true }, 200);
  }

  const presigned = await uploads.presignPut(key, UPLOAD_URL_TTL_SEC);

  return json(
    {
      duplicate: false,
      upload: {
        url: presigned?.url ?? `/api/uploads/${id}?type=${encodeURIComponent(mimeType)}`,
        method: "PUT",
        headers: { "content-type": mimeType, ...presigned?.headers },
      },
    },
    200,
  );
}
