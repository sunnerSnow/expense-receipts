/**
 * 瀏覽器端:把一張照片直接送到儲存空間(ADR-0010)。
 *
 * 兩步:先向本站要上傳目的地(`POST /api/uploads`),再把照片 `PUT` 過去。
 * 目的地可能是 R2 的限時網址,也可能是本站的端點(本機磁碟模式)——
 * 這裡不分辨,照伺服器給的網址與標頭送就好。
 *
 * 上傳頁與離線佇列共用這一份。
 */

/** 上傳失敗;`status` 是 HTTP 狀態碼(0 = 根本沒連上),交給 core 的 `classifyUploadResponse` 判讀 */
export class UploadError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "UploadError";
  }
}

interface UploadTicket {
  duplicate: boolean;
  /** 影像已經在儲存空間(上次傳完但建單沒成功):不用再傳,直接建單 */
  uploaded?: boolean;
  upload?: { url: string; method: string; headers: Record<string, string> };
}

async function readError(response: Response): Promise<string> {
  try {
    const text = await response.text();
    try {
      const body = JSON.parse(text) as { error?: string };
      if (body?.error) return body.error;
    } catch {
      // 不是 JSON:本機上傳端點回的是純文字;R2 回的是 XML(不給使用者看)
      if (text !== "" && text.length <= 200 && !text.trimStart().startsWith("<")) return text;
    }
  } catch {
    // 讀不到本文就沿用狀態碼訊息
  }
  return `伺服器回應 ${response.status}`;
}

/**
 * 上傳一張照片。
 *
 * @param id 客戶端產生的 UUID。同一張照片重試要用同一個 id —— 影像鍵值由它決定。
 *           儲存空間只收第一次(憑證不可覆寫),重送不會多出一份、也不會蓋掉原本的
 * @returns `duplicate: true` 代表這個 id 已經建過單據(上次其實成功了,只是回應
 *          沒回來),照片不用再送
 * @throws UploadError
 */
export async function uploadImage(
  id: string,
  blob: Blob,
  mimeType: string,
  signal?: AbortSignal,
): Promise<{ duplicate: boolean }> {
  let ticketRes: Response;
  try {
    ticketRes = await fetch("/api/uploads", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id, mimeType, size: blob.size }),
      cache: "no-store",
      signal,
    });
  } catch (err) {
    throw new UploadError((err as Error)?.message ?? "連不到伺服器", 0);
  }
  if (!ticketRes.ok) throw new UploadError(await readError(ticketRes), ticketRes.status);

  const ticket = (await ticketRes.json()) as UploadTicket;
  if (ticket.duplicate) return { duplicate: true };
  if (ticket.uploaded) return { duplicate: false };
  if (!ticket.upload) throw new UploadError("伺服器沒有給上傳目的地", 500);

  let putRes: Response;
  try {
    putRes = await fetch(ticket.upload.url, {
      method: ticket.upload.method,
      headers: ticket.upload.headers,
      body: blob,
      signal,
    });
  } catch (err) {
    throw new UploadError((err as Error)?.message ?? "照片傳不出去", 0);
  }
  /*
    412 = 這個位置已經有檔案(上傳目的地只能新建):另一次嘗試先傳完了。
    照片已經在那裡,當成成功 —— 建單時伺服器還會再確認一次影像的存在與大小。
  */
  if (putRes.status === 412) return { duplicate: false };
  if (!putRes.ok) {
    /*
      儲存空間回的 403 是限時網址的問題(過期、簽章),不是「沒登入」——
      轉成 503 讓呼叫端當成「晚點再試」,下次會拿到新的網址。
    */
    const status = putRes.status === 401 || putRes.status === 403 ? 503 : putRes.status;
    throw new UploadError(await readError(putRes), status);
  }
  return { duplicate: false };
}
