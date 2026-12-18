import { describe, expect, it } from "vitest";
import {
  parseDailyLimit,
  summarizeDailySpend,
  totalsByCurrency,
  type ReceiptForDailyLimit,
} from "./daily-limit";

function r(
  invoiceDate: string | null,
  amount: string,
  extra: Partial<ReceiptForDailyLimit> = {},
): ReceiptForDailyLimit {
  return { invoiceDate, amount, currency: "TWD", excludedFromReport: false, ...extra };
}

describe("summarizeDailySpend", () => {
  it("依日期分組加總,由新到舊排序", () => {
    const days = summarizeDailySpend(
      [r("2026-12-08", "1490"), r("2026-12-10", "205.50"), r("2026-12-08", "10")],
      null,
    );
    expect(days.map((d) => [d.date, d.totalCents, d.count])).toEqual([
      ["2026-12-10", 20550, 1],
      ["2026-12-08", 150000, 2],
    ]);
  });

  it("超過上限的那一天標成超過,並算出超出金額", () => {
    const [day] = summarizeDailySpend([r("2026-12-10", "3000"), r("2026-12-10", "1350")], 400000);
    expect(day).toMatchObject({ totalCents: 435000, isOver: true, overCents: 35000 });
  });

  it("剛好等於上限不算超過", () => {
    const [day] = summarizeDailySpend([r("2026-12-10", "4000")], 400000);
    expect(day).toMatchObject({ isOver: false, overCents: 0 });
  });

  it("不列入報帳的單據不算進合計 —— 剔掉之後就回到上限內", () => {
    const [day] = summarizeDailySpend(
      [r("2026-12-10", "3000"), r("2026-12-10", "1350", { excludedFromReport: true })],
      400000,
    );
    expect(day).toMatchObject({
      count: 2,
      totalCents: 300000,
      excludedCents: 135000,
      isOver: false,
    });
  });

  it("外幣不換算、不計入當日合計,只記張數", () => {
    const [day] = summarizeDailySpend(
      [
        r("2026-12-03", "340", { currency: "THB" }),
        r("2026-12-03", "9999", { currency: "thb", excludedFromReport: true }),
        r("2026-12-03", "100"),
      ],
      400000,
    );
    expect(day).toMatchObject({ count: 3, totalCents: 10000, foreignCount: 1, isOver: false });
  });

  it("空幣別視為台幣", () => {
    const [day] = summarizeDailySpend([r("2026-12-03", "100", { currency: "" })], null);
    expect(day?.totalCents).toBe(10000);
  });

  it("沒設上限時沒有任何一天算超過", () => {
    const [day] = summarizeDailySpend([r("2026-12-10", "999999")], null);
    expect(day).toMatchObject({ isOver: false, overCents: 0 });
  });

  it("沒有日期的單據不屬於任何一天", () => {
    expect(summarizeDailySpend([r(null, "500")], 400000)).toEqual([]);
  });
});

describe("parseDailyLimit", () => {
  it("接受整數、小數與千分位", () => {
    expect(parseDailyLimit("4000")).toEqual({ ok: true, cents: 400000 });
    expect(parseDailyLimit(" 4,000.50 ")).toEqual({ ok: true, cents: 400050 });
  });

  it("留空表示不設上限", () => {
    expect(parseDailyLimit("  ")).toEqual({ ok: true, cents: null });
  });

  it("拒絕 0、負數、非數字與過大的數字", () => {
    for (const bad of ["0", "-5", "abc", "4000.123", "1000001"]) {
      expect(parseDailyLimit(bad).ok).toBe(false);
    }
  });

  it("上界本身可以接受", () => {
    expect(parseDailyLimit("1000000")).toEqual({ ok: true, cents: 100_000_000 });
  });
});

describe("外幣合計", () => {
  const thb = { currency: "THB" };

  it("每天的外幣依幣別各自加總,不列入的不算,也不跟上限比", () => {
    const [day] = summarizeDailySpend(
      [
        r("2026-09-07", "145", thb),
        r("2026-09-07", "1410.50", { currency: "thb " }),
        r("2026-09-07", "900", { currency: "THB", excludedFromReport: true }),
        r("2026-09-07", "20", { currency: "USD" }),
        r("2026-09-07", "300"),
      ],
      10000,
    );
    expect(day?.foreignTotals).toEqual([
      { currency: "THB", cents: 155550 },
      { currency: "USD", cents: 2000 },
    ]);
    // 上限只跟台幣比:泰銖再多也不算超過
    expect(day).toMatchObject({ totalCents: 30000, isOver: true, overCents: 20000, foreignCount: 3 });
  });

  it("沒有外幣的日子是空陣列", () => {
    const [day] = summarizeDailySpend([r("2026-12-10", "100")], null);
    expect(day?.foreignTotals).toEqual([]);
  });

  it("totalsByCurrency:跨天加總,台幣在前、外幣依代碼排序", () => {
    const days = summarizeDailySpend(
      [r("2026-09-06", "1410", thb), r("2026-09-07", "145", thb), r("2026-09-07", "50"), r("2026-09-07", "9", { currency: "JPY" })],
      null,
    );
    expect(totalsByCurrency(days)).toEqual([
      { currency: "TWD", cents: 5000 },
      { currency: "JPY", cents: 900 },
      { currency: "THB", cents: 155500 },
    ]);
  });

  it("totalsByCurrency:只有外幣時不列台幣 0;什麼都沒有時回台幣 0", () => {
    const days = summarizeDailySpend([r("2026-09-07", "145", thb)], null);
    expect(totalsByCurrency(days)).toEqual([{ currency: "THB", cents: 14500 }]);
    expect(totalsByCurrency([])).toEqual([{ currency: "TWD", cents: 0 }]);
  });
});
