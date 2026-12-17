import "server-only";
import { createFileStores, type FileStores } from "@expense-receipts/storage";
import { env } from "./env";

// 單例:R2 用戶端與磁碟路徑都只需要算一次
let _stores: FileStores | undefined;

/** 憑證影像與匯出檔的儲存空間(R2 或本機磁碟,由環境變數決定;ADR-0010) */
export function getStores(): FileStores {
  if (!_stores) {
    _stores = createFileStores({ r2: env.R2, uploadDir: env.UPLOAD_DIR, exportDir: env.EXPORT_DIR });
  }
  return _stores;
}
