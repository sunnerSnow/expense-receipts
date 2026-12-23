/**
 * 「是不是同一間店」的判斷。
 *
 * 為什麼不能只比店名字串:店名是 AI 從照片讀的,同一間店每次讀出來會有出入 ——
 * 認錯一兩個字、有時多印公司名、統編漏一位、中文翻譯每次不一樣。
 * 去重、依商店排序、沿用既有店名都要靠這裡,規則只有這一份(見 ADR-0013)。
 */

export interface ShopIdentity {
  sellerName: string | null;
  sellerNameZh: string | null;
  sellerTaxId: string | null;
}

/**
 * - strong:同一間店的不同寫法(多印了公司名、認錯一兩個字)
 * - weak:可能是同一間,只拿來分組與提醒
 *
 * 兩種都**不會**自動把店名換成另一個名字,見 `resolveShopName()`。
 */
export type ShopMatch = "strong" | "weak" | null;

/** 店名上括號裡的店號,例如 `7-Eleven …(24283)`。分店不用分,一律去掉 */
const BRANCH_RE = /[(（]\s*(\d{4,6})\s*[)）]/g;
const LEGAL_WORDS_RE =
  /股份有限公司|有限公司|บริษัท|จำกัด|\b(?:company|co(?!-)|ltd|limited|inc|corp|llc|pte)\b\.?/giu;

/** 只留文字與數字;大小寫、全半形、標點、空白、公司型態、店號都不算差異 */
function shopKey(name: string | null): string {
  if (name === null) return "";
  const text = name.normalize("NFKC").toLowerCase().replace(BRANCH_RE, " ");
  const strip = (s: string) => s.replace(/[^\p{L}\p{M}\p{N}]/gu, "");
  // 整個名字都是公司型態的字時不要刪到空白
  return strip(text.replace(LEGAL_WORDS_RE, " ")) || strip(text);
}

function editDistance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const row = [i];
    for (let j = 1; j <= b.length; j += 1) {
      row.push(
        Math.min(
          (prev[j] ?? 0) + 1,
          (row[j - 1] ?? 0) + 1,
          (prev[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1),
        ),
      );
    }
    prev = row;
  }
  return prev[b.length] ?? 0;
}

function similarity(a: string, b: string): number {
  const longest = Math.max(a.length, b.length);
  return longest === 0 ? 0 : 1 - editDistance(a, b) / longest;
}

/** 短的整段出現在長的裡面時,回傳短的佔長的多少;沒有就是 0 */
function containment(a: string, b: string, minLength: number): number {
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return short.length >= minLength && long.includes(short) ? short.length / long.length : 0;
}

function digitsConflict(a: string, b: string): boolean {
  const da = (a.match(/\d+/g) ?? []).join("-");
  const db = (b.match(/\d+/g) ?? []).join("-");
  return da !== "" && db !== "" && da !== db;
}

/** 台灣統編 8 碼要完全一樣;國外的稅號很長(泰國 13 碼),AI 常漏讀或讀錯一位 */
function sameTaxId(a: string, b: string): boolean {
  if (a === b) return true;
  return Math.min(a.length, b.length) >= 10 && editDistance(a, b) <= 1;
}

/**
 * `long` 是不是「公司名 + 店名」:店名前面還有別的字,而且斷在字與字之間
 * (「CP ALL,7-Eleven …」)。「Cafe Amazon」以「Cafe」開頭、「新大安」連在一起,都不是。
 */
function hasCompanyPrefix(long: string, short: string): boolean {
  const text = long.normalize("NFKC").toLowerCase();
  const at = text.indexOf(short.normalize("NFKC").toLowerCase());
  return at > 0 && !/[\p{L}\p{M}\p{N}]/u.test(text[at - 1] ?? "");
}

/** 不同分店也算同一間店:報帳看的是去了哪一家,不是哪一個門市 */
export function matchShop(a: ShopIdentity, b: ShopIdentity): ShopMatch {
  const nameA = cleanShopName(a)?.sellerName ?? "";
  const nameB = cleanShopName(b)?.sellerName ?? "";
  const keyA = shopKey(nameA);
  const keyB = shopKey(nameB);
  const named = keyA !== "" && keyB !== "";
  // 原文店名一樣就是同一間:分店的統編可能不同
  if (named && keyA === keyB) return "strong";

  const bothTax = a.sellerTaxId !== null && b.sellerTaxId !== null;
  const taxSame = bothTax && sameTaxId(a.sellerTaxId ?? "", b.sellerTaxId ?? "");
  const alike = named ? similarity(keyA, keyB) : 0;
  const contained = named ? containment(keyA, keyB, 3) : 0;
  const zhAlike = containment(shopKey(a.sellerNameZh), shopKey(b.sellerNameZh), 3) > 0;

  if (contained > 0) {
    // 一個名稱包含另一個也可能是兩家店(「Cafe」「Cafe Amazon」),要有別的佐證
    const [long, short] = keyA.length > keyB.length ? [nameA, nameB] : [nameB, nameA];
    if ((zhAlike && (taxSame || !bothTax)) || (taxSame && hasCompanyPrefix(long, short))) return "strong";
  } else if (taxSame && alike >= 0.75) {
    // 認錯一兩個字。只看統編不夠:同公司的不同品牌、美食街的攤位會共用
    return "strong";
  }

  if (taxSame) return "weak";
  if (bothTax) return null;
  const typo = !digitsConflict(keyA, keyB) && alike >= 0.85 && Math.min(keyA.length, keyB.length) >= 6;
  return typo || contained > 0 || zhAlike ? "weak" : null;
}

/** 把單據依商店分組:跟組內任何一張對得上就算,先找最確定的 */
export function groupByShop<T extends ShopIdentity>(items: readonly T[]): T[][] {
  const groups: T[][] = [];
  for (const item of items) {
    const home =
      groups.find((g) => g.some((m) => matchShop(m, item) === "strong")) ??
      groups.find((g) => g.some((m) => matchShop(m, item) === "weak"));
    if (home) home.push(item);
    else groups.push([item]);
  }
  return groups;
}

export interface ShopName {
  sellerName: string;
  sellerNameZh: string | null;
}

/**
 * 只留店名:去掉店號;名稱裡夾著公司名與分店地址、而另外讀到的店名就在裡面時,用短的
 * (「CP ALL,7-Eleven <地址>(24283)」+「7-Eleven」→「7-Eleven」)。
 */
export function cleanShopName(shop: Pick<ShopIdentity, "sellerName" | "sellerNameZh">): ShopName | null {
  if (shop.sellerName === null) return null;
  const name = shop.sellerName.replace(BRANCH_RE, " ").replace(/\s+/g, " ").trim() || shop.sellerName;
  // 中文名只是把店名再寫一次的,等於沒有
  const zh = shopKey(shop.sellerNameZh) === shopKey(name) ? null : shop.sellerNameZh;
  // 中文名是店名的一小段(「大安牛肉麵」與「牛肉麵」)不是招牌名,不能拿來取代
  if (zh !== null && !/\p{Script=Han}/u.test(zh) && zh.length >= 3 && zh.length < name.length && name.toLowerCase().includes(zh.toLowerCase())) {
    return { sellerName: zh, sellerNameZh: null };
  }
  return { sellerName: name, sellerNameZh: zh };
}

export interface KnownShop extends ShopIdentity {
  /** 用過這個寫法的單據張數 */
  count: number;
  /** 其中人工確認過的張數 */
  confirmedCount: number;
}

/** 人確認過的優先,再看用得多的;一樣多就照原本的順序(先出現的) */
function byUse(a: { count: number; confirmedCount: number }, b: { count: number; confirmedCount: number }): number {
  return b.confirmedCount - a.confirmedCount || b.count - a.count;
}

const nameKey = (shop: ShopIdentity): string => shopKey(cleanShopName(shop)?.sellerName ?? null);

/**
 * 幾種寫法裡挑一個當代表:人確認過的優先,再看用得多的;中文名也這樣挑
 * (同一家「Gindaco」有時翻成「銀章魚燒」、有時「築地銀章魚燒」)。
 * 確定是同一間、只是多印了公司名或商場名的(strong 而且包含),用短的。
 */
export function pickShopName(shops: readonly KnownShop[]): ShopName | null {
  const names = new Map<string, ShopName & { key: string; count: number; confirmedCount: number; shops: KnownShop[] }>();
  for (const s of [...shops].sort(byUse)) {
    const clean = cleanShopName(s);
    if (clean === null) continue;
    const key = shopKey(clean.sellerName) || clean.sellerName;
    const same = names.get(key);
    if (same) {
      same.count += s.count;
      same.confirmedCount += s.confirmedCount;
      same.sellerNameZh ??= clean.sellerNameZh;
      same.shops.push(s);
    } else {
      names.set(key, { ...clean, key, count: s.count, confirmedCount: s.confirmedCount, shops: [s] });
    }
  }
  const list = [...names.values()].sort(byUse);
  let best = list[0];
  if (best === undefined) return null;
  for (const n of list) {
    const longer = best;
    if (
      n.key.length < longer.key.length &&
      longer.key.includes(n.key) &&
      n.shops.some((x) => longer.shops.some((y) => matchShop(x, y) === "strong"))
    ) {
      best = n;
    }
  }
  return { sellerName: best.sellerName, sellerNameZh: best.sellerNameZh };
}

/**
 * 可不可以建議(人按了才改)把 `shop` 的店名改成同組的代表名 `name`。
 * 同一組裡可能有不同的店(weak),不同的店要各自保留店名,所以只認 strong。
 */
export function canUnifyShopName(
  shop: ShopIdentity,
  name: ShopName,
  group: readonly ShopIdentity[],
): boolean {
  return group.some((g) => nameKey(g) === shopKey(name.sellerName) && matchShop(shop, g) === "strong");
}

/**
 * 新辨識的單據該存成什麼店名。
 *
 * 單據上的店名**不會被換成另一個名字**(使用者決定:不同店名各自保留);自動統一的只有:
 * - 店名一樣(不計大小寫、標點)的,沿用既有的寫法與中文名
 * - 店名不同但確定同一間(「Gindaco」與「Gindaco EmSphere」)、中文名又互相包含的,沿用中文名
 */
export function resolveShopName(shop: ShopIdentity, known: readonly KnownShop[]): ShopName | null {
  const own = cleanShopName(shop);
  if (own === null) return null;
  const same = pickShopName(known.filter((k) => nameKey(k) !== "" && nameKey(k) === shopKey(own.sellerName)));
  if (same !== null) return { ...same, sellerNameZh: same.sellerNameZh ?? own.sellerNameZh };

  const zhKey = shopKey(own.sellerNameZh);
  const related = known
    .filter((k) => matchShop(shop, k) === "strong" && containment(shopKey(k.sellerNameZh), zhKey, 3) > 0)
    .sort(byUse)[0];
  return { ...own, sellerNameZh: related?.sellerNameZh ?? own.sellerNameZh };
}

/** 依店名排,沒有店名的最後 */
export function compareShopName(a: ShopName | null, b: ShopName | null): number {
  if (a === null || b === null) return Number(a === null) - Number(b === null);
  return a.sellerName.localeCompare(b.sellerName, "zh-Hant");
}

/** A 對得上 B、B 對得上 C,三張就在同一組。組內維持傳進來的順序 */
function groupLinked<T>(items: readonly T[], isSame: (a: T, b: T) => boolean): T[][] {
  const rest = [...items];
  const groups: T[][] = [];
  for (let first = rest.shift(); first !== undefined; first = rest.shift()) {
    const group = new Set<T>([first]);
    // 邊走邊加:Set 的迭代會走到後來才加進去的
    for (const member of group) {
      for (let i = rest.length - 1; i >= 0; i -= 1) {
        const other = rest[i];
        if (other !== undefined && isSame(member, other)) {
          group.add(other);
          rest.splice(i, 1);
        }
      }
    }
    groups.push(items.filter((item) => group.has(item)));
  }
  return groups;
}

/**
 * 依店名分組,寧可多算:可能是同一間(讀錯字、多印了商場名)的也放一起。
 * 只看店名,不看統編 —— 同公司的不同品牌會共用統編,店名不同就是不同店。
 */
export function groupBySimilarShop<T extends ShopIdentity>(items: readonly T[]): T[][] {
  return groupLinked(
    items,
    (a, b) =>
      matchShop(a, b) === "strong" ||
      matchShop({ ...a, sellerTaxId: null }, { ...b, sellerTaxId: null }) !== null,
  );
}

/**
 * 單據排序:先依日期(沒有日期的最前面),同一天的依商店排,同一間店的排在一起 ——
 * 寫法不同的也算同一間。同一間店裡維持傳進來的順序,沒有店名的排最後。
 * 「不列入報帳」的整批移到當天最下面。
 *
 * 單據列表、每日明細、匯出清單都用這個。
 */
export function sortByDateAndShop<T extends ShopIdentity & { invoiceDate: string | null; excludedFromReport?: boolean }>(
  items: readonly T[],
  direction: "asc" | "desc",
): T[] {
  const byDate = new Map<string, T[]>();
  for (const item of items) {
    const key = item.invoiceDate ?? "";
    const list = byDate.get(key);
    if (list) list.push(item);
    else byDate.set(key, [item]);
  }
  const sign = direction === "asc" ? 1 : -1;
  return [...byDate]
    .sort(([a], [b]) => {
      if (a === "" || b === "") return Number(b === "") - Number(a === "");
      return sign * (a < b ? -1 : 1);
    })
    .flatMap(([, list]) => [
      list.filter((r) => !r.excludedFromReport),
      list.filter((r) => r.excludedFromReport),
    ])
    .flatMap((list) =>
      // 只把確定同一間的排一起,可能是另一家店的不放進來
      groupLinked(list, (a, b) => matchShop(a, b) === "strong")
        .map((group) => ({
          name: pickShopName(group.map((g) => ({ ...g, count: 1, confirmedCount: 0 }))),
          group,
        }))
        .sort((a, b) => compareShopName(a.name, b.name))
        .flatMap((g) => g.group),
    );
}
