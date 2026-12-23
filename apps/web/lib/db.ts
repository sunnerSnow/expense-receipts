import "server-only";
import { createDb, type Db } from "@expense-receipts/db";
import { env } from "./env";

// 單例:同一個實例內共用一個連線池
let _db: Db | undefined;

export function getDb(): Db {
  // 5 = 一頁裡並行的查詢數(再多也不會更快)。serverless 上實例會橫向長出很多個,每個池開小一點,資料庫的連線數才不會被吃光。
  // 部署到 Neon 時 DATABASE_URL 要用帶 -pooler 的連線字串(見 docs/operations.md)
  if (!_db) _db = createDb(env.DATABASE_URL, { max: 5 });
  return _db;
}
