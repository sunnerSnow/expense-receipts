import { describe, expect, it } from "vitest";
import {
  canUnifyShopName,
  cleanShopName,
  groupByShop,
  matchShop,
  pickShopName,
  resolveShopName,
  sortByDateAndShop,
  type ShopIdentity,
} from "./shop";

const shop = (sellerName: string | null, sellerTaxId: string | null = null, sellerNameZh: string | null = null) => ({
  sellerName,
  sellerTaxId,
  sellerNameZh,
});
const known = (name: string, count: number, confirmedCount: number, zh: string | null = null) => ({
  ...shop(name, null, zh),
  count,
  confirmedCount,
});

const SEVEN = "0107542000011";

describe("matchShop", () => {
  it("分店不分:店號、地址不同,統編漏一位,仍是同一間", () => {
    expect(
      matchShop(
        shop("CP ALL,7-Eleven เลียบชายหาดจอมเทียน(24283)", SEVEN),
        shop("CP ALL,7-Eleven ชายหาดจอมเทียนซอย (15534)", "010754200011"),
      ),
    ).not.toBeNull();
    expect(matchShop(shop("7-Eleven", SEVEN), shop("CP ALL,7-Eleven ปากซอย(06525)", SEVEN))).toBe("strong");
    expect(matchShop(shop("7-Eleven"), shop("7-Eleven (24283)"))).toBe("strong");
  });

  it("同統編的不同品牌不算確定同一間,辨識時不會被改名;認錯一個字的仍然是", () => {
    for (const [a, b] of [["麻辣火鍋", "石頭火鍋"], ["西堤牛排", "原燒牛排"], ["原味牛肉麵", "老董牛肉麵"]] as const) {
      expect(matchShop(shop(a, "12345678"), shop(b, "12345678"))).toBe("weak");
      const list = [{ ...known(a, 5, 5), sellerTaxId: "12345678" }];
      expect(resolveShopName(shop(b, "12345678"), list)?.sellerName).toBe(b);
    }
    expect(matchShop(shop("大安牛肉麵", "12345678"), shop("大安牛肉面", "12345678"))).toBe("strong");
  });

  it("原文店名一樣就是同一間,分店統編不同也算", () => {
    expect(matchShop(shop("老王牛肉麵", "11111111"), shop("老王牛肉麵", "22222222"))).toBe("strong");
  });

  it("大小寫、標點、公司型態不算差異;認錯字要有統編佐證才確定", () => {
    expect(matchShop(shop("Miracle Planet"), shop("MIRACLE PLANET CO., LTD."))).toBe("strong");
    expect(matchShop(shop("Teraoka Gyoza Emphere"), shop("TERAOKA GYOZA EMSPHERE"))).toBe("weak");
    expect(matchShop(shop("Teraoka Gyoza Emphere", SEVEN), shop("TERAOKA GYOZA EMSPHERE", SEVEN))).toBe("strong");
  });

  it("共用統編、名稱互相包含的不同店也不改名、不建議統一,代表名用多數", () => {
    const cafe = { ...known("Cafe", 1, 0), sellerTaxId: SEVEN };
    const amazon = { ...known("Cafe Amazon", 10, 10), sellerTaxId: SEVEN };
    expect(resolveShopName(shop("Cafe Amazon", SEVEN), [cafe])?.sellerName).toBe("Cafe Amazon");
    expect(pickShopName([amazon, cafe])?.sellerName).toBe("Cafe Amazon");
    expect(canUnifyShopName(amazon, { sellerName: "Cafe", sellerNameZh: null }, [amazon, cafe])).toBe(false);
    expect(matchShop(shop("Co-op"), shop("OP"))).not.toBe("strong");
  });

  it("第一次去的店,名稱跟去過的很像也不會被改名", () => {
    for (const [old, fresh] of [["Sushi", "Sushiro"], ["大安牛肉麵", "新大安牛肉麵"], ["Amazon", "Amazonia"]] as const) {
      expect(resolveShopName(shop(fresh), [known(old, 9, 9)])?.sellerName).toBe(fresh);
    }
  });

  it("只剩招牌名的 KFC 跟帶商場名的對得上,但不自動改", () => {
    expect(matchShop(shop("KFC"), shop("KFC EMSPHERE"))).toBe("weak");
  });

  it("多印了公司名、或只有中文名對得上:只提醒,不自動改名", () => {
    expect(matchShop(shop("KFC EMSPHERE"), shop("RDCL-KFC 83169 KFC EMSPHERE", "0105558094825"))).toBe("weak");
    expect(matchShop(shop("ร้านผัดไทย", null, "築地銀章魚燒"), shop("Gindaco", null, "銀章魚燒"))).toBe("weak");
  });

  it("同一家公司的不同店名(統編一樣、名字不像)只算 weak", () => {
    expect(matchShop(shop("Noodle House", SEVEN), shop("Coffee Corner", SEVEN))).toBe("weak");
  });

  it("同一個商場裡的不同店、號碼不同的店不會自動當成同一間", () => {
    expect(matchShop(shop("KFC EMSPHERE"), shop("Gindaco EmSphere"))).toBeNull();
    expect(matchShop(shop("Siam Hotel 1"), shop("Siam Hotel 2"))).not.toBe("strong");
  });

  it("台灣統編差一碼是不同公司;什麼都沒有的不比", () => {
    expect(matchShop(shop("大安文具", "12345678"), shop("信義書局", "12345679"))).toBeNull();
    expect(matchShop(shop(null), shop(null))).toBeNull();
  });
});

describe("groupByShop", () => {
  it("同一品牌的不同分店在同一組,別家分開", () => {
    const groups = groupByShop([
      shop("CP ALL,7-Eleven จอมเทียน(24283)", SEVEN),
      shop("KFC EMSPHERE"),
      shop("7-Eleven", SEVEN),
      shop("CP ALL,7-Eleven ปากซอย(23254)", SEVEN),
    ]);
    expect(groups.map((g) => g.length)).toEqual([3, 1]);
  });
});

describe("sortByDateAndShop", () => {
  const on = (invoiceDate: string | null, name: string | null, zh: string | null = null) => ({
    ...shop(name, null, zh),
    invoiceDate,
  });
  const names = (list: { invoiceDate: string | null; sellerName: string | null }[]) =>
    list.map((r) => `${r.invoiceDate?.slice(8) ?? "-"} ${r.sellerName ?? "-"}`);

  it("日期照方向排,同一天依商店排、同店排在一起,沒店名的最後;沒日期的最前面", () => {
    const list = [on("2026-12-01", "KFC"), on("2026-12-02", "Zebra"), on("2026-12-02", null), on("2026-12-02", "Apple"), on("2026-12-02", "ZEBRA"), on(null, "X")];
    expect(names(sortByDateAndShop(list, "desc"))).toEqual(["- X", "02 Apple", "02 Zebra", "02 ZEBRA", "02 -", "01 KFC"]);
    expect(names(sortByDateAndShop(list, "asc"))[1]).toBe("01 KFC");
    expect(sortByDateAndShop([], "asc")).toEqual([]);
  });

  it("同一間店裡維持傳進來的順序,不管大小寫", () => {
    const day = "2026-12-02";
    for (const list of [["ZEBRA", "Zebra", "ZEBRA"], ["Zebra", "ZEBRA", "Zebra"]]) {
      const sorted = sortByDateAndShop([...list.map((n) => on(day, n)), on(day, "Apple")], "asc");
      expect(sorted.map((r) => r.sellerName)).toEqual(["Apple", ...list]);
    }
  });

  it("同一間店的兩種寫法之間不會夾進另一家相似的店,也沒有漏掉或重複", () => {
    const tax = (name: string) => ({ ...on("2026-12-02", name), sellerTaxId: SEVEN });
    const list = [tax("Siam Kitchen"), tax("Siam Paragon Food"), tax("Slam Kitchen")];
    for (const input of [list, [...list].reverse()]) {
      const order = sortByDateAndShop(input, "asc").map((r) => r.sellerName);
      expect(order).toHaveLength(3);
      expect(Math.abs(order.indexOf("Siam Kitchen") - order.indexOf("Slam Kitchen"))).toBe(1);
      expect(order).toContain("Siam Paragon Food");
    }
  });

  it("不列入報帳的移到當天最下面", () => {
    const day = "2026-12-02";
    const sorted = sortByDateAndShop(
      [{ ...on(day, "Apple"), excludedFromReport: true }, on(day, "Zebra"), on("2026-12-01", "Mango")],
      "desc",
    );
    expect(sorted.map((r) => r.sellerName)).toEqual(["Zebra", "Apple", "Mango"]);
  });

  it("中文名一樣的不同店也不會交錯", () => {
    const day = "2026-12-02";
    const list = [on(day, "7-Eleven", "便利商店"), on(day, "FamilyMart", "便利商店"), on(day, "7-Eleven", "便利商店")];
    expect(names(sortByDateAndShop(list, "asc"))).toEqual(["02 7-Eleven", "02 7-Eleven", "02 FamilyMart"]);
  });
});

describe("cleanShopName", () => {
  it("去掉店號;店名夾在公司名與地址中間時只留店名", () => {
    expect(cleanShopName(shop("CP ALL,7-Eleven เลียบชายหาด(24283)", null, "7-Eleven"))).toEqual({
      sellerName: "7-Eleven",
      sellerNameZh: null,
    });
    expect(cleanShopName(shop("Bear House (06525)", null, "熊屋"))).toEqual({
      sellerName: "Bear House",
      sellerNameZh: "熊屋",
    });
    expect(cleanShopName(shop("KHIRI Thai Tea (Ems)"))?.sellerName).toBe("KHIRI Thai Tea (Ems)");
    expect(cleanShopName(shop("大安牛肉麵", null, "牛肉麵"))?.sellerName).toBe("大安牛肉麵");
    expect(cleanShopName(shop(null))).toBeNull();
  });
});

describe("canUnifyShopName", () => {
  const can = (from: ShopIdentity, to: ShopIdentity, others: ShopIdentity[] = []) =>
    canUnifyShopName(from, { sellerName: to.sellerName ?? "", sellerNameZh: null }, [from, to, ...others]);

  it("確定同一間才可以改短;沒把握的要店名互相包含、中文名也一樣才建議", () => {
    expect(can(shop("CP ALL,7-Eleven ปากซอย", SEVEN), shop("7-Eleven", SEVEN))).toBe(true);
    expect(can(shop("Cafe Amazon"), shop("Cafe"))).toBe(false);
    // 中文名也一樣:多出來的是公司名
    const kfc = shop("KFC EMSPHERE", null, "肯德基");
    expect(can(shop("RDCL-KFC 83169 KFC EMSPHERE", "0105558094825", "肯德基"), kfc)).toBe(true);
    // 店名不同就各自保留,即使統編或中文名一樣
    expect(can(shop("春水堂", "12345678"), shop("鼎泰豐", "12345678"))).toBe(false);
    expect(can(shop("FamilyMart", null, "便利商店"), shop("7-Eleven", null, "便利商店"))).toBe(false);
  });

  it("單據原文都帶著公司名與地址時,跟代表的店名比", () => {
    const a = shop("CP ALL,7-Eleven เลียบชายหาดจอมเทียน(24283)", SEVEN, "7-Eleven");
    const b = shop("CP ALL,7-Eleven ชายหาดจอมเทียนซอย (15534)", SEVEN, "7-Eleven 便利商店");
    expect(canUnifyShopName(b, { sellerName: "7-Eleven", sellerNameZh: null }, [a, b])).toBe(true);
  });

  it("跟代表的那間對不上、只是透過別張連在一起的不改", () => {
    expect(can(shop("EMSPHERE"), shop("KFC"), [shop("KFC EMSPHERE")])).toBe(false);
  });
});

describe("pickShopName / resolveShopName", () => {
  it("人確認過的優先,再看用得多的", () => {
    expect(pickShopName([known("Aaa", 9, 0), known("Bbb", 2, 1, "乙")])).toEqual({
      sellerName: "Bbb",
      sellerNameZh: "乙",
    });
    expect(pickShopName([known("Aaa", 1, 0), known("Bbb", 2, 0)])?.sellerName).toBe("Bbb");
    expect(pickShopName([])).toBeNull();
  });

  it("同一家店的中文名固定用一種:人確認過的優先,再看用得多的", () => {
    const tako = (zh: string | null, count: number, confirmed: number) => known("Gindaco EmSphere", count, confirmed, zh);
    const list = [tako("築地銀章魚燒", 1, 0), tako("銀章魚燒", 3, 0)];
    expect(pickShopName(list)?.sellerNameZh).toBe("銀章魚燒");
    expect(pickShopName([...list, tako("築地銀章魚燒", 1, 1)])?.sellerNameZh).toBe("築地銀章魚燒");
    expect(resolveShopName(shop("GINDACO EMSPHERE", null, "築地銀章魚燒"), list)).toEqual({
      sellerName: "Gindaco EmSphere",
      sellerNameZh: "銀章魚燒",
    });
    // 這次沒印商場名:店名照單據,中文名仍沿用
    const mall = [{ ...tako("銀章魚燒", 3, 3), sellerTaxId: "0115556021871" }];
    for (const tax of ["0115556021871", null]) {
      expect(resolveShopName(shop("Gindaco", tax, "築地銀章魚燒"), mall)).toEqual({
        sellerName: "Gindaco",
        sellerNameZh: "銀章魚燒",
      });
    }
    // 既有的沒有中文名就用這次讀到的
    expect(resolveShopName(shop("Gindaco EmSphere", null, "銀章魚燒"), [tako(null, 2, 2)])?.sellerNameZh).toBe("銀章魚燒");
  });

  it("確定同一間時,沒有多印公司名的短寫法優先,即使長的用得比較多", () => {
    expect(pickShopName([known("RDCL-KFC 83169 KFC EMSPHERE", 5, 5, "肯德基"), known("KFC EMSPHERE", 1, 0, "肯德基")])).toEqual({
      sellerName: "KFC EMSPHERE",
      sellerNameZh: "肯德基",
    });
  });

  it("店名一樣就沿用既有寫法;不一樣就照這次讀到的", () => {
    const list = [known("Charoengang The Emsphere", 3, 3, "Charoengang 餐廳")];
    expect(resolveShopName(shop("CHAROENGANG THE EMSPHERE", null, "別的翻譯"), list)).toEqual({
      sellerName: "Charoengang The Emsphere",
      sellerNameZh: "Charoengang 餐廳",
    });
    expect(resolveShopName(shop("EMSPHERE"), list)?.sellerName).toBe("EMSPHERE");
    const long = { ...known("CP ALL,7-Eleven ปากซอย", 5, 5), sellerTaxId: SEVEN };
    expect(resolveShopName(shop("7-Eleven", SEVEN), [long])?.sellerName).toBe("7-Eleven");
    expect(resolveShopName(shop(null), list)).toBeNull();
    const similar = [known("大安手工牛肉麵", 9, 9), known("新大安手工牛肉麵", 1, 1)];
    expect(resolveShopName(shop("新大安手工牛肉麵"), similar)?.sellerName).toBe("新大安手工牛肉麵");
  });
});
