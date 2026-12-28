import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@expense-receipts/db";
import { CAPTURE_MAX_IMAGE_BYTES } from "@expense-receipts/core";
import { createLocalStore, type FileStore } from "@expense-receipts/storage";
import {
  IntakeRejectedError,
  createAiReceiptRecord,
  createQrReceiptRecord,
  findUploadedImage,
  type IntakeDeps,
} from "./index";

/**
 * 只記錄呼叫的假 DB。
 *
 * 這裡要驗的是「寫了什麼值」(鐵律 3 的 pending_review、派工失敗的寫回),
 * 不是 drizzle 本身 —— 所以只做出 insert().values() 與 update().set().where()
 * 這兩條鏈。
 */
function fakeDb() {
  const inserted: Record<string, unknown>[] = [];
  const updated: Record<string, unknown>[] = [];
  const db = {
    insert: () => ({
      values: async (row: Record<string, unknown>) => {
        inserted.push(row);
      },
    }),
    update: () => ({
      set: (patch: Record<string, unknown>) => ({
        where: async () => {
          updated.push(patch);
        },
      }),
    }),
  };
  return { db: db as unknown as Db, inserted, updated };
}

const ID = "3f1c2a4e-8b7d-4c6a-9e5f-1a2b3c4d5e6f";

let dir: string;
let uploads: FileStore;

/** 模擬「手機已經把照片直傳到儲存空間」 */
async function uploaded(mimeType = "image/jpeg", content = "jpeg-bytes"): Promise<void> {
  const ext = mimeType === "image/heic" ? "heic" : "jpg";
  await uploads.put(`${ID}.${ext}`, new TextEncoder().encode(content), { contentType: mimeType });
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "intake-test-"));
  uploads = createLocalStore(path.join(dir, "uploads"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("findUploadedImage", () => {
  it("影像已在儲存空間 → 回傳相對鍵值而不是絕對路徑(ADR-0007)", async () => {
    await uploaded("image/heic");
    const found = await findUploadedImage(uploads, ID, "image/heic");
    expect(found).toEqual({ ok: true, key: `${ID}.heic` });
  });

  it("影像沒上傳 → 409,不讓單據沒有憑證", async () => {
    expect(await findUploadedImage(uploads, ID, "image/jpeg")).toMatchObject({
      ok: false,
      status: 409,
    });
  });

  it("副檔名對不上(MIME 與上傳時不同)也算沒上傳", async () => {
    await uploaded("image/jpeg");
    expect(await findUploadedImage(uploads, ID, "image/heic")).toMatchObject({ ok: false });
  });

  it("空檔案算沒上傳", async () => {
    await uploaded("image/jpeg", "");
    expect(await findUploadedImage(uploads, ID, "image/jpeg")).toMatchObject({
      ok: false,
      status: 409,
    });
  });

  it("超過大小上限 → 413(presigned 網址擋不了大小,只能事後檢查)", async () => {
    const tooBig: FileStore = { ...uploads, size: async () => CAPTURE_MAX_IMAGE_BYTES + 1 };
    expect(await findUploadedImage(tooBig, ID, "image/jpeg")).toMatchObject({
      ok: false,
      status: 413,
    });
  });
});

describe("createAiReceiptRecord", () => {
  const input = {
    id: ID,
    uploaderId: "user-1",
    mimeType: "image/jpeg",
    categoryId: null,
    note: "客戶 A 晚餐",
  };

  it("落在 pending_review、source=ai、辨識中,並開始辨識(鐵律 3)", async () => {
    await uploaded();
    const { db, inserted, updated } = fakeDb();
    const started: string[] = [];
    const deps: IntakeDeps = {
      db,
      uploads,
      startRecognition: (id) => {
        started.push(id);
      },
    };

    await createAiReceiptRecord(deps, input);

    expect(inserted).toHaveLength(1);
    expect(inserted[0]).toMatchObject({
      id: ID,
      uploaderId: "user-1",
      source: "ai",
      status: "pending_review",
      recognitionStatus: "queued",
      note: "客戶 A 晚餐",
      imagePath: `${ID}.jpg`,
    });
    expect(started).toEqual([ID]);
    expect(updated).toHaveLength(0);
  });

  it("影像沒上傳就不建單,也不開始辨識", async () => {
    const { db, inserted } = fakeDb();
    const started: string[] = [];
    const deps: IntakeDeps = { db, uploads, startRecognition: (id) => void started.push(id) };

    await expect(createAiReceiptRecord(deps, input)).rejects.toBeInstanceOf(IntakeRejectedError);
    await expect(createAiReceiptRecord(deps, input)).rejects.toMatchObject({ status: 409 });
    expect(inserted).toHaveLength(0);
    expect(started).toHaveLength(0);
  });

  it("辨識起不來時寫回 failed 與原因,不讓單據停在辨識中", async () => {
    await uploaded();
    const { db, inserted, updated } = fakeDb();
    const deps: IntakeDeps = {
      db,
      uploads,
      startRecognition: () => {
        throw new Error("排不進去");
      },
    };

    await createAiReceiptRecord(deps, input);

    expect(inserted).toHaveLength(1);
    expect(updated).toEqual([
      {
        recognitionStatus: "failed",
        recognitionError: "辨識沒有開始:排不進去",
        updatedAt: expect.any(Date),
      },
    ]);
    // 寫回的只有辨識狀態,不碰 status 狀態機(鐵律 3)
    expect(updated[0]).not.toHaveProperty("status");
  });
});

describe("createQrReceiptRecord", () => {
  const input = {
    id: ID,
    uploaderId: "user-1",
    mimeType: "image/jpeg",
    note: null,
    invoice: {
      invoiceNumber: "AB12345678",
      invoiceDate: "2026-12-02",
      randomCode: "5926",
      salesAmount: 1000,
      totalAmount: 1050,
      buyerTaxId: "53212539",
      sellerTaxId: "12345678",
      encryptedVerification: "x".repeat(24),
      totalItemCount: null,
      items: [],
    },
  };

  /** insert 撞唯一索引的假 DB;`exists` = 這個 id 的單據已經在了 */
  function conflictDb(exists: boolean): Db {
    return {
      insert: () => ({
        values: async () => {
          throw Object.assign(new Error("query failed"), { cause: { code: "23505" } });
        },
      }),
      select: () => ({
        from: () => ({ where: () => ({ limit: async () => (exists ? [{ id: ID }] : []) }) }),
      }),
    } as unknown as Db;
  }

  it("用條碼內容建單,停在待確認、不走 AI", async () => {
    await uploaded();
    const { db, inserted } = fakeDb();
    await createQrReceiptRecord({ db, uploads, companyTaxId: "53212539" }, input);
    expect(inserted[0]).toMatchObject({
      source: "qr",
      status: "pending_review",
      invoiceNumber: "AB12345678",
      amount: "1050.00",
      taxAmount: "50.00",
      deductibility: "deductible",
      recognitionWarnings: [expect.stringContaining("非伙食")],
    });
    expect(inserted[0]).not.toHaveProperty("recognitionStatus");
  });

  it("條碼沒分開記銷售額時,稅額留空", async () => {
    await uploaded();
    const { db, inserted } = fakeDb();
    const invoice = { ...input.invoice, salesAmount: 0 };
    await createQrReceiptRecord({ db, uploads, companyTaxId: null }, { ...input, invoice });
    expect(inserted[0]).toMatchObject({ amount: "1050.00", taxAmount: null });
  });

  it("沒有影像不建單", async () => {
    const { db, inserted } = fakeDb();
    await expect(
      createQrReceiptRecord({ db, uploads, companyTaxId: null }, input),
    ).rejects.toMatchObject({ status: 409 });
    expect(inserted).toHaveLength(0);
  });

  it("發票號碼重複 → 409 說明原因;同一筆重送 → 當作成功", async () => {
    await uploaded();
    await expect(
      createQrReceiptRecord({ db: conflictDb(false), uploads, companyTaxId: null }, input),
    ).rejects.toThrow("AB12345678");
    await expect(
      createQrReceiptRecord({ db: conflictDb(true), uploads, companyTaxId: null }, input),
    ).resolves.toBeUndefined();
  });
});
