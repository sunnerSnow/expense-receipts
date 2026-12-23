import { describe, expect, it } from "vitest";
import { resolvePrintedYear } from "./local-calendar";

const TODAY = "2026-12-23";
const year = (printed: string, currency: string) => resolvePrintedYear(printed, currency, TODAY);

describe("resolvePrintedYear", () => {
  it("泰國佛曆:兩碼、四碼、泰文數字、帶 พ.ศ.", () => {
    expect(year("69", "THB")).toBe(2026);
    expect(year("68", "THB")).toBe(2025);
    expect(year("2569", "THB")).toBe(2026);
    expect(year("๒๕๖๙", "THB")).toBe(2026);
    expect(year("พ.ศ. 2569", "THB")).toBe(2026);
  });

  it("泰國的收據也有印西元的", () => {
    expect(year("26", "THB")).toBe(2026);
    expect(year("2026", "THB")).toBe(2026);
  });

  it("民國年", () => {
    expect(year("115", "TWD")).toBe(2026);
    expect(year("99", "TWD")).toBe(2010);
    expect(year("26", "TWD")).toBe(2026);
  });

  it("日本年號", () => {
    expect(year("令和8", "JPY")).toBe(2026);
    expect(year("R8", "JPY")).toBe(2026);
    expect(year("8", "JPY")).toBe(2026);
    expect(year("26", "JPY")).toBe(2026);
    expect(year("平成31", "JPY")).toBe(2019);
  });

  it("其他地方當西元", () => {
    expect(year("26", "USD")).toBe(2026);
    expect(year("2025", "EUR")).toBe(2025);
  });

  it("不是單一組數字就不猜", () => {
    for (const bad of ["", "02/12/69", "ปี", "20261202"]) expect(year(bad, "THB")).toBeNull();
  });
});
