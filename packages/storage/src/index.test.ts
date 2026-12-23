import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFileStores, createLocalStore, createR2Store } from "./index";

const bytes = (s: string) => new TextEncoder().encode(s);
const text = (b: Uint8Array | null) => (b === null ? null : new TextDecoder().decode(b));

describe("createLocalStore", () => {
  let root: string;

  beforeEach(async () => {
    // 目錄名要是 uploads:舊資料的絕對路徑靠它換算
    root = path.join(await mkdtemp(path.join(tmpdir(), "storage-test-")), "uploads");
  });

  afterEach(async () => {
    await rm(path.dirname(root), { recursive: true, force: true });
  });

  it("寫入後讀得回來,目錄不存在會自己建", async () => {
    const store = createLocalStore(root);
    await store.put("a.jpg", bytes("jpeg"), { contentType: "image/jpeg" });
    expect(text(await store.get("a.jpg"))).toBe("jpeg");
    expect(await readFile(path.join(root, "a.jpg"), "utf8")).toBe("jpeg");
  });

  it("鍵值可以有子目錄(匯出檔按期間分)", async () => {
    const store = createLocalStore(root);
    await store.put("2026-07/清單.csv", bytes("csv"), { contentType: "text/csv" });
    expect(text(await store.get("2026-07/清單.csv"))).toBe("csv");
  });

  it("size 回檔案大小;不存在回 null", async () => {
    const store = createLocalStore(root);
    await store.put("a.jpg", bytes("12345"), { contentType: "image/jpeg" });
    expect(await store.size("a.jpg")).toBe(5);
    expect(await store.size("nope.jpg")).toBeNull();
    expect(await store.get("nope.jpg")).toBeNull();
  });

  it("舊資料的絕對路徑(別台機器上的)也讀得到", async () => {
    const store = createLocalStore(root);
    await store.put("a.jpg", bytes("jpeg"), { contentType: "image/jpeg" });
    expect(text(await store.get("C:\\Users\\someone\\project\\uploads\\a.jpg"))).toBe("jpeg");
    expect(await store.size("/srv/app/uploads/a.jpg")).toBe(4);
  });

  it("寫入拒絕會逃出根目錄的鍵值", async () => {
    const store = createLocalStore(root);
    const opts = { contentType: "image/jpeg" };
    await expect(store.put("../evil.jpg", bytes("x"), opts)).rejects.toThrow("不合法");
    await expect(store.put("/etc/passwd", bytes("x"), opts)).rejects.toThrow("不合法");
    await expect(store.put("a\\b.jpg", bytes("x"), opts)).rejects.toThrow("不合法");
  });

  it("讀取會逃出根目錄的位置回 null", async () => {
    const store = createLocalStore(root);
    expect(await store.get("../secret")).toBeNull();
    expect(await store.size("../../secret")).toBeNull();
  });

  it("不支援直傳與直接下載:兩個 presign 都回 null", async () => {
    const store = createLocalStore(root);
    expect(await store.presignPut("a.jpg", 300)).toBeNull();
  });

  it("putNew 只在沒有檔案時寫入,已存在就不動它", async () => {
    const store = createLocalStore(root);
    const opts = { contentType: "image/jpeg" };
    expect(await store.putNew("new.jpg", bytes("first"), opts)).toBe(true);
    expect(await store.putNew("new.jpg", bytes("second-longer"), opts)).toBe(false);
    expect(new TextDecoder().decode((await store.get("new.jpg"))!)).toBe("first");
    await expect(store.putNew("../evil.jpg", bytes("x"), opts)).rejects.toThrow("不合法");
    expect(await store.presignGet("a.jpg", 60)).toBeNull();
  });
});

describe("createR2Store(只驗網址,不連線)", () => {
  const store = createR2Store({
    accountId: "acct123",
    accessKeyId: "AKIAEXAMPLE",
    secretAccessKey: "secret-example",
    bucket: "receipts",
    prefix: "uploads",
    legacyRootName: "uploads",
  });

  it("presignPut 指向 bucket 內帶前綴的物件,並帶簽章與效期", async () => {
    const presigned = await store.presignPut("a.jpg", 300);
    // 只能新建:條件標頭要納入簽章,拿掉它網址就不能用(鐵律 6)
    expect(presigned?.headers).toEqual({ "if-none-match": "*" });
    const url = new URL(presigned!.url);
    expect(url.searchParams.get("X-Amz-SignedHeaders")).toBe("host;if-none-match");
    expect(url.origin).toBe("https://acct123.r2.cloudflarestorage.com");
    expect(url.pathname).toBe("/receipts/uploads/a.jpg");
    expect(url.searchParams.get("X-Amz-Expires")).toBe("300");
    expect(url.searchParams.get("X-Amz-Signature")).toMatch(/^[0-9a-f]{64}$/);
    // 密鑰本身不得出現在網址裡
    expect(url.href).not.toContain("secret-example");
  });

  it("效期壓在上限以內", async () => {
    const url = new URL((await store.presignGet("a.jpg", 24 * 60 * 60)) as string);
    expect(Number(url.searchParams.get("X-Amz-Expires"))).toBeLessThanOrEqual(15 * 60);
  });

  it("舊資料的絕對路徑換算成鍵值", async () => {
    const url = new URL((await store.presignGet("C:\\proj\\uploads\\a.jpg", 60)) as string);
    expect(url.pathname).toBe("/receipts/uploads/a.jpg");
  });

  it("中文檔名與子目錄正確編碼", async () => {
    const url = new URL((await store.presignGet("2026-07/報帳清單.csv", 60)) as string);
    expect(decodeURIComponent(url.pathname)).toBe("/receipts/uploads/2026-07/報帳清單.csv");
  });

  it("會逃出前綴的位置不發網址", async () => {
    expect(await store.presignGet("../exports/x.csv", 60)).toBeNull();
    await expect(store.presignPut("../x.jpg", 60)).rejects.toThrow("不合法");
  });
});

describe("createR2Store 寫入(假的 fetch)", () => {
  const store = createR2Store({
    accountId: "acct123",
    accessKeyId: "AKIAEXAMPLE",
    secretAccessKey: "secret-example",
    bucket: "receipts",
    prefix: "exports",
    legacyRootName: "exports",
  });
  const options = { contentType: "text/csv" };
  afterEach(() => vi.unstubAllGlobals());

  it("內容直接交給 fetch,不包成 Request(否則沒有 content-length,R2 回 411)", async () => {
    const fake = vi.fn(async (_url: string, _init: RequestInit) => new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fake);
    const body = bytes("csv");
    await store.put("2026-07/清單.csv", body, options);
    const [url, init] = fake.mock.calls[0]!;
    expect(typeof url).toBe("string");
    expect(init.body).toBe(body);
    expect(new Headers(init.headers).get("authorization")).toContain("AWS4-HMAC-SHA256");
  });

  it("5xx 會再試,4xx 不會", async () => {
    const statuses = [503, 200, 411];
    const fake = vi.fn(async () => new Response(null, { status: statuses.shift() }));
    vi.stubGlobal("fetch", fake);
    await store.put("a.csv", bytes("x"), options);
    expect(fake).toHaveBeenCalledTimes(2);
    await expect(store.put("a.csv", bytes("x"), options)).rejects.toThrow("411");
    expect(fake).toHaveBeenCalledTimes(3);
  });
});

describe("createFileStores", () => {
  it("沒有 R2 設定 → 本機磁碟", () => {
    const stores = createFileStores({ r2: null, uploadDir: "/data/uploads", exportDir: "/data/exports" });
    expect(stores.uploads.kind).toBe("local");
    expect(stores.exports.kind).toBe("local");
  });

  it("有 R2 設定 → R2,影像與匯出檔用不同前綴", async () => {
    const stores = createFileStores({
      r2: { accountId: "a", accessKeyId: "k", secretAccessKey: "s", bucket: "b" },
      uploadDir: "/data/uploads",
      exportDir: "/data/exports",
    });
    expect(stores.uploads.kind).toBe("r2");
    expect(new URL((await stores.uploads.presignGet("x.jpg", 60)) as string).pathname).toBe(
      "/b/uploads/x.jpg",
    );
    expect(new URL((await stores.exports.presignGet("p/x.csv", 60)) as string).pathname).toBe(
      "/b/exports/p/x.csv",
    );
  });
});
