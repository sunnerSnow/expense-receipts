import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./schema/index";

export * from "./schema/index";
export { isUniqueViolation } from "./errors";

/**
 * @param options.max 連線池上限。serverless 上每個實例各有一個池,實例一多就會把
 *                    資料庫的連線數吃光 —— 部署在 Vercel 時給小一點(見 ADR-0010)
 */
export function createDb(connectionString: string, options: { max?: number } = {}) {
  const pool = new pg.Pool({ connectionString, max: options.max });
  return drizzle(pool, { schema });
}

export type Db = ReturnType<typeof createDb>;
