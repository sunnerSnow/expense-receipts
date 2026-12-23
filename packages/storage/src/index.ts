/**
 * 檔案儲存:憑證影像與匯出檔放在哪、怎麼讀寫(只給 Node 端用)。
 *
 * 兩個實作(ADR-0010):
 * - **R2**:雲端用。Cloudflare R2 的 S3 相容 API
 * - **本機磁碟**:開發與自架用
 *
 * 呼叫端只認 `FileStore` 介面,不知道也不該知道背後是哪一個。
 *
 * 資料庫裡存的位置有兩種格式:新的相對鍵值、舊的絕對路徑(ADR-0007)。
 * 讀取類的方法(`get` / `size` / `presignGet`)吃的是**資料庫裡的原值**,
 * 在這裡統一正規化 —— 呼叫端不需要、也不應該自己處理。
 */

import { mkdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { AwsClient } from "aws4fetch";
import { resolveStoredFile } from "@expense-receipts/config";
import { toStorageKey } from "@expense-receipts/core";

export interface PutOptions {
  contentType: string;
  /** 下載時的檔名提示(匯出檔用);影像不需要 */
  contentDisposition?: string;
}

export interface PresignedUpload {
  url: string;
  /** 上傳時必須帶的標頭(已納入簽章) */
  headers: Record<string, string>;
}

/** 「這個鍵值還沒有檔案才寫入」的條件標頭;S3 與 R2 都支援 */
const CREATE_ONLY_HEADERS = { "if-none-match": "*" } as const;

export interface FileStore {
  readonly kind: "local" | "r2";

  /** 寫入。`key` 必須是乾淨的相對鍵值(如 `a.jpg`、`2026-07/清單.csv`) */
  put(key: string, bytes: Uint8Array, options: PutOptions): Promise<void>;

  /**
   * 只在這個鍵值還沒有檔案時寫入;已經有就**不動它**並回 false。
   * 憑證影像一律用這個(鐵律 6:不可覆寫)。
   */
  putNew(key: string, bytes: Uint8Array, options: PutOptions): Promise<boolean>;

  /** 讀出全部內容;不存在或位置無法解析回 null */
  get(stored: string): Promise<Uint8Array | null>;

  /** 檔案大小(bytes);不存在回 null。建單前用來確認影像真的上傳了 */
  size(stored: string): Promise<number | null>;

  /**
   * 讓瀏覽器直接上傳的限時網址,**只能新建、不能覆寫**:這個鍵值已經有檔案時,
   * 儲存空間會回 412 而不是蓋掉它。網址在效期內可以重複使用,少了這個條件,
   * 拿到網址的人就能在建單、核對之後把憑證換掉(鐵律 6)。
   *
   * `headers` 是簽章的一部分,上傳時必須原樣帶上,少了會被儲存空間拒絕。
   * 回 null 代表這個實作不支援直傳(本機磁碟)—— 呼叫端改走自己的上傳端點。
   */
  presignPut(key: string, expiresInSec: number): Promise<PresignedUpload | null>;

  /**
   * 讓瀏覽器直接下載的限時網址。
   * 回 null 代表不支援(本機磁碟,或位置無法解析)—— 呼叫端改用 `get` 自己回傳。
   */
  presignGet(stored: string, expiresInSec: number): Promise<string | null>;
}

/**
 * 「下載成這個檔名」的 Content-Disposition。
 * 中文檔名用 RFC 5987 的 `filename*`,舊瀏覽器 fallback 到 ASCII 名。
 */
export function attachmentDisposition(fileName: string, asciiFallback: string): string {
  const safe = asciiFallback.replace(/[^\x20-\x7e]|["\\]/g, "_");
  return `attachment; filename="${safe}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}

/** 鍵值必須已經是正規形式:擋掉 `..`、絕對路徑、反斜線 */
function assertCleanKey(key: string): void {
  if (key.includes("\\") || toStorageKey(key, "") !== key) {
    throw new Error(`不合法的儲存鍵值:${key}`);
  }
}

// ---------------------------------------------------------------------------
// 本機磁碟
// ---------------------------------------------------------------------------

/**
 * @param rootDir 根目錄的絕對路徑。舊資料的絕對路徑靠它的目錄名(`uploads` /
 *                `exports`)換算成鍵值,見 `resolveStoredFile`
 */
export function createLocalStore(rootDir: string): FileStore {
  const root = path.resolve(rootDir);

  return {
    kind: "local",

    async put(key, bytes) {
      assertCleanKey(key);
      const target = path.join(root, ...key.split("/"));
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, bytes);
    },

    async putNew(key, bytes) {
      assertCleanKey(key);
      const target = path.join(root, ...key.split("/"));
      await mkdir(path.dirname(target), { recursive: true });
      try {
        // wx:檔案已存在就失敗,由作業系統保證「檢查 + 建立」是同一步
        await writeFile(target, bytes, { flag: "wx" });
        return true;
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code === "EEXIST") return false;
        // 寫到一半失敗:清掉殘檔,否則這個鍵值會永遠卡著一個壞掉的檔案
        await unlink(target).catch(() => {});
        throw err;
      }
    },

    async get(stored) {
      const file = resolveStoredFile(stored, root);
      if (file === null) return null;
      try {
        return new Uint8Array(await readFile(file));
      } catch {
        return null;
      }
    },

    async size(stored) {
      const file = resolveStoredFile(stored, root);
      if (file === null) return null;
      try {
        const info = await stat(file);
        return info.isFile() ? info.size : null;
      } catch {
        return null;
      }
    },

    async presignPut() {
      return null;
    },

    async presignGet() {
      return null;
    },
  };
}

// ---------------------------------------------------------------------------
// Cloudflare R2
// ---------------------------------------------------------------------------

export interface R2Config {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
  /** bucket 內的前綴,如 `uploads`;同一個 bucket 靠它分開影像與匯出檔 */
  prefix: string;
  /**
   * 舊資料絕對路徑裡的根目錄名(`uploads` / `exports`),用來把
   * `C:\...\uploads\a.jpg` 換算成鍵值 `a.jpg`。通常與 prefix 相同。
   */
  legacyRootName: string;
}

/**
 * 最長的 presigned 網址效期。網址外流等於檔案外流,而這裡的檔案是報帳憑證 ——
 * 呼叫端給再長也壓在這個值以內。
 */
const MAX_PRESIGN_SEC = 15 * 60;

export function createR2Store(config: R2Config): FileStore {
  const client = new AwsClient({
    accessKeyId: config.accessKeyId,
    secretAccessKey: config.secretAccessKey,
    service: "s3",
    region: "auto",
  });
  const base = `https://${config.accountId}.r2.cloudflarestorage.com/${config.bucket}`;
  const prefix = config.prefix.replace(/^\/+|\/+$/g, "");

  /** 鍵值 → 物件網址。每一段各自編碼(中文檔名、空白),斜線保留 */
  function objectUrl(key: string): string {
    const full = prefix === "" ? key : `${prefix}/${key}`;
    return `${base}/${full.split("/").map(encodeURIComponent).join("/")}`;
  }

  function keyOf(stored: string): string | null {
    return toStorageKey(stored, config.legacyRootName);
  }

  /** @param headers 要納入簽章的標頭:使用這個網址的人必須原樣帶上,否則簽章不符 */
  async function presign(
    method: "GET" | "PUT",
    key: string,
    expiresInSec: number,
    headers: Record<string, string> = {},
  ): Promise<string> {
    const url = new URL(objectUrl(key));
    const expires = Math.max(1, Math.min(Math.floor(expiresInSec), MAX_PRESIGN_SEC));
    url.searchParams.set("X-Amz-Expires", String(expires));
    const signed = await client.sign(new Request(url, { method, headers }), {
      aws: { signQuery: true },
    });
    return signed.url;
  }

  async function send(
    key: string,
    bytes: Uint8Array,
    options: PutOptions,
    extraHeaders: Record<string, string>,
  ): Promise<Response> {
    const headers: Record<string, string> = { "content-type": options.contentType, ...extraHeaders };
    if (options.contentDisposition) headers["content-disposition"] = options.contentDisposition;
    /*
      只用 aws4fetch 簽章,內容自己送。`client.fetch()` 會先包成 Request,經過 Next.js
      改過的 fetch 之後內容變成串流、沒有 content-length,R2 會回 411(正式站踩過)。
    */
    for (let attempt = 0; ; attempt += 1) {
      const signed = await client.sign(objectUrl(key), { method: "PUT", headers });
      const res = await fetch(signed.url, {
        method: "PUT",
        headers: signed.headers,
        // 型別斷言:fetch 的 body 型別只收 ArrayBuffer 為底的陣列,實際上任何 Uint8Array 都能送
        body: bytes as Uint8Array<ArrayBuffer>,
      });
      if (res.status < 500 || attempt >= 2) return res;
      await new Promise((resolve) => setTimeout(resolve, 200 * 2 ** attempt));
    }
  }

  return {
    kind: "r2",

    async put(key, bytes, options) {
      assertCleanKey(key);
      const res = await send(key, bytes, options, {});
      // 錯誤本文可能帶簽章細節,不往外拋,只留狀態碼(鐵律 8)
      if (!res.ok) throw new Error(`寫入儲存空間失敗(R2 回應 ${res.status})`);
    },

    async putNew(key, bytes, options) {
      assertCleanKey(key);
      const res = await send(key, bytes, options, CREATE_ONLY_HEADERS);
      if (res.status === 412) return false;
      if (!res.ok) throw new Error(`寫入儲存空間失敗(R2 回應 ${res.status})`);
      return true;
    },

    async get(stored) {
      const key = keyOf(stored);
      if (key === null) return null;
      const res = await client.fetch(objectUrl(key), { method: "GET" });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`讀取儲存空間失敗(R2 回應 ${res.status})`);
      return new Uint8Array(await res.arrayBuffer());
    },

    async size(stored) {
      const key = keyOf(stored);
      if (key === null) return null;
      const res = await client.fetch(objectUrl(key), { method: "HEAD" });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`查詢儲存空間失敗(R2 回應 ${res.status})`);
      const length = Number(res.headers.get("content-length"));
      return Number.isFinite(length) ? length : null;
    },

    async presignPut(key, expiresInSec) {
      assertCleanKey(key);
      return {
        url: await presign("PUT", key, expiresInSec, CREATE_ONLY_HEADERS),
        headers: { ...CREATE_ONLY_HEADERS },
      };
    },

    async presignGet(stored, expiresInSec) {
      const key = keyOf(stored);
      if (key === null) return null;
      return presign("GET", key, expiresInSec);
    },
  };
}

// ---------------------------------------------------------------------------
// 依環境變數挑實作
// ---------------------------------------------------------------------------

export interface StorageEnv {
  /** 四個 R2 變數都有值才用 R2 */
  r2: { accountId: string; accessKeyId: string; secretAccessKey: string; bucket: string } | null;
  /** 本機磁碟模式的兩個根目錄(絕對路徑);R2 模式下只取目錄名來解讀舊資料 */
  uploadDir: string;
  exportDir: string;
}

export interface FileStores {
  /** 憑證影像 */
  uploads: FileStore;
  /** 月結匯出檔(CSV + 影像 zip) */
  exports: FileStore;
}

export function createFileStores(env: StorageEnv): FileStores {
  if (env.r2 === null) {
    return {
      uploads: createLocalStore(env.uploadDir),
      exports: createLocalStore(env.exportDir),
    };
  }
  return {
    uploads: createR2Store({
      ...env.r2,
      prefix: "uploads",
      legacyRootName: path.basename(env.uploadDir) || "uploads",
    }),
    exports: createR2Store({
      ...env.r2,
      prefix: "exports",
      legacyRootName: path.basename(env.exportDir) || "exports",
    }),
  };
}
