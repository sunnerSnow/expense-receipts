import "server-only";

import { and, gte, inArray, lte, sql } from "drizzle-orm";
import { after } from "next/server";
import { z } from "@expense-receipts/config";
import { exchangeRates } from "@expense-receipts/db";
import {
  LIMIT_CURRENCY,
  RATE_LOOKBACK_DAYS,
  isCalendarDate,
  isCurrencyCode,
  normalizeCurrency,
  pickRate,
  shiftDate,
  shouldRecheckRate,
  type RateQuote,
  type RatesByDate,
} from "@expense-receipts/core";
import { getDb } from "./db";

/**
 * 歷史匯率(ADR-0012)。來源是 Frankfurter(各國央行公布的參考匯率,免金鑰)。
 * 送出去的只有幣別與日期,沒有任何單據內容。
 */
const RATES_URL = "https://api.frankfurter.dev/v2/rates";

/** 查匯率會讓頁面等,寧可放棄(畫面顯示「查不到匯率」)也不要卡住 */
const FETCH_TIMEOUT_MS = 4_000;

/**
 * 剛查失敗的幣別,一分鐘內不再查 —— 來源掛掉時不要每開一頁都等一次逾時。
 * 只是省時間用的,每個實例各記各的沒關係(正確性不靠它)。
 */
const RETRY_AFTER_MS = 60_000;
const failedAt = new Map<string, number>();

const responseSchema = z.array(
  z.object({ date: z.string(), quote: z.string(), rate: z.number().positive() }),
);

export interface RateNeed {
  /** 單據日期;還沒有日期的會被略過 */
  date: string | null;
  currency: string;
}

/** 查一個幣別在一段日期的匯率;失敗回空陣列(原因寫 log),不丟例外 */
async function fetchQuotes(currency: string, from: string, to: string): Promise<RateQuote[]> {
  const url = `${RATES_URL}?${new URLSearchParams({ from, to, base: LIMIT_CURRENCY, quotes: currency })}`;
  try {
    const res = await fetch(url, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      cache: "no-store",
    });
    if (!res.ok) {
      console.warn(`[匯率] ${currency} ${from}~${to} 查詢失敗:HTTP ${res.status}`);
      return [];
    }
    return responseSchema
      .parse(await res.json())
      .filter((r) => r.quote === currency)
      .map((r) => ({ date: r.date, perUsd: r.rate }));
  } catch (err) {
    console.warn(`[匯率] ${currency} ${from}~${to} 查詢失敗:${(err as Error)?.name ?? "未知錯誤"}`);
    return [];
  }
}

/** 查匯率並存起來;回傳查到的部分 */
async function fetchAndStore(needs: Map<string, Set<string>>): Promise<[string, string, number][]> {
  const found = await Promise.all(
    [...needs].map(async ([currency, dateSet]) => {
      const dates = [...dateSet].sort();
      const first = dates[0] as string;
      const last = dates[dates.length - 1] as string;
      // 起點往前多抓幾天:第一天剛好是假日時,要用得到假日前的匯率
      const quotes = await fetchQuotes(currency, shiftDate(first, -RATE_LOOKBACK_DAYS), last);
      const rows = dates.flatMap((date) => {
        const q = pickRate(quotes, date);
        return q ? [{ date, currency, perUsd: String(q.perUsd), rateDate: q.date }] : [];
      });
      if (rows.length < dates.length) failedAt.set(currency, Date.now());
      return rows;
    }),
  );
  const rows = found.flat();
  if (rows.length > 0) {
    try {
      await getDb()
        .insert(exchangeRates)
        .values(rows)
        .onConflictDoUpdate({
          target: [exchangeRates.date, exchangeRates.currency],
          set: {
            perUsd: sql`excluded.per_usd`,
            rateDate: sql`excluded.rate_date`,
            fetchedAt: sql`now()`,
          },
        });
    } catch (err) {
      // 存不起來只是下次要再查,這次的結果照樣能用
      console.warn(`[匯率] 儲存失敗:${(err as Error)?.message ?? "未知錯誤"}`);
    }
  }
  return rows.map((r) => [r.date, r.currency, Number(r.perUsd)]);
}

function addNeed(map: Map<string, Set<string>>, currency: string, date: string) {
  const dates = map.get(currency) ?? new Set<string>();
  dates.add(date);
  map.set(currency, dates);
}

/**
 * 取得這些單據「當天」的美金匯率。先讀資料庫,沒有的才向外查。
 *
 * 查不到的就不在結果裡 —— 由 core 標成「查不到匯率」,不會拿別的數字頂替。
 * 來源連不上也不丟例外:匯率是輔助資訊,查不到不該讓整頁打不開。
 */
export async function getUsdRates(needs: readonly RateNeed[]): Promise<RatesByDate> {
  const wanted = new Map<string, Set<string>>();
  for (const n of needs) {
    const currency = normalizeCurrency(n.currency);
    if (n.date === null || currency === LIMIT_CURRENCY) continue;
    if (!isCurrencyCode(currency) || !isCalendarDate(n.date)) continue;
    addNeed(wanted, currency, n.date);
  }
  if (wanted.size === 0) return {};

  const allDates = [...new Set([...wanted.values()].flatMap((d) => [...d]))].sort();
  const stored = await getDb()
    .select()
    .from(exchangeRates)
    .where(
      and(
        inArray(exchangeRates.currency, [...wanted.keys()]),
        gte(exchangeRates.date, allDates[0] as string),
        lte(exchangeRates.date, allDates[allDates.length - 1] as string),
      ),
    );

  const result: Record<string, Record<string, number>> = {};
  const put = (date: string, currency: string, perUsd: number) => {
    (result[date] ??= {})[currency] = perUsd;
  };

  const now = new Date();
  const recheck = new Map<string, Set<string>>();
  for (const row of stored) {
    if (!wanted.get(row.currency)?.delete(row.date)) continue;
    put(row.date, row.currency, Number(row.perUsd));
    if (shouldRecheckRate(row, now)) addNeed(recheck, row.currency, row.date);
  }

  const missing = new Map(
    [...wanted].filter(
      ([currency, dates]) =>
        dates.size > 0 && now.getTime() - (failedAt.get(currency) ?? 0) > RETRY_AFTER_MS,
    ),
  );
  if (missing.size > 0) {
    for (const [date, currency, perUsd] of await fetchAndStore(missing)) put(date, currency, perUsd);
  }
  // 手上已有前一天的匯率可以先用,當天的那一筆等回應送出後再補,不讓頁面等
  if (recheck.size > 0) after(() => fetchAndStore(recheck));

  return result;
}
