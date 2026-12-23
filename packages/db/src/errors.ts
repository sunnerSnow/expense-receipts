/** PostgreSQL unique_violation */
const PG_UNIQUE_VIOLATION = "23505";

/**
 * 是不是撞到唯一索引。
 *
 * 要沿著 cause 鏈找:Drizzle 會把 pg 的原始錯誤包一層(`DrizzleQueryError.cause`),
 * 只看 `err.code` 抓不到 —— 使用者會看到一句看不懂的資料庫錯誤,而不是
 * 「這張可能重複上傳了」。
 */
export function isUniqueViolation(err: unknown): boolean {
  let cursor: unknown = err;
  for (let depth = 0; depth < 5 && cursor !== null && typeof cursor === "object"; depth += 1) {
    const code = (cursor as { code?: unknown }).code;
    if (typeof code === "string") return code === PG_UNIQUE_VIOLATION;
    cursor = (cursor as { cause?: unknown }).cause;
  }
  return false;
}
