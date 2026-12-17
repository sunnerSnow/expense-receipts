/**
 * 「辨識中」孤兒單據的判定。
 *
 * 為什麼需要:AI 辨識在 web 的 function 裡、回應送出之後執行(ADR-0010)。
 * 平台可能在辨識寫回資料庫之前就把 function 中止(逾時、部署切換、平台故障),
 * 這時單據的 `recognition_status` 會停在 `queued`:畫面永遠顯示「辨識中」,
 * 沒有錯誤訊息,使用者也點不了「重新辨識」。
 *
 * 系統沒有常駐程序可以掃描救援,所以改成:掛在辨識中超過門檻就視為孤兒,
 * 開放使用者重新辨識。這裡只做判斷(純函式)。
 */

/**
 * 判定門檻:6 分鐘。
 *
 * 一次辨識含重試最長約 5 分鐘(function 的 maxDuration 是 300 秒,時間到平台就會
 * 中止它)。門檻要比這個長,確保還在執行的辨識不會被誤判 —— 誤判的代價是同一張
 * 單據被辨識兩次。**調整 maxDuration 時這裡要跟著調。**
 */
export const RECOGNITION_STALE_AFTER_MS = 6 * 60 * 1000;

/**
 * 這筆掛在辨識中的單據是不是孤兒(可以重新辨識了)。
 *
 * @param queuedAt 單據進入 queued 的時間(派工時會更新 `updated_at`)
 */
export function isRecognitionStale(
  queuedAt: Date,
  now: Date,
  staleAfterMs: number = RECOGNITION_STALE_AFTER_MS,
): boolean {
  const threshold =
    Number.isFinite(staleAfterMs) && staleAfterMs >= 0 ? staleAfterMs : RECOGNITION_STALE_AFTER_MS;
  const at = queuedAt.getTime();
  // 時間壞掉時判定為孤兒:重新辨識一次的代價,遠小於單據永遠卡在「辨識中」
  if (Number.isNaN(at)) return true;
  return now.getTime() - at >= threshold;
}
