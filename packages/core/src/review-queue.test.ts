import { describe, expect, it } from "vitest";
import { buildReviewDays, type ReviewReceipt } from "./review-queue";

function rec(id: string, over: Partial<ReviewReceipt> = {}): ReviewReceipt {
  return {
    id,
    status: "pending_review",
    invoiceDate: "2026-12-02",
    invoiceNumber: null,
    sellerName: "Brassica Doughnuts",
    sellerNameZh: null,
    sellerTaxId: null,
    currency: "THB",
    amount: "220.00",
    recognitionStatus: "succeeded",
    recognitionWarnings: null,
    excludedFromReport: false,
    ...over,
  };
}

const flat = (list: ReviewReceipt[]) =>
  buildReviewDays(list).flatMap((d) => d.shops.flatMap((s) => s.items));
const byId = (list: ReviewReceipt[], id: string) => flat(list).find((i) => i.receipt.id === id);

describe("buildReviewDays", () => {
  it("沒日期的最上面,日期新的在前,同一天依商店排,沒店名的最後", () => {
    const days = buildReviewDays([
      rec("a", { invoiceDate: "2026-12-01" }),
      rec("b", { sellerName: null }),
      rec("c", { sellerName: "Zebra Cafe" }),
      rec("d", { sellerName: "Apple Shop" }),
      rec("e", { invoiceDate: null }),
    ]);
    expect(days.map((d) => d.date)).toEqual([null, "2026-12-02", "2026-12-01"]);
    expect(days[1]?.shops.map((s) => s.name?.sellerName ?? null)).toEqual(["Apple Shop", "Zebra Cafe", null]);
  });

  it("同日同店同金額:每一張都標疑似重複,不算沒有疑問", () => {
    const list = [rec("a"), rec("b", { sellerName: "BRASSICA DOUGHNUTS" })];
    for (const item of flat(list)) expect(item).toMatchObject({ duplicate: "same-amount", isClean: false });
  });

  it("跟已確認的同金額也算疑似重複;已確認的列在對照裡", () => {
    const list = [rec("a"), rec("b", { status: "confirmed" })];
    expect(byId(list, "a")?.duplicate).toBe("same-amount");
    expect(buildReviewDays(list)[0]?.shops[0]?.settled.map((r) => r.id)).toEqual(["b"]);
  });

  it("號碼不同的兩張同價發票不是重複;有一張沒號碼時才懷疑", () => {
    const two = [rec("a", { invoiceNumber: "AB11111111" }), rec("b", { invoiceNumber: "AB11111112" })];
    for (const item of flat(two)) expect(item.duplicate).toBe("same-shop");
    for (const item of flat([...two, rec("c")])) expect(item.duplicate).toBe("same-amount");
  });

  it("同日同店不同金額只提醒;幣別不同不算同金額", () => {
    const list = [rec("a"), rec("b", { amount: "255.00" }), rec("c", { currency: "TWD" })];
    for (const item of flat(list)) expect(item).toMatchObject({ duplicate: "same-shop" });
  });

  it("不同天、不列入報帳的不算重複", () => {
    expect(byId([rec("a"), rec("b", { invoiceDate: "2026-12-03" })], "a")?.duplicate).toBeNull();
    const list = [rec("a"), rec("b", { excludedFromReport: true })];
    expect(byId(list, "a")).toMatchObject({ duplicate: null, isClean: true });
  });

  it("標成不列入報帳的不用再審,只列在同一天的對照裡", () => {
    const [day] = buildReviewDays([rec("a"), rec("b", { excludedFromReport: true })]);
    expect(day?.shops[0]?.items.map((i) => i.receipt.id)).toEqual(["a"]);
    expect(day?.shops[0]?.settled.map((r) => r.id)).toEqual(["b"]);
    expect(buildReviewDays([rec("b", { excludedFromReport: true })])).toEqual([]);
    const [undated] = buildReviewDays([
      rec("a", { invoiceDate: null }),
      rec("b", { invoiceDate: null, excludedFromReport: true }),
    ]);
    expect(undated?.shops[0]?.settled).toEqual([]);
  });

  it("沒日期的不比重複;缺資料或 AI 有提示的不算乾淨", () => {
    const list = [rec("a", { invoiceDate: null }), rec("b", { invoiceDate: null })];
    expect(byId(list, "b")).toMatchObject({ duplicate: null, isClean: false });
    expect(byId(list, "b")?.blocker).toContain("日期");
    expect(byId([rec("a", { recognitionWarnings: ["請核對"] })], "a")?.isClean).toBe(false);
  });

  it("店名寫法不同時標出來,代表名用人確認過的;整間都確認過的不列", () => {
    const [day] = buildReviewDays([
      rec("a", { sellerName: "BRASSICA DOUGHNUTS" }),
      rec("b", { status: "confirmed", amount: "10.00" }),
      rec("c", { status: "confirmed", sellerName: "Other Place" }),
    ]);
    expect(day?.shops).toHaveLength(1);
    expect(day?.shops[0]).toMatchObject({ hasNameVariants: true, name: { sellerName: "Brassica Doughnuts" } });
    expect(day?.shops[0]?.renamable.map((r) => r.id)).toEqual(["a"]);
  });

  it("店名一樣、中文名不同的可以統一;沒有店名的不算沒有疑問", () => {
    const [day] = buildReviewDays([
      rec("a", { sellerName: "Gindaco", sellerNameZh: "銀章魚燒" }),
      rec("b", { sellerName: "Gindaco", sellerNameZh: "築地銀章魚燒", amount: "10.00" }),
    ]);
    expect(day?.shops[0]).toMatchObject({ name: { sellerNameZh: "銀章魚燒" }, renamable: [{ id: "b" }] });
    expect(byId([rec("a", { sellerName: null })], "a")?.isClean).toBe(false);
    // 重新辨識失敗的還留著舊內容,不能一鍵入帳
    expect(byId([rec("a", { recognitionStatus: "failed" })], "a")?.isClean).toBe(false);
  });

  it("沒把握是同一間的不建議改短;已匯出的不能改", () => {
    const [weak] = buildReviewDays([rec("a", { sellerName: "Cafe" }), rec("b", { sellerName: "Cafe Amazon" })]);
    expect(weak?.shops[0]).toMatchObject({ hasNameVariants: true, renamable: [] });
    const [exported] = buildReviewDays([
      rec("a", { status: "exported", sellerName: "BRASSICA DOUGHNUTS" }),
      rec("b", { status: "confirmed" }),
      rec("c"),
    ]);
    expect(exported?.shops[0]?.renamable).toEqual([]);
  });
});
