import type { QrDecodeResponse } from "./qr-worker";

/**
 * 解碼時把長邊縮到這個尺寸。
 *
 * 為什麼一定要縮:手機照片是 4000×3000 ≈ 1200 萬像素,jsQR 是**同步**運算,
 * 直接掃原圖會鎖死主執行緒好幾十秒 —— 畫面看起來就是完全凍住。
 * QR 偵測需要的是每個模組 2~3 像素,不是整張高解析度。
 *
 * 兩段式:先用 1600(快),沒找到再用 2600 試一次(電子發票的 QR 在整張照片裡
 * 佔比很小,縮太多可能讀不到)。
 */
const DECODE_EDGES = [1600, 2600] as const;

/** 解碼逾時上限:超過就放棄走 AI 辨識,不讓使用者卡在灰掉的按鈕前 */
const DECODE_TIMEOUT_MS = 8000;

/** 把 bitmap 縮到指定長邊,取出 RGBA 像素(原生實作,主執行緒跑很快) */
function extractPixels(
  bitmap: ImageBitmap,
  maxEdge: number,
): { buffer: ArrayBuffer; width: number; height: number } | null {
  const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(bitmap, 0, 0, width, height);

  const { data } = ctx.getImageData(0, 0, width, height);
  return { buffer: data.buffer as ArrayBuffer, width, height };
}

/** 把一份像素丟給 worker 解碼 */
function decodeInWorker(
  worker: Worker,
  payload: { buffer: ArrayBuffer; width: number; height: number },
): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const onMessage = (event: MessageEvent<QrDecodeResponse>) => {
      cleanup();
      if ("error" in event.data) reject(new Error(event.data.error));
      else resolve(event.data.text);
    };
    const onError = (event: ErrorEvent) => {
      cleanup();
      reject(new Error(event.message || "worker 錯誤"));
    };
    function cleanup() {
      worker.removeEventListener("message", onMessage);
      worker.removeEventListener("error", onError);
    }
    worker.addEventListener("message", onMessage);
    worker.addEventListener("error", onError);
    // transfer:像素陣列直接移交,不複製
    worker.postMessage(payload, [payload.buffer]);
  });
}

/**
 * 在瀏覽器解碼影像上的 QR。目前一次只取找到的第一顆條碼:
 * 若是電子發票左條碼(含所有帳務關鍵欄位)即採用;右條碼(接續品項)暫不處理。
 *
 * 先掃縮小版(快),沒找到再掃大一級 —— 電子發票的 QR 在整張照片裡佔比很小,
 * 縮太多可能讀不到。因為跑在 worker 裡,多掃一輪不會讓畫面卡住。
 */
async function decodeQr(worker: Worker, file: File): Promise<string | null> {
  const bitmap = await createImageBitmap(file);
  try {
    for (const edge of DECODE_EDGES) {
      const payload = extractPixels(bitmap, edge);
      if (!payload) return null;
      const found = await decodeInWorker(worker, payload);
      if (found) return found;
      // 原圖比這一級還小,再放大掃一次沒有意義
      if (Math.max(bitmap.width, bitmap.height) <= edge) break;
    }
    return null;
  } finally {
    bitmap.close?.();
  }
}

/**
 * 讀出照片上的條碼;沒有條碼、讀不了、逾時都回 null,交給 AI 辨識 ——
 * 卡住不動比辨識失敗更難處理。
 *
 * 每張照片各開一個 worker,做完就關:共用的話,逾時那一張晚到的結果會被下一張
 * 收走,發票資料就配錯照片了。
 */
export async function readQr(file: File): Promise<string | null> {
  let worker: Worker;
  try {
    worker = new Worker(new URL("./qr-worker.ts", import.meta.url));
  } catch {
    // 舊瀏覽器或被政策擋掉:不在主執行緒硬掃(那會凍住畫面)
    return null;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), DECODE_TIMEOUT_MS);
  });
  try {
    return await Promise.race([decodeQr(worker, file).catch(() => null), timeout]);
  } finally {
    clearTimeout(timer);
    worker.terminate();
  }
}
