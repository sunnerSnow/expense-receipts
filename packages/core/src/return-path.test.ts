import { describe, expect, it } from "vitest";
import { safeReturnPath } from "./return-path";

const ALLOWED = ["/receipts", "/receipts/daily"];

describe("safeReturnPath", () => {
  it("允許的頁面連同查詢參數原樣回傳", () => {
    for (const path of [
      "/receipts",
      "/receipts?month=2026-12&status=pending_review",
      "/receipts/daily?from=2026-12-20&to=2026-12-20",
    ]) {
      expect(safeReturnPath(path, ALLOWED)).toBe(path);
    }
  });

  it("別的網站、清單外的頁面、夾帶其他字元都不收", () => {
    for (const value of [
      "https://evil.example/receipts",
      "//evil.example",
      "//receipts",
      "/\\evil.example",
      "/receipts/../users",
      "/receipts/",
      "/users",
      "/receipts?next=//evil.example",
      "/receipts#x",
      "/receipts\n",
      "/receipts?a=%0d%0a",
      "",
      `/receipts?a=${"1".repeat(300)}`,
    ]) {
      expect(safeReturnPath(value, ALLOWED)).toBeNull();
    }
  });

  it("不是字串(沒帶、同一個參數帶兩次)回 null", () => {
    expect(safeReturnPath(undefined, ALLOWED)).toBeNull();
    expect(safeReturnPath(["/receipts", "/receipts"], ALLOWED)).toBeNull();
  });
});
