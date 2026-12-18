import { describe, expect, it } from "vitest";
import {
  isCurrencyCode,
  limitCurrencies,
  normalizeCurrency,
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

const thb = { currency: "THB" };
const TWD_4000 = { TWD: 400000 };

describe("summarizeDailySpend", () => {
  it("依日期分組加總,由新到舊排序", () => {
    const days = summarizeDailySpend(
      [r("2026-12-08", "1490"), r("2026-12-10", "205.50"), r("2026-12-08", "10")],
      {},
    );
    expect(days.map((d) => [d.date, d.currencies[0]?.totalCents, d.count])).toEqual([
      ["2026-12-10", 20550, 1],
      ["2026-12-08", 150000, 2],
    ]);
  });

  it("超過上限的那一天標成超過,並算出超出金額", () => {
    const [day] = summarizeDailySpend([r("2026-12-10", "3000"), r("2026-12-10", "1350")], TWD_4000);
    expect(day?.isOver).toBe(true);
    expect(day?.currencies).toEqual([
      {
        currency: "TWD",
        totalCents: 435000,
        excludedCents: 0,
        limitCents: 400000,
        overCents: 35000,
        isOver: true,
      },
    ]);
  });

  it("剛好等於上限不算超過", () => {
    const [day] = summarizeDailySpend([r("2026-12-10", "4000")], TWD_4000);
    expect(day?.isOver).toBe(false);
    expect(day?.currencies[0]).toMatchObject({ isOver: false, overCents: 0 });
  });

  it("不列入報帳的單據不算進合計 —— 剔掉之後就回到上限內", () => {
    const [day] = summarizeDailySpend(
      [r("2026-12-10", "3000"), r("2026-12-10", "1350", { excludedFromReport: true })],
      TWD_4000,
    );
    expect(day).toMatchObject({ count: 2, isOver: false });
    expect(day?.currencies[0]).toMatchObject({ totalCents: 300000, excludedCents: 135000 });
  });

  it("沒有日期的單據不屬於任何一天", () => {
    expect(summarizeDailySpend([r(null, "9999")], TWD_4000)).toEqual([]);
  });

  it("沒設任何上限:照樣有合計,但沒有哪一天算超過", () => {
    const [day] = summarizeDailySpend([r("2026-12-10", "999999")], {});
    expect(day?.isOver).toBe(false);
    expect(day?.currencies[0]).toMatchObject({ totalCents: 99999900, limitCents: null, overCents: 0 });
  });
});

describe("summarizeDailySpend — 上限跟著單據的幣別走", () => {
  it("每個幣別跟自己的上限比,不換算、不互相影響", () => {
    const [day] = summarizeDailySpend(
      [
        r("2026-09-06", "1410", thb),
        r("2026-09-06", "300", { currency: " thb" }),
        r("2026-09-06", "250"),
      ],
      { TWD: 400000, THB: 150000 },
    );
    expect(day?.isOver).toBe(true);
    expect(day?.currencies).toEqual([
      { currency: "TWD", totalCents: 25000, excludedCents: 0, limitCents: 400000, overCents: 0, isOver: false },
      { currency: "THB", totalCents: 171000, excludedCents: 0, limitCents: 150000, overCents: 21000, isOver: true },
    ]);
  });

  it("台幣的上限不會套到外幣上:沒設上限的幣別不算超過", () => {
    const [day] = summarizeDailySpend([r("2026-09-07", "99999", thb)], TWD_4000);
    expect(day?.isOver).toBe(false);
    expect(day?.currencies).toEqual([
      { currency: "THB", totalCents: 9999900, excludedCents: 0, limitCents: null, overCents: 0, isOver: false },
    ]);
  });

  it("外幣勾成不列入之後,那個幣別就回到上限內", () => {
    const [day] = summarizeDailySpend(
      [r("2026-09-06", "1410", thb), r("2026-09-06", "300", { ...thb, excludedFromReport: true })],
      { THB: 150000 },
    );
    expect(day?.isOver).toBe(false);
    expect(day?.currencies[0]).toMatchObject({ totalCents: 141000, excludedCents: 30000 });
  });

  it("幣別順序:台幣在前,其餘依代碼排序;空幣別當台幣", () => {
    const [day] = summarizeDailySpend(
      [r("2026-09-07", "1", { currency: "USD" }), r("2026-09-07", "1", { currency: "JPY" }), r("2026-09-07", "1", { currency: "" })],
      {},
    );
    expect(day?.currencies.map((c) => c.currency)).toEqual(["TWD", "JPY", "USD"]);
  });
});

describe("totalsByCurrency", () => {
  it("跨天加總,台幣在前、外幣依代碼排序", () => {
    const days = summarizeDailySpend(
      [
        r("2026-09-06", "1410", thb),
        r("2026-09-07", "145", thb),
        r("2026-09-07", "50"),
        r("2026-09-07", "9", { currency: "JPY" }),
      ],
      {},
    );
    expect(totalsByCurrency(days)).toEqual([
      { currency: "TWD", cents: 5000 },
      { currency: "JPY", cents: 900 },
      { currency: "THB", cents: 155500 },
    ]);
  });

  it("只有外幣時不列台幣 0;什麼都沒有時回台幣 0", () => {
    const days = summarizeDailySpend([r("2026-09-07", "145", thb)], {});
    expect(totalsByCurrency(days)).toEqual([{ currency: "THB", cents: 14500 }]);
    expect(totalsByCurrency([])).toEqual([{ currency: "TWD", cents: 0 }]);
  });

  it("整個幣別都被勾成不列入時,那個幣別不列", () => {
    const days = summarizeDailySpend(
      [r("2026-09-07", "100", { excludedFromReport: true }), r("2026-09-07", "145", thb)],
      {},
    );
    expect(totalsByCurrency(days)).toEqual([{ currency: "THB", cents: 14500 }]);
  });
});

describe("幣別代碼", () => {
  it("isCurrencyCode 只認三個大寫英文字母", () => {
    expect(isCurrencyCode("THB")).toBe(true);
    for (const bad of ["thb", "TH", "THBX", "T1B", "", "NT$"]) expect(isCurrencyCode(bad)).toBe(false);
  });

  it("normalizeCurrency:去空白、轉大寫,空的當台幣", () => {
    expect(normalizeCurrency(" thb ")).toBe("THB");
    expect(normalizeCurrency("")).toBe("TWD");
  });

  it("limitCurrencies:台幣、設過上限的、單據上出現過的,不重複、不列怪代碼", () => {
    expect(limitCurrencies({ JPY: 100 }, ["thb", "THB", "", "??", "USD"])).toEqual([
      "TWD",
      "JPY",
      "THB",
      "USD",
    ]);
    expect(limitCurrencies({}, [])).toEqual(["TWD"]);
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
