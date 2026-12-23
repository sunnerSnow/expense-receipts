/**
 * AI 辨識的步調:同時跑幾張、撞到限流等多久、還來不來得及再試一次。
 *
 * 一次上傳幾十張時,每張各自在自己的 function 裡辨識。不節制的話會同時打出去,
 * 超過供應商的每分鐘上限,一整批變成「辨識失敗」。這裡只有規則(純函式),
 * 排隊的查詢與等待在 apps 層。
 */

/** 同時最多辨識幾張;其餘依進入「辨識中」的先後排隊 */
const RECOGNITION_CONCURRENCY = 4;

/**
 * 一張單據從開始排隊到寫回結果,最多可以用多久。
 * function 的 maxDuration 是 300 秒,留一點給建單與寫回。**調整 maxDuration 時要跟著調。**
 */
const BUDGET_MS = 285_000;

/** 一次辨識最壞要多久:呼叫的逾時 90 秒(見 web 的 gemini.ts)加上讀影像 */
const ATTEMPT_MS = 95_000;

/** 限流是以分鐘計的,只等幾秒一定又撞到 */
const RATE_LIMIT_DELAYS_MS = [15_000, 30_000, 45_000] as const;
/** 其他暫時性錯誤(網路、供應商 5xx) */
const RETRY_DELAYS_MS = [2_000, 6_000] as const;

/** 已經過了 `elapsedMs`,現在開始辨識還來不來得及跑完 */
function hasTimeForAttempt(elapsedMs: number): boolean {
  return elapsedMs + ATTEMPT_MS <= BUDGET_MS;
}

/**
 * 排隊時的下一步:輪到了就開始,還沒就再等;再等下去會來不及跑完時放棄。
 * 放棄而不是硬送 —— 一批都等到最後才一起送,正好又撞上限流。
 *
 * @param ahead 排在前面、還沒辨識完的張數;這次沒查到時給 null,當作還沒輪到
 * @param pauseMs 要再等的話,會等多久
 */
export function nextQueueStep(
  ahead: number | null,
  elapsedMs: number,
  pauseMs: number,
): "start" | "wait" | "give_up" {
  if (ahead !== null && ahead < RECOGNITION_CONCURRENCY) return "start";
  return hasTimeForAttempt(elapsedMs + pauseMs) ? "wait" : "give_up";
}

/**
 * 暫時性錯誤之後要等多久再試;次數用完、或等完就來不及跑完時回 null。
 *
 * @param attempt 第幾次失敗,從 0 起算
 */
export function retryDelayMs(attempt: number, elapsedMs: number, isRateLimited: boolean): number | null {
  const delay = (isRateLimited ? RATE_LIMIT_DELAYS_MS : RETRY_DELAYS_MS)[attempt];
  return delay !== undefined && hasTimeForAttempt(elapsedMs + delay) ? delay : null;
}
