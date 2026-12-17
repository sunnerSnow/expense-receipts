import { classifyUploadResponse } from "@expense-receipts/core";
import { UploadError, uploadImage } from "./upload-client";

/**
 * 離線待送佇列(瀏覽器端,IndexedDB)。
 *
 * 為什麼是 IndexedDB 而不是 localStorage:要存的是照片(數 MB 的 Blob),
 * localStorage 只能放字串而且上限約 5MB,一張就爆。IndexedDB 可以直接存 Blob。
 *
 * 為什麼不用 Background Sync API:**iOS Safari 不支援**。使用者主力是 iPhone,
 * 所以改成「存檔當下、以及開啟 App 時,能送就送」—— 這在所有瀏覽器都成立。
 *
 * 用途(ADR-0010 之後):伺服器 24 小時在線,佇列服務的是**手機沒訊號**的時候
 * (飛機上、地下室)。**存檔一律先進佇列,送達才刪** —— 送到一半斷線照片也不會掉。
 */

const DB_NAME = "expense-receipts-offline";
const DB_VERSION = 1;
const STORE = "pending-uploads";

/** 單筆上傳的逾時:15MB 在慢速行動網路上也要送得完,但不能無限等 */
const UPLOAD_TIMEOUT_MS = 120_000;

/** 佇列裡的一筆待送單據 */
export interface PendingUpload {
  /** 存檔當下就產生的 UUID,補送時原樣帶給伺服器當冪等鍵 */
  id: string;
  blob: Blob;
  mimeType: string;
  note: string;
  /** 拍照/存檔時間(顯示用) */
  capturedAt: number;
  /** 補送失敗次數,連續失敗時顯示給使用者看 */
  attempts: number;
  /** 最後一次失敗原因 */
  lastError: string | null;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: "id" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("開不了 IndexedDB"));
  });
}

function tx<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const transaction = db.transaction(STORE, mode);
        const request = run(transaction.objectStore(STORE));
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error ?? new Error("IndexedDB 操作失敗"));
        transaction.oncomplete = () => db.close();
      }),
  );
}

/** 支不支援(私密瀏覽或舊瀏覽器可能沒有) */
export function isOfflineQueueSupported(): boolean {
  return typeof indexedDB !== "undefined";
}

/**
 * 伺服器連不連得到。
 *
 * **不要只看 `navigator.onLine`** —— 它回報的是「這台裝置有沒有網路介面」。
 * 連著飯店 Wi-Fi 但還沒過登入頁、訊號只剩一格什麼都送不出去,這些時候 onLine
 * 都是 true。onLine 為 false 時可以直接判定離線(省一次注定失敗的請求),
 * true 的時候還是要真的問一次伺服器。
 */
export async function isServerReachable(timeoutMs = 4000): Promise<boolean> {
  if (typeof navigator !== "undefined" && !navigator.onLine) return false;
  try {
    const res = await fetch("/api/ping", {
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });
    return res.ok;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// 佇列操作
// ---------------------------------------------------------------------------

export async function enqueue(item: {
  blob: Blob;
  mimeType: string;
  note: string;
}): Promise<PendingUpload> {
  const record: PendingUpload = {
    id: crypto.randomUUID(),
    blob: item.blob,
    mimeType: item.mimeType,
    note: item.note,
    capturedAt: Date.now(),
    attempts: 0,
    lastError: null,
  };
  await tx("readwrite", (store) => store.add(record));
  return record;
}

export async function listPending(): Promise<PendingUpload[]> {
  const all = await tx<PendingUpload[]>("readonly", (store) => store.getAll());
  return all.sort((a, b) => a.capturedAt - b.capturedAt);
}

export async function countPending(): Promise<number> {
  return tx<number>("readonly", (store) => store.count());
}

export async function remove(id: string): Promise<void> {
  await tx("readwrite", (store) => store.delete(id));
}

async function markFailed(item: PendingUpload, error: string): Promise<void> {
  await tx("readwrite", (store) =>
    store.put({ ...item, attempts: item.attempts + 1, lastError: error }),
  );
}

export interface FlushResult {
  sent: number;
  failed: number;
  /** 沒送成功時的第一個原因,給畫面顯示 */
  error: string | null;
}

const NOTHING: FlushResult = { sent: 0, failed: 0, error: null };

/**
 * 送出一件:照片直傳儲存空間 → 請伺服器建單。回傳 HTTP 狀態碼與錯誤訊息。
 *
 * 兩步都是冪等的:照片的位置由 id 決定(重送是覆寫同一處),建單以 id 當主鍵
 * (重送回 duplicate)。所以斷在任何一步,下次整件重來都不會多出一筆。
 */
async function send(item: PendingUpload): Promise<{ status: number; error: string | null }> {
  const signal = AbortSignal.timeout(UPLOAD_TIMEOUT_MS);

  try {
    const uploaded = await uploadImage(item.id, item.blob, item.mimeType, signal);
    // 這個 id 已經建過單據:上次其實成功了,只是回應沒回到手機
    if (uploaded.duplicate) return { status: 200, error: null };
  } catch (err) {
    if (err instanceof UploadError) return { status: err.status, error: err.message };
    throw err;
  }

  const response = await fetch("/api/receipts/offline", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: item.id, mimeType: item.mimeType, note: item.note }),
    signal,
  });
  if (response.ok) return { status: response.status, error: null };

  let error = `伺服器回應 ${response.status}`;
  try {
    const body = (await response.json()) as { error?: string };
    if (body?.error) error = body.error;
  } catch {
    // 回應不是 JSON 就沿用狀態碼訊息
  }
  return { status: response.status, error };
}

/**
 * 把佇列裡的單據依序送出去。連不到伺服器就什麼都不做(全部留在佇列)。
 *
 * 刻意**序列**而不是並行:每筆是幾 MB 的照片,行動網路上並行只會互相拖慢,
 * 而且更容易撞到 AI 辨識的每分鐘限流。
 *
 * 每一件的處理依 core 的 `classifyUploadResponse`:送達才刪;401 與暫時性失敗
 * 整輪停下;照片本身有問題的標成失敗、繼續送下一件。
 *
 * @param reachable 呼叫端已經探測過伺服器時把結果傳進來,省一次請求
 */
export async function flushQueue(reachable?: boolean): Promise<FlushResult> {
  if (!isOfflineQueueSupported()) return NOTHING;

  const items = await listPending();
  if (items.length === 0) return NOTHING;

  if (!(reachable ?? (await isServerReachable()))) return NOTHING;

  let sent = 0;
  let failed = 0;
  let firstError: string | null = null;

  for (const item of items) {
    let result: { status: number; error: string | null };
    try {
      result = await send(item);
    } catch (err) {
      // 網路不通或逾時:不算這筆的錯,整輪停下來等下次
      firstError ??= (err as Error)?.message ?? "連不到伺服器";
      failed += 1;
      break;
    }

    // status 0 = 根本沒連上,與 5xx 同樣是「晚點再試」
    const outcome = result.status === 0 ? "retry-later" : classifyUploadResponse(result.status);

    if (outcome === "sent") {
      await remove(item.id);
      sent += 1;
      continue;
    }

    if (outcome === "unauthorized") {
      firstError ??= "請先登入再送出";
      failed += 1;
      break;
    }

    const message = result.error ?? `伺服器回應 ${result.status}`;

    if (outcome === "retry-later") {
      // 對方暫時收不了:照片留著,下次再送
      firstError ??= message;
      failed += 1;
      break;
    }

    // rejected:照片本身的問題,重送幾次都一樣 —— 記錄下來讓使用者看到並手動刪除,
    // 不要無聲卡住整條佇列
    await markFailed(item, message);
    failed += 1;
    firstError ??= message;
  }

  return { sent, failed, error: firstError };
}
