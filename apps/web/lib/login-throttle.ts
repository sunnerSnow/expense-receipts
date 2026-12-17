import "server-only";

import { headers } from "next/headers";
import { and, eq, gt, lt, ne } from "drizzle-orm";
import { loginAttempts } from "@expense-receipts/db";
import {
  LOGIN_THROTTLE_WINDOW_MS,
  assessLoginThrottle,
  type LoginThrottle,
} from "@expense-receipts/core";
import { getDb } from "./db";

/**
 * 登入次數限制的資料存取(判斷規則在 core 的 `assessLoginThrottle`)。
 *
 * 存資料庫而不是記憶體:serverless 的每個實例各有各的記憶體(ADR-0010)。
 */

/** 嘗試紀錄留多久。只要比時間窗長就夠,多留一點方便事後查 */
const RETAIN_MS = 24 * 60 * 60 * 1000;

/**
 * 來源 IP。
 *
 * `x-forwarded-for` 的第一段:部署在 Vercel 時這個標頭由平台覆寫,客戶端偽造
 * 不了。本機開發或自架在沒有反向代理時取不到 —— 回 null,只剩 email 這個維度。
 */
export async function clientIp(): Promise<string | null> {
  const forwarded = (await headers()).get("x-forwarded-for");
  const first = forwarded?.split(",")[0]?.trim();
  return first ? first.slice(0, 64) : null;
}

/** email 是使用者輸入,截斷以免有人拿超長字串灌資料庫;查詢與寫入用同一個值 */
const emailKey = (email: string) => email.slice(0, 320);

/**
 * 登記一次登入嘗試,並回答這次可不可以進行。**在比對密碼之前呼叫**。
 *
 * 順序是「先寫入、再計數」,不是「先查、失敗了才記」。後者在並行請求下擋不住:
 * 同時送出的一大批請求會在任何一筆失敗被記下來之前全部通過檢查,次數上限
 * 形同虛設。先寫入的話,每個請求計數時都看得到比它早寫入的嘗試,同一個時間窗
 * 內能走到比對密碼那一步的請求數不會超過上限。
 *
 * 所以這張表記的是「嘗試」而不只是失敗:
 * - 放行的嘗試留著 —— 密碼錯了它就是一次失敗;登入成功時由 `clearLoginAttempts` 清掉
 * - 被擋下的嘗試當場刪掉,不然一直重試只會讓鎖定時間越拖越長
 *
 * **不論這個 email 有沒有帳號都要記**(鐵律 9):只記存在的帳號,「會不會被擋」
 * 就變成探測帳號存在與否的管道。
 */
export async function beginLoginAttempt(email: string, ip: string | null): Promise<LoginThrottle> {
  const db = getDb();
  const key = emailKey(email);

  const inserted = await db
    .insert(loginAttempts)
    .values({ email: key, ip })
    .returning({ id: loginAttempts.id });
  const own = inserted[0];
  if (!own) throw new Error("登入嘗試寫入失敗");

  const now = new Date();
  const since = new Date(now.getTime() - LOGIN_THROTTLE_WINDOW_MS);

  // 比這一筆早的嘗試(不含自己)
  const [byEmail, byIp] = await Promise.all([
    db
      .select({ at: loginAttempts.attemptedAt })
      .from(loginAttempts)
      .where(
        and(
          eq(loginAttempts.email, key),
          gt(loginAttempts.attemptedAt, since),
          ne(loginAttempts.id, own.id),
        ),
      ),
    ip === null
      ? Promise.resolve([])
      : db
          .select({ at: loginAttempts.attemptedAt })
          .from(loginAttempts)
          .where(
            and(
              eq(loginAttempts.ip, ip),
              gt(loginAttempts.attemptedAt, since),
              ne(loginAttempts.id, own.id),
            ),
          ),
  ]);

  const throttle = assessLoginThrottle({
    emailFailures: byEmail.map((r) => r.at),
    ipFailures: byIp.map((r) => r.at),
    now,
  });

  if (!throttle.allowed) {
    await db.delete(loginAttempts).where(eq(loginAttempts.id, own.id));
  }

  // 順手清掉過期紀錄:沒有背景程序可以定期清
  await db
    .delete(loginAttempts)
    .where(lt(loginAttempts.attemptedAt, new Date(Date.now() - RETAIN_MS)));

  return throttle;
}

/**
 * 登入成功:清掉這個 email 的嘗試紀錄(含這一次)。
 * 同一個 IP 用其他 email 留下的不清 —— 一個成功不代表其他嘗試是善意的。
 */
export async function clearLoginAttempts(email: string): Promise<void> {
  await getDb().delete(loginAttempts).where(eq(loginAttempts.email, emailKey(email)));
}
