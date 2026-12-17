import { describe, expect, it } from "vitest";
import {
  CAPTURE_MAX_IMAGE_BYTES,
  CAPTURE_NOTE_MAX_LENGTH,
  captureImageKey,
  checkCaptureUpload,
  classifyUploadResponse,
  imageMimeTypeOf,
  isUploadId,
  normalizeCaptureNote,
} from "./capture";

const ID = "3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e";

describe("isUploadId", () => {
  it("只接受 UUID", () => {
    expect(isUploadId(ID)).toBe(true);
    expect(isUploadId(ID.toUpperCase())).toBe(true);
    expect(isUploadId("../../etc/passwd")).toBe(false);
    expect(isUploadId(`${ID}/x`)).toBe(false);
    expect(isUploadId("")).toBe(false);
  });
});

describe("captureImageKey", () => {
  it("鍵值是 id 加副檔名,id 一律小寫", () => {
    expect(captureImageKey(ID.toUpperCase(), "image/png")).toBe(`${ID}.png`);
    expect(captureImageKey(ID, "image/heic")).toBe(`${ID}.heic`);
  });

  it("不認得的 MIME 當成 jpg", () => {
    expect(captureImageKey(ID, "")).toBe(`${ID}.jpg`);
    expect(captureImageKey(ID, "application/pdf")).toBe(`${ID}.jpg`);
  });
});

describe("imageMimeTypeOf", () => {
  it("從副檔名推回 MIME,與 captureImageKey 互為反向", () => {
    for (const type of ["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"]) {
      expect(imageMimeTypeOf(captureImageKey(ID, type))).toBe(type);
    }
  });

  it("舊資料的絕對路徑與大寫副檔名也認得", () => {
    expect(imageMimeTypeOf("C:\\uploads\\a.PNG")).toBe("image/png");
    expect(imageMimeTypeOf("/data/uploads/a.jpeg")).toBe("image/jpeg");
  });

  it("沒有副檔名或不認得 → JPEG", () => {
    expect(imageMimeTypeOf("abc")).toBe("image/jpeg");
    expect(imageMimeTypeOf("a.gif")).toBe("image/jpeg");
  });
});

describe("checkCaptureUpload", () => {
  const ok = { id: ID, mimeType: "image/jpeg", size: 1024 };

  it("合法的件通過", () => {
    expect(checkCaptureUpload(ok)).toEqual({ ok: true });
  });

  it("id 不是 UUID → 400", () => {
    expect(checkCaptureUpload({ ...ok, id: "abc" })).toMatchObject({ ok: false, status: 400 });
  });

  it("沒有內容或大小不是數字 → 400", () => {
    expect(checkCaptureUpload({ ...ok, size: 0 })).toMatchObject({ ok: false, status: 400 });
    expect(checkCaptureUpload({ ...ok, size: Number.NaN })).toMatchObject({ ok: false, status: 400 });
  });

  it("超過上限 → 413;剛好等於上限可以", () => {
    expect(checkCaptureUpload({ ...ok, size: CAPTURE_MAX_IMAGE_BYTES })).toEqual({ ok: true });
    expect(checkCaptureUpload({ ...ok, size: CAPTURE_MAX_IMAGE_BYTES + 1 })).toMatchObject({
      ok: false,
      status: 413,
    });
  });

  it("不是影像 → 415", () => {
    expect(checkCaptureUpload({ ...ok, mimeType: "application/pdf" })).toMatchObject({
      ok: false,
      status: 415,
    });
  });
});

describe("normalizeCaptureNote", () => {
  it("去頭尾空白,空字串變 null", () => {
    expect(normalizeCaptureNote("  客戶 A 晚餐 ")).toBe("客戶 A 晚餐");
    expect(normalizeCaptureNote("   ")).toBeNull();
  });

  it("太長回 undefined", () => {
    expect(normalizeCaptureNote("字".repeat(CAPTURE_NOTE_MAX_LENGTH))).toHaveLength(
      CAPTURE_NOTE_MAX_LENGTH,
    );
    expect(normalizeCaptureNote("字".repeat(CAPTURE_NOTE_MAX_LENGTH + 1))).toBeUndefined();
  });
});

describe("classifyUploadResponse", () => {
  it("2xx 是送達", () => {
    expect(classifyUploadResponse(200)).toBe("sent");
    expect(classifyUploadResponse(201)).toBe("sent");
  });

  it("401 是沒登入", () => {
    expect(classifyUploadResponse(401)).toBe("unauthorized");
  });

  it("5xx、408、429 是晚點再試", () => {
    for (const s of [500, 502, 503, 408, 429]) expect(classifyUploadResponse(s)).toBe("retry-later");
  });

  it("其他 4xx 是這張照片的問題", () => {
    for (const s of [400, 404, 413, 415]) expect(classifyUploadResponse(s)).toBe("rejected");
  });
});
