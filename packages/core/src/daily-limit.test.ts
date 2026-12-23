import { describe, expect, it } from "vitest";
import {
  isCurrencyCode,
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
const D = "2026-12-10";
/** 好算的假匯率:1 美金 = 32 台幣 = 34 泰銖 */
const RATES = { [D]: { TWD: 32, THB: 34 } };
/** 上限 100 美金 */
const LIMIT = 10000;

describe("summarizeDailySpend", () => {
  it("依日期分組加總,由新到舊排序", () => {
    const days = summarizeDailySpend(
      [r("2026-12-08", "1490"), r(D, "205.50"), r("2026-12-08", "10")],
      null,
      {},
    );
    expect(days.map((d) => [d.date, d.currencies[0]?.totalCents, d.count])).toEqual([
      [D, 20550, 1],
      ["2026-12-08", 150000, 2],
    ]);
  });

  it("不同幣別各自換成美金再加總,跟同一個上限比", () => {
    // 1600 台幣 = 50 美金、1870 泰銖 = 55 美金:分開看都沒超過,加起來超過 5 美金
    const [day] = summarizeDailySpend([r(D, "1600"), r(D, "1870", thb)], LIMIT, RATES);
    expect(day).toMatchObject({ usdCents: 10500, overCents: 500, isOver: true, isUncertain: false });
    expect(day?.currencies).toEqual([
      { currency: "TWD", totalCents: 160000, excludedCents: 0, usdCents: 5000 },
      { currency: "THB", totalCents: 187000, excludedCents: 0, usdCents: 5500 },
    ]);
  });

  it("超出的金額換回當天每個原幣;剔掉那麼多就剛好回到上限內", () => {
    const list = [r(D, "1600"), r(D, "1870", thb), r(D, "1", { currency: "USD" }), r(D, "9", { currency: "LAK" })];
    const [day] = summarizeDailySpend(list, LIMIT, RATES);
    // 超出 6 美金 = 192 台幣 = 204 泰銖;美金不重複列,查不到匯率的不列
    expect(day?.overByCurrency).toEqual([
      { currency: "TWD", cents: 19200 },
      { currency: "THB", cents: 20400 },
    ]);
    const [ok] = summarizeDailySpend([r(D, "1600"), r(D, "1666", thb), r(D, "1", { currency: "USD" })], LIMIT, RATES);
    expect(ok).toMatchObject({ isOver: false, overByCurrency: [] });
  });

  it("不會因為美金四捨五入而多說或少說", () => {
    // 上限 100 美金 = 3400 泰銖:3850 就是超出 450,不是 13.24 × 34 = 450.16
    const [day] = summarizeDailySpend([r(D, "3850", thb)], LIMIT, RATES);
    expect(day).toMatchObject({ overCents: 1324, overByCurrency: [{ currency: "THB", cents: 45000 }] });
  });

  it("照著剔掉那麼多,一定回到上限內", () => {
    for (const [thbRate, twdRate] of [[31.4567, 32.119], [0.77, 1450.5], [34, 32]] as const) {
      const rates = { [D]: { THB: thbRate, TWD: twdRate } };
      for (let i = 1; i <= 40; i += 1) {
        const amounts = { THB: Math.round(thbRate * (6000 + i * 137)), TWD: Math.round(twdRate * (5000 + i * 91)) };
        const day = (a: typeof amounts) =>
          summarizeDailySpend(
            [r(D, (a.THB / 100).toFixed(2), thb), r(D, (a.TWD / 100).toFixed(2))],
            LIMIT,
            rates,
          )[0];
        for (const { currency, cents } of day(amounts)?.overByCurrency ?? []) {
          const key = currency as "THB" | "TWD";
          if (cents > amounts[key]) continue;
          expect(day({ ...amounts, [key]: amounts[key] - cents })?.isOver).toBe(false);
        }
      }
    }
  });

  it("整個幣別剔光也不夠的不列;每個都不夠時全列", () => {
    const [day] = summarizeDailySpend([r(D, "32"), r(D, "6800", thb)], LIMIT, RATES);
    expect(day?.overByCurrency).toEqual([{ currency: "THB", cents: 343400 }]);
    const [both] = summarizeDailySpend([r(D, "8000"), r(D, "8500", thb)], LIMIT, RATES);
    expect(both?.overByCurrency.map((o) => o.currency)).toEqual(["TWD", "THB"]);
  });

  it("用單據當天的匯率,不是別天的", () => {
    const days = summarizeDailySpend(
      [r("2026-12-09", "3400", thb), r(D, "3400", thb)],
      LIMIT,
      { "2026-12-09": { THB: 30 }, [D]: { THB: 34 } },
    );
    expect(days.map((d) => [d.date, d.usdCents, d.isOver])).toEqual([
      [D, 10000, false], // 剛好等於上限不算超過
      ["2026-12-09", 11333, true],
    ]);
  });

  it("不列入報帳的單據不算進合計 —— 剔掉之後就回到上限內", () => {
    const [day] = summarizeDailySpend(
      [r(D, "3200"), r(D, "340", { ...thb, excludedFromReport: true })],
      LIMIT,
      RATES,
    );
    expect(day).toMatchObject({ count: 2, usdCents: 10000, isOver: false });
    expect(day?.currencies[1]).toMatchObject({ totalCents: 0, excludedCents: 34000 });
  });

  it("查不到匯率:不當成 0,標成無法確定", () => {
    const [day] = summarizeDailySpend([r(D, "320"), r(D, "9999", { currency: "LAK" })], LIMIT, RATES);
    expect(day).toMatchObject({ usdCents: 1000, missingRates: ["LAK"], isOver: false, isUncertain: true });
  });

  it("算得到的部分已經超過時就是超過,不必等查不到的那個幣別", () => {
    const [day] = summarizeDailySpend([r(D, "6400"), r(D, "1", { currency: "LAK" })], LIMIT, RATES);
    expect(day).toMatchObject({ isOver: true, isUncertain: false });
  });

  it("查不到匯率的單據全部不列入時,就沒有不確定", () => {
    const [day] = summarizeDailySpend(
      [r(D, "9999", { currency: "LAK", excludedFromReport: true })],
      LIMIT,
      RATES,
    );
    expect(day).toMatchObject({ missingRates: [], isUncertain: false });
  });

  it("沒有日期的單據不屬於任何一天", () => {
    expect(summarizeDailySpend([r(null, "9999")], LIMIT, RATES)).toEqual([]);
  });

  it("沒設上限:照樣有合計,但沒有哪一天算超過", () => {
    const [day] = summarizeDailySpend([r(D, "999999")], null, RATES);
    expect(day).toMatchObject({ limitCents: null, overCents: 0, isOver: false, isUncertain: false });
  });

  it("幣別順序:台幣在前,其餘依代碼排序;空幣別當台幣", () => {
    const [day] = summarizeDailySpend(
      [r(D, "1", { currency: "USD" }), r(D, "1", { currency: "JPY" }), r(D, "1", { currency: "" })],
      null,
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
      null,
      {},
    );
    expect(totalsByCurrency(days)).toEqual([
      { currency: "TWD", cents: 5000 },
      { currency: "JPY", cents: 900 },
      { currency: "THB", cents: 155500 },
    ]);
  });

  it("只有外幣時不列台幣 0;什麼都沒有時回台幣 0", () => {
    const days = summarizeDailySpend([r("2026-09-07", "145", thb)], null, {});
    expect(totalsByCurrency(days)).toEqual([{ currency: "THB", cents: 14500 }]);
    expect(totalsByCurrency([])).toEqual([{ currency: "TWD", cents: 0 }]);
  });

  it("整個幣別都被勾成不列入時,那個幣別不列", () => {
    const days = summarizeDailySpend(
      [r("2026-09-07", "100", { excludedFromReport: true }), r("2026-09-07", "145", thb)],
      null,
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
