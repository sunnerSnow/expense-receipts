/**
 * 收件規則:什麼樣的照片可以收、存成什麼鍵值、手機送出後怎麼解讀回應。
 *
 * 放在 core 的理由:瀏覽器(上傳頁、離線佇列)與伺服器(發上傳網址、建單)
 * 要用同一套判斷 —— 同一張照片不該「前端說可以、後端說不行」。
 * 只有零依賴的 core 兩邊都能 import。見 ADR-0010。
 */

/** 單張影像上限。Gemini 的 inline 影像請求總量上限 20MB,base64 會膨脹約 1/3 */
export const CAPTURE_MAX_IMAGE_BYTES = 14 * 1024 * 1024;

/** 只收影像。HEIC/HEIF 是 iPhone 從相簿選檔時會遇到的格式 */
export const CAPTURE_IMAGE_TYPES: readonly string[] = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/heic",
  "image/heif",
];

/** 備註上限(字元數)。備註是「誰請客、哪個案子」這種一句話的事 */
export const CAPTURE_NOTE_MAX_LENGTH = 200;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 客戶端產生的冪等鍵必須是 UUID —— 它同時是影像鍵值與單據主鍵 */
export function isUploadId(id: string): boolean {
  return UUID_RE.test(id);
}

const EXT_BY_TYPE: Readonly<Record<string, string>> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/heic": "heic",
  "image/heif": "heif",
};

const TYPE_BY_EXT: Readonly<Record<string, string>> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  heic: "image/heic",
  heif: "image/heif",
};

/**
 * 影像存進儲存空間的鍵值:`<id>.<副檔名>`。
 *
 * 鍵值由 id 與 MIME 決定,**不接受客戶端指定路徑**。副檔名不只是裝飾:
 * 辨識時靠它決定送給 Gemini 的 mimeType(見 `imageMimeTypeOf`)。
 * 不認得的 MIME 一律當 jpg(與搬遷前的行為相同)。
 */
export function captureImageKey(id: string, mimeType: string): string {
  return `${id.toLowerCase()}.${EXT_BY_TYPE[mimeType] ?? "jpg"}`;
}

/** 從鍵值(或舊資料的路徑)的副檔名推回 MIME;不認得就當 JPEG */
export function imageMimeTypeOf(keyOrPath: string): string {
  const ext = keyOrPath.split(".").pop()?.toLowerCase() ?? "";
  return TYPE_BY_EXT[ext] ?? "image/jpeg";
}

export type CaptureCheck =
  | { ok: true }
  | { ok: false; status: 400 | 413 | 415; error: string };

/**
 * 發上傳網址前、以及建單前的檢查。
 *
 * 狀態碼有語意:客戶端看到 4xx 會把這一件標成失敗、讓使用者自己處理,
 * 因為照片本身有問題,重送幾次都一樣(見 `classifyUploadResponse`)。
 */
export function checkCaptureUpload(input: {
  id: string;
  mimeType: string;
  size: number;
}): CaptureCheck {
  if (!isUploadId(input.id)) return { ok: false, status: 400, error: "id 不是合法的 UUID" };
  if (!Number.isFinite(input.size) || input.size <= 0) {
    return { ok: false, status: 400, error: "沒有影像" };
  }
  if (input.size > CAPTURE_MAX_IMAGE_BYTES) {
    return {
      ok: false,
      status: 413,
      error: `影像太大(上限 ${CAPTURE_MAX_IMAGE_BYTES / 1024 / 1024}MB)`,
    };
  }
  if (!CAPTURE_IMAGE_TYPES.includes(input.mimeType)) {
    return { ok: false, status: 415, error: `不支援的影像格式:${input.mimeType || "(未知)"}` };
  }
  return { ok: true };
}

/** 備註正規化:去頭尾空白,空字串變 null;太長回 undefined 讓呼叫端拒收 */
export function normalizeCaptureNote(raw: string): string | null | undefined {
  const note = raw.trim();
  if (note.length > CAPTURE_NOTE_MAX_LENGTH) return undefined;
  return note === "" ? null : note;
}

/**
 * 手機送出一件之後,依 HTTP 狀態決定這一件怎麼處理:
 *
 * - `sent`:對方收下了(含「這個 id 已經收過」)→ 從手機佇列刪除
 * - `unauthorized`:沒登入 → 整輪停下,這時送什麼都一樣是 401
 * - `retry-later`:對方暫時收不了(5xx、限流、逾時)→ 整輪停下,**不算這張照片的錯**
 * - `rejected`:其他 4xx,照片本身有問題(格式、太大)→ 標成失敗讓使用者看到,
 *   繼續送下一件,不要讓一張壞照片卡住整條佇列
 */
export type UploadOutcome = "sent" | "unauthorized" | "retry-later" | "rejected";

export function classifyUploadResponse(status: number): UploadOutcome {
  if (status >= 200 && status < 300) return "sent";
  if (status === 401) return "unauthorized";
  if (status >= 500 || status === 408 || status === 429) return "retry-later";
  return "rejected";
}
