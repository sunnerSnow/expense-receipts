import { describe, expect, it } from "vitest";
import { resolveAmbiguousDate } from "./day-month-order";

const read = (printedDate: string, uploadedOn = "2026-12-28", currency = "THB", printedYear = "") =>
  resolveAmbiguousDate({ printedDate, printedYear, currency, uploadedOn });

describe("resolveAmbiguousDate", () => {
  it("12 月上傳的 10/12 與 12/10 都是 12 月 10 日", () => {
    for (const s of ["10/12/2026", "12/10/2026", "10-12-26", "12.10.26", "10 / 12 / 2026 14:33", "Date: 10/12/2026"]) {
      expect(read(s), s).toEqual({ date: "2026-12-10", alternative: null });
    }
  });

  it("佛曆與泰文數字", () => {
    expect(read("10/12/2569")?.date).toBe("2026-12-10");
    expect(read("02/12/69")?.date).toBe("2026-12-02");
    expect(read("๑๐/๑๒/๒๕๖๙")?.date).toBe("2026-12-10");
  });

  it("不選未來的日期", () => {
    // 12/08 上傳時,12 月 11 日還沒到
    expect(read("11/12/2026", "2026-12-08")).toEqual({ date: "2026-11-12", alternative: null });
  });

  it("時差:另一種讀法不合理時,接受明天;兩種都合理時取已經過去的", () => {
    expect(read("02/09/2026", "2026-09-01")).toEqual({ date: "2026-09-02", alternative: null });
    expect(read("12/11/2026", "2026-12-10")).toEqual({ date: "2026-11-12", alternative: "2026-12-11" });
  });

  it("另一種讀法在未來就不提示", () => {
    expect(read("03/12/2026", "2026-06-20")).toEqual({ date: "2026-03-12", alternative: null });
  });

  it("當月與上個月都說得通:取當月,並請人核對", () => {
    expect(read("12/11/2026")).toEqual({ date: "2026-12-11", alternative: "2026-11-12" });
  });

  it("兩種讀法都不是最近的月份:取較近的,並請人核對", () => {
    expect(read("05/06/2026")).toEqual({ date: "2026-06-05", alternative: "2026-05-06" });
  });

  it("沒印年份時,一月上傳的 10/12 是去年 12 月", () => {
    expect(read("10/12", "2027-01-05")).toEqual({ date: "2026-12-10", alternative: null });
    // 日期欄只抄到日月、年份另外抄到
    expect(read("10/12", "2027-01-05", "THB", "2569")?.date).toBe("2026-12-10");
  });

  it("順序本來就清楚的不處理", () => {
    for (const s of ["R8.12.10", "R8.12.7", "8.12.7", "8/12/7", "8.12.26", "12/7"]) {
      expect(read(s, "2026-12-28", "JPY"), s).toBeNull();
    }
    expect(read("08/12/10", "2026-12-28", "THB", "08")).toBeNull();
    expect(read("8.12.7")).toBeNull();
    expect(read("10/12/2026", "2026-12-28", "JPY")?.date).toBe("2026-12-10");
    for (const s of ["2026-10-12", "2026/10/12 10.12", "115/10/12", "1151012", "25/12/2026", "12/25/2026", "12/12/2026", "10 Dec 2026", "2026年10月12日", "0/12/2026", ""]) {
      expect(read(s), s).toBeNull();
    }
  });
});
