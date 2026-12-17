/**
 * 登入次數限制的判斷(純函式)。
 *
 * 為什麼需要:系統搬上雲端後登入頁在公網上(ADR-0010),不再有 Tailscale
 * 擋在外面。沒有限制的話,密碼可以被無限次猜測。
 *
 * 兩個維度都要擋:
 * - **同一個 email**:擋「對著一個帳號猜密碼」。換 IP 也沒用
 * - **同一個 IP**:擋「拿一個密碼試很多帳號」。門檻較高,因為同一個網路出口
 *   (公司、家裡)可能有好幾個人
 *
 * 只做判斷;失敗紀錄的讀寫在 apps 層。
 */

/** 計算失敗次數的時間窗 */
export const LOGIN_THROTTLE_WINDOW_MS = 15 * 60 * 1000;
/** 同一個 email 在時間窗內最多失敗幾次 */
export const LOGIN_MAX_FAILURES_PER_EMAIL = 5;
/** 同一個 IP 在時間窗內最多失敗幾次 */
export const LOGIN_MAX_FAILURES_PER_IP = 20;

export type LoginThrottle =
  | { allowed: true }
  /** retryAfterMs:最早的那次失敗滑出時間窗還要多久 */
  | { allowed: false; retryAfterMs: number };

function check(failedAt: readonly Date[], max: number, nowMs: number): number | null {
  const cutoff = nowMs - LOGIN_THROTTLE_WINDOW_MS;
  const recent = failedAt
    .map((d) => d.getTime())
    // 未來的時間(時鐘不同步)一律當成現在,不讓它永遠留在窗內
    .map((t) => (Number.isNaN(t) ? nowMs : Math.min(t, nowMs)))
    .filter((t) => t > cutoff)
    .sort((a, b) => a - b);
  if (recent.length < max) return null;
  // 要等到「倒數第 max 筆」滑出時間窗,窗內才會少於 max 筆
  const blocking = recent[recent.length - max] as number;
  return Math.max(1, blocking + LOGIN_THROTTLE_WINDOW_MS - nowMs);
}

/**
 * 這次登入嘗試可不可以進行。
 *
 * **在驗證密碼之前呼叫**:被擋下時連密碼都不比對,否則限制形同虛設。
 * 回應訊息不得因帳號存不存在而不同(鐵律 9)—— 這個函式不知道帳號存不存在,
 * 呼叫端對不存在的 email 也要照樣記錄失敗。
 */
export function assessLoginThrottle(input: {
  /** 這個 email 的失敗時間(可以只給時間窗內的) */
  emailFailures: readonly Date[];
  /** 這個 IP 的失敗時間;取不到 IP 時給空陣列 */
  ipFailures: readonly Date[];
  now: Date;
}): LoginThrottle {
  const nowMs = input.now.getTime();
  const waits = [
    check(input.emailFailures, LOGIN_MAX_FAILURES_PER_EMAIL, nowMs),
    check(input.ipFailures, LOGIN_MAX_FAILURES_PER_IP, nowMs),
  ].filter((w): w is number => w !== null);
  if (waits.length === 0) return { allowed: true };
  return { allowed: false, retryAfterMs: Math.max(...waits) };
}
