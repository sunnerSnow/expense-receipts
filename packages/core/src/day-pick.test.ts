import { describe, expect, it } from "vitest";
import { summarizeDailySpend } from "./daily-limit";
import { pickForDailyLimit, type ReceiptForDayPick } from "./day-pick";

const RATES = { THB: 34 };
const row = (id: string, shop: string | null, amount: string, over: Partial<ReceiptForDayPick> = {}): ReceiptForDayPick => ({
  id,
  sellerName: shop,
  sellerNameZh: null,
  sellerTaxId: null,
  amount,
  currency: "USD",
  excluded: false,
  locked: false,
  ...over,
});

describe("pickForDailyLimit", () => {
  it("挑最接近上限的組合,不是從最大的開始拿", () => {
    const rows = [row("a", "Alpha", "60"), row("b", "Bravo", "50"), row("c", "Delta", "50")];
    expect(pickForDailyLimit(rows, 10_000, RATES)).toEqual(["a"]);
  });

  it("同一間店只留一張,金額不同、寫法不同也一樣,就算都放得下", () => {
    const rows = [
      row("a", "FamilyMart", "10"),
      row("b", "FAMILY MART", "20", { sellerTaxId: "0107536000633" }),
      row("c", "7-Eleven", "5", { sellerTaxId: "0107536000633" }),
    ];
    expect(pickForDailyLimit(rows, 10_000, RATES)).toEqual(["a"]);
  });

  it("沒有店名的無法判斷重複,各算各的", () => {
    expect(pickForDailyLimit([row("a", null, "10"), row("b", null, "10")], 10_000, RATES)).toEqual([]);
  });

  it("已經不列入的也拿來重新組合,結果跟現在怎麼勾無關", () => {
    const rows = [row("a", "Alpha", "60"), row("b", "Bravo", "50"), row("c", "Delta", "50")];
    for (const off of [[], ["b"], ["b", "c"], ["a", "b", "c"]]) {
      const now = rows.map((r) => ({ ...r, excluded: off.includes(r.id) }));
      expect(pickForDailyLimit(now, 10_000, RATES)).toEqual(["a"]);
    }
  });

  it("已匯出又不列入的不佔額度,也不擋同一間店", () => {
    const rows = [row("x", "Alpha", "90", { locked: true, excluded: true }), row("a", "Alpha", "80")];
    expect(pickForDailyLimit(rows, 10_000, RATES)).toEqual(["x"]);
  });

  it("已匯出的佔掉額度,同一間店也不再挑", () => {
    const rows = [
      row("x", "Alpha", "60", { locked: true }),
      row("a", "Alpha", "10"),
      row("b", "Bravo", "50"),
      row("c", "Delta", "30"),
    ];
    expect(pickForDailyLimit(rows, 10_000, RATES)).toEqual(["a", "b"]);
  });

  it("沒有金額或查不到匯率的維持原樣", () => {
    const rows = [row("a", "Alpha", "10"), row("b", "Bravo", "0"), row("c", "Delta", "99", { currency: "XXX" })];
    expect(pickForDailyLimit(rows, 1_000, RATES)).toEqual([]);
    expect(pickForDailyLimit(rows.map((r) => ({ ...r, excluded: r.id !== "a" })), 1_000, RATES)).toEqual(["b", "c"]);
  });

  it("一張都放不進上限時不建議", () => {
    expect(pickForDailyLimit([row("a", "Alpha", "200")], 10_000, RATES)).toBeNull();
    expect(pickForDailyLimit([], 10_000, RATES)).toBeNull();
  });

  it("剛好等於上限可以;外幣換算後的合計不會超過上限", () => {
    expect(pickForDailyLimit([row("a", "Alpha", "3400", { currency: "THB" })], 10_000, RATES)).toEqual([]);
    const names = ["Alpha", "Bravo", "Delta", "Hotel", "India", "Kilos", "Lemon", "Mango", "Noble", "Oscar", "Quebec", "Romeo"];
    for (const limit of [1_000, 3_333, 7_001, 5_000_000]) {
      const rows = names.map((n, i) => row(n, n, String(101.37 * (i + 1)), { currency: i % 2 ? "THB" : "USD" }));
      const drop = pickForDailyLimit(rows, limit, RATES) ?? names;
      const [day] = summarizeDailySpend(
        rows.map((r) => ({ ...r, invoiceDate: "2026-12-10", excludedFromReport: drop.includes(r.id) })),
        limit,
        { "2026-12-10": RATES },
      );
      expect(day?.isOver).toBe(false);
    }
  });
});
