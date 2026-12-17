"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { users } from "@expense-receipts/db";
import { burnPasswordTime, verifyPassword } from "@expense-receipts/auth";
import { getDb } from "@/lib/db";
import { signSession } from "@/lib/session";
import { SESSION_COOKIE } from "@/lib/auth";
import {
  beginLoginAttempt,
  clearLoginAttempts,
  clientIp,
} from "@/lib/login-throttle";

const MAX_AGE_SEC = 30 * 24 * 60 * 60;

/**
 * 登入失敗一律回同一句話。
 *
 * 不分辨「email 不存在」與「密碼錯誤」:分開講等於提供列舉帳號的管道。
 * 同理,帳號不存在時也要跑一次假雜湊比對(burnPasswordTime),
 * 否則回應時間本身就會洩漏帳號存在與否。
 */
const GENERIC_ERROR = "email 或密碼不正確";

export type LoginState = { error?: string };

export async function login(_prev: LoginState, formData: FormData): Promise<LoginState> {
  const email = String(formData.get("email") ?? "").trim().toLowerCase();
  const password = String(formData.get("password") ?? "");

  if (email === "" || password === "") return { error: "請輸入 email 與密碼" };

  /*
    登入次數限制(ADR-0010:登入頁在公網上)。**在比對密碼之前**登記並檢查 ——
    被擋下時連密碼都不比對,否則限制形同虛設。
    這一步已經把這次嘗試記下來了(先寫入再計數,並行請求才擋得住),
    所以下面各個失敗分支不用再記;登入成功時清掉。
    訊息只講「試太多次」,不因帳號存不存在而不同(鐵律 9)。
  */
  const ip = await clientIp();
  const throttle = await beginLoginAttempt(email, ip);
  if (!throttle.allowed) {
    const minutes = Math.max(1, Math.ceil(throttle.retryAfterMs / 60_000));
    return { error: `登入失敗太多次,請 ${minutes} 分鐘後再試` };
  }

  const rows = await getDb()
    .select({ id: users.id, passwordHash: users.passwordHash })
    .from(users)
    .where(eq(users.email, email))
    .limit(1);

  const user = rows[0];

  if (!user) {
    // 帳號不存在也算一次失敗(上面已登記):只記存在的帳號,會不會被擋就成了探測帳號的管道
    await burnPasswordTime(password);
    return { error: GENERIC_ERROR };
  }

  if (user.passwordHash === null) {
    await burnPasswordTime(password);
    // 登入頁在公網上(ADR-0010):「還沒設定密碼」等於告訴對方這個帳號存在,
    // 所以不另外講(鐵律 9)。管理者從 /users 看得到誰還沒設密碼
    return { error: GENERIC_ERROR };
  }

  if (!(await verifyPassword(password, user.passwordHash))) {
    return { error: GENERIC_ERROR };
  }

  await clearLoginAttempts(email);

  const jar = await cookies();
  jar.set(SESSION_COOKIE, signSession(user.id), {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: MAX_AGE_SEC,
    secure: process.env.NODE_ENV === "production",
  });

  redirect("/receipts");
}

export async function logout(): Promise<void> {
  const jar = await cookies();
  jar.delete(SESSION_COOKIE);
  redirect("/login");
}
