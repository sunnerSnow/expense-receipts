/**
 * 把本機 `uploads/` 與 `exports/` 的既有檔案搬上 R2(搬遷時跑一次,ADR-0010)。
 *
 *   pnpm storage:push            # 實際上傳
 *   pnpm storage:push --dry-run  # 只列出會上傳什麼
 *
 * 可以重跑:R2 上已經有、大小也相同的檔案會跳過。**只增不刪** —— 不會刪 R2 上
 * 的任何東西,也不會動本機檔案(鐵律 6)。
 */

import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { parseEnv, resolveFromRepoRoot, z } from "@expense-receipts/config";
import { imageMimeTypeOf } from "@expense-receipts/core";
import { attachmentDisposition, createR2Store, type FileStore } from "../index";

const env = parseEnv(
  z.object({
    UPLOAD_DIR: z.string().min(1),
    EXPORT_DIR: z.string().min(1),
    R2_ACCOUNT_ID: z.string().min(1, "搬上 R2 需要 R2_ACCOUNT_ID"),
    R2_ACCESS_KEY_ID: z.string().min(1, "搬上 R2 需要 R2_ACCESS_KEY_ID"),
    R2_SECRET_ACCESS_KEY: z.string().min(1, "搬上 R2 需要 R2_SECRET_ACCESS_KEY"),
    R2_BUCKET: z.string().min(1, "搬上 R2 需要 R2_BUCKET"),
  }),
);

const dryRun = process.argv.includes("--dry-run");

async function listFiles(root: string, dir = ""): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(path.join(root, dir), { withFileTypes: true });
  } catch {
    return []; // 目錄不存在 = 沒有東西要搬
  }
  const out: string[] = [];
  for (const entry of entries) {
    const rel = dir === "" ? entry.name : `${dir}/${entry.name}`;
    if (entry.isDirectory()) out.push(...(await listFiles(root, rel)));
    else if (entry.isFile() && entry.name !== ".gitkeep") out.push(rel);
  }
  return out;
}

function contentTypeOf(key: string): string {
  const ext = key.split(".").pop()?.toLowerCase();
  if (ext === "csv") return "text/csv; charset=utf-8";
  if (ext === "zip") return "application/zip";
  return imageMimeTypeOf(key);
}

/** 匯出檔要帶下載檔名,否則瀏覽器會把 CSV 直接顯示在分頁裡 */
function dispositionOf(label: string, key: string): string | undefined {
  if (label !== "exports") return undefined;
  const name = key.split("/").pop() ?? key;
  const ext = name.split(".").pop() ?? "bin";
  return attachmentDisposition(name, `export-${key.split("/")[0] ?? "file"}.${ext}`);
}

async function push(label: string, root: string, store: FileStore): Promise<number> {
  const keys = await listFiles(root);
  let uploaded = 0;
  let skipped = 0;
  let failed = 0;

  for (const key of keys) {
    const file = path.join(root, ...key.split("/"));
    try {
      const local = await stat(file);
      if ((await store.size(key)) === local.size) {
        skipped += 1;
        continue;
      }
      if (!dryRun) {
        await store.put(key, new Uint8Array(await readFile(file)), {
          contentType: contentTypeOf(key),
          contentDisposition: dispositionOf(label, key),
        });
      }
      uploaded += 1;
      console.log(`${dryRun ? "[試跑] 會上傳" : "已上傳"} ${label}/${key}`);
    } catch (err) {
      failed += 1;
      console.error(`上傳失敗 ${label}/${key}:${(err as Error)?.message ?? "未知錯誤"}`);
    }
  }

  console.log(
    `${label}:共 ${keys.length} 個檔案,${dryRun ? "會上傳" : "上傳"} ${uploaded}、已存在跳過 ${skipped}、失敗 ${failed}`,
  );
  return failed;
}

const r2 = {
  accountId: env.R2_ACCOUNT_ID,
  accessKeyId: env.R2_ACCESS_KEY_ID,
  secretAccessKey: env.R2_SECRET_ACCESS_KEY,
  bucket: env.R2_BUCKET,
};
const uploadDir = resolveFromRepoRoot(env.UPLOAD_DIR);
const exportDir = resolveFromRepoRoot(env.EXPORT_DIR);

const failures =
  (await push("uploads", uploadDir, createR2Store({ ...r2, prefix: "uploads", legacyRootName: "uploads" }))) +
  (await push("exports", exportDir, createR2Store({ ...r2, prefix: "exports", legacyRootName: "exports" })));

if (failures > 0) {
  console.error(`有 ${failures} 個檔案沒搬成功,修正後重跑即可(已上傳的會跳過)`);
  process.exit(1);
}
