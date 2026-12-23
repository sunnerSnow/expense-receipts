import { describe, expect, it } from "vitest";
import { pickRate, shiftDate, shouldRecheckRate, toUsdCents } from "./exchange-rate";

describe("toUsdCents", () => {
  it("用 1 美金等於多少外幣換算,四捨五入到分", () => {
    expect(toUsdCents(34000, "THB", { THB: 34 })).toBe(1000);
    expect(toUsdCents(100000, "TWD", { TWD: 32.963 })).toBe(3034);
  });

  it("美金不用匯率", () => {
    expect(toUsdCents(1234, "USD", {})).toBe(1234);
  });

  it("沒有匯率回 null,不當成 0", () => {
    expect(toUsdCents(1234, "THB", {})).toBeNull();
    expect(toUsdCents(1234, "THB", { THB: 0 })).toBeNull();
  });
});

describe("pickRate", () => {
  const quotes = [
    { date: "2026-12-04", perUsd: 33.9 },
    { date: "2026-12-07", perUsd: 33.8 },
  ];

  it("當天有就用當天", () => {
    expect(pickRate(quotes, "2026-12-07")?.perUsd).toBe(33.8);
  });

  it("當天沒有就用之前最近的一筆,不用之後的", () => {
    expect(pickRate(quotes, "2026-12-06")).toEqual({ date: "2026-12-04", perUsd: 33.9 });
    expect(pickRate(quotes, "2026-12-03")).toBeNull();
  });

  it("太久以前的不算;不合理的數字略過", () => {
    expect(pickRate(quotes, "2027-01-20")).toBeNull();
    expect(pickRate([{ date: "2026-12-07", perUsd: 0 }], "2026-12-07")).toBeNull();
  });
});

describe("shouldRecheckRate", () => {
  const date = "2026-12-22";
  const fetchedAt = new Date("2026-12-22T04:00:00Z");

  it("已經是當天的匯率就不用再查", () => {
    expect(shouldRecheckRate({ date, rateDate: date, fetchedAt }, new Date("2026-12-24T00:00:00Z"))).toBe(false);
  });

  it("當天查到的是前一天的匯率:隔幾小時再查", () => {
    const stored = { date, rateDate: "2026-12-21", fetchedAt };
    expect(shouldRecheckRate(stored, new Date("2026-12-22T05:00:00Z"))).toBe(false);
    expect(shouldRecheckRate(stored, new Date("2026-12-23T05:00:00Z"))).toBe(true);
  });

  it("過了幾天才查、還是只有更早的:那天是假日,不再查", () => {
    const stored = { date, rateDate: "2026-12-21", fetchedAt: new Date("2026-12-26T00:00:00Z") };
    expect(shouldRecheckRate(stored, new Date("2027-02-01T00:00:00Z"))).toBe(false);
  });
});

it("shiftDate 跨月、跨年", () => {
  expect(shiftDate("2026-12-31", 1)).toBe("2027-01-01");
  expect(shiftDate("2026-03-01", -1)).toBe("2026-02-28");
});
