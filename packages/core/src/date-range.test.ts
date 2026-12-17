import { describe, expect, it } from "vitest";
import {
  DATE_RANGE_MAX_DAYS,
  dateRangeDays,
  dateRangeSlug,
  formatDateRange,
  isCalendarDate,
  monthToDateRange,
  parseDateRange,
} from "./date-range";
import { exportRangeFileName } from "./export";

describe("isCalendarDate", () => {
  it("接受真的存在的日期", () => {
    expect(isCalendarDate("2026-12-17")).toBe(true);
    expect(isCalendarDate("2028-02-29")).toBe(true);
  });

  it("拒絕不存在的日期與錯的格式", () => {
    expect(isCalendarDate("2026-02-30")).toBe(false);
    expect(isCalendarDate("2026-13-01")).toBe(false);
    expect(isCalendarDate("2026-2-3")).toBe(false);
    expect(isCalendarDate("2026/12/17")).toBe(false);
    expect(isCalendarDate("")).toBe(false);
    expect(isCalendarDate("1999-12-31")).toBe(false);
  });
});

describe("parseDateRange", () => {
  it("跨月的出差區間", () => {
    expect(parseDateRange("2026-11-20", "2026-12-03")).toEqual({
      ok: true,
      range: { start: "2026-11-20", end: "2026-12-03" },
    });
  });

  it("只填一邊時當成只看那一天", () => {
    expect(parseDateRange("2026-12-17", "")).toEqual({
      ok: true,
      range: { start: "2026-12-17", end: "2026-12-17" },
    });
    expect(parseDateRange("", "2026-12-17")).toEqual({
      ok: true,
      range: { start: "2026-12-17", end: "2026-12-17" },
    });
  });

  it("兩邊都沒填、格式不對、起訖顛倒都拒絕", () => {
    expect(parseDateRange("", "").ok).toBe(false);
    expect(parseDateRange("2026-02-30", "2026-03-01").ok).toBe(false);
    expect(parseDateRange("2026-12-24", "2026-12-15").ok).toBe(false);
  });

  it("超過天數上限拒絕,剛好等於上限可以", () => {
    expect(parseDateRange("2026-01-01", "2027-01-01").ok).toBe(true);
    expect(dateRangeDays({ start: "2026-01-01", end: "2027-01-01" })).toBe(DATE_RANGE_MAX_DAYS);
    expect(parseDateRange("2026-01-01", "2027-01-02").ok).toBe(false);
  });
});

describe("dateRangeDays", () => {
  it("兩端都算", () => {
    expect(dateRangeDays({ start: "2026-12-17", end: "2026-12-17" })).toBe(1);
    expect(dateRangeDays({ start: "2026-11-20", end: "2026-12-03" })).toBe(14);
  });
});

describe("monthToDateRange", () => {
  it("回那個月的第一天到最後一天", () => {
    expect(monthToDateRange("2026-12")).toEqual({ start: "2026-12-01", end: "2026-12-31" });
    expect(monthToDateRange("2026-11")).toEqual({ start: "2026-11-01", end: "2026-11-30" });
    expect(monthToDateRange("2028-02")).toEqual({ start: "2028-02-01", end: "2028-02-29" });
  });

  it("格式不對回 null", () => {
    expect(monthToDateRange("2026-13")).toBeNull();
    expect(monthToDateRange("2026-1")).toBeNull();
    expect(monthToDateRange("")).toBeNull();
  });
});

describe("區間的顯示與檔名", () => {
  it("同一天只寫一次", () => {
    const day = { start: "2026-12-17", end: "2026-12-17" };
    expect(formatDateRange(day)).toBe("2026-12-17");
    expect(dateRangeSlug(day)).toBe("2026-12-17");
  });

  it("不同天寫起訖", () => {
    const trip = { start: "2026-11-20", end: "2026-12-03" };
    expect(formatDateRange(trip)).toBe("2026-11-20 ~ 2026-12-03");
    expect(dateRangeSlug(trip)).toBe("2026-11-20_2026-12-03");
  });

  it("匯出檔名帶起訖日", () => {
    const trip = { start: "2026-11-20", end: "2026-12-03" };
    expect(exportRangeFileName(trip, "csv")).toBe("報帳清單_2026-11-20_2026-12-03.csv");
    expect(exportRangeFileName(trip, "zip")).toBe("報帳憑證_2026-11-20_2026-12-03.zip");
  });
});
