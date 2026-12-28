/**
 * 各地紀年 → 西元年。
 *
 * 為什麼不讓 AI 直接換算:泰國收據印「02/12/69」(佛曆 2569 = 西元 2026),同一批
 * 收據實測有三分之一被模型換成 2024 —— 它把 69 當成看不懂的數字,自己猜一年。
 * 所以模型只負責照抄單據上印的年份,換算由這裡用固定的規則做。
 *
 * 只處理「月日跟西元一樣、只有年份差一個固定數字」的紀年:佛曆、民國、日本年號。
 */

/** 佛曆 = 西元 + 543(泰國) */
const BUDDHIST_OFFSET = 543;
/** 民國 = 西元 − 1911 */
const ROC_OFFSET = 1911;
/** 令和 = 西元 − 2018 */
const REIWA_OFFSET = 2018;
/** 平成 = 西元 − 1988 */
const HEISEI_OFFSET = 1988;

/** 泰文數字 ๐–๙ → 0–9 */
export function toAsciiDigits(s: string): string {
  return s.replace(/[\u0e50-\u0e59]/g, (c) => String(c.charCodeAt(0) - 0x0e50));
}

/**
 * 把單據上印的年份換成西元年;看不出是年份時回 null。
 *
 * 兩碼年份本身有歧義(泰國的 69 是佛曆、26 是西元,兩種收據都有),作法是列出那個
 * 地方可能的解讀,取**離今天最近**的一個 —— 報帳的單據都是最近的,而幾種解讀
 * 彼此差幾十年,不會選錯。
 *
 * @param printed 單據上印的年份,照抄(如 `69`、`2569`、`115`、`令和8`)
 * @param currency 單據幣別,用來判斷是哪個地方的紀年
 * @param today 今天 `YYYY-MM-DD`
 */
export function resolvePrintedYear(printed: string, currency: string, today: string): number | null {
  const s = toAsciiDigits(printed).trim();
  // 剛好一組數字才算年份;模型把整個日期抄進來時不猜
  const m = /^\D*(\d{1,4})\D*$/.exec(s);
  if (!m) return null;
  const digits = m[1] as string;
  const n = Number(digits);

  if (currency === "JPY") {
    if (/令和|^R/i.test(s)) return n + REIWA_OFFSET;
    if (/平成|^H/i.test(s)) return n + HEISEI_OFFSET;
  }

  const candidates: number[] = [];
  if (digits.length === 4) {
    candidates.push(n, n - BUDDHIST_OFFSET);
  } else if (digits.length === 3) {
    candidates.push(n + ROC_OFFSET);
  } else {
    candidates.push(2000 + n);
    if (currency === "TWD") candidates.push(n + ROC_OFFSET);
    // 不只泰銖:在泰國也可能刷美金,而佛曆與西元的兩碼解讀差 43 年,多列一個不會混淆
    else candidates.push(2500 + n - BUDDHIST_OFFSET);
    if (currency === "JPY") candidates.push(n + REIWA_OFFSET);
  }

  const thisYear = Number(today.slice(0, 4));
  return candidates.reduce((best, y) =>
    Math.abs(y - thisYear) < Math.abs(best - thisYear) ? y : best,
  );
}
