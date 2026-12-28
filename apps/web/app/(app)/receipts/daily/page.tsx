import type { Metadata } from "next";
import Link from "next/link";
import { and, asc, eq, gte, lte, sql } from "drizzle-orm";
import { categories, receipts } from "@expense-receipts/db";
import {
  buildReviewDays,
  dayConfirmBlocker,
  formatCurrencyCents,
  formatDateRange,
  reviewWarnings,
  sortByDateAndShop,
  summarizeDailySpend,
  totalsByCurrency,
  type DateRange,
} from "@expense-receipts/core";
import { requireUser } from "@/lib/auth";
import { shortDate, weekdayOf } from "@/lib/day-label";
import { getDailyLimit } from "@/lib/daily-limit";
import {
  rangeQuery,
  readRequestedRange,
  todayInTaipei,
} from "@/lib/date-range";
import { getDb } from "@/lib/db";
import { getUsdRates } from "@/lib/exchange-rates";
import { listReopenedBatches } from "@/lib/reopen-export";
import { STATUS_CHIP, STATUS_LABELS, sellerTitle } from "@/lib/labels";
import { Mascot } from "../../../_components/Mascot";
import { OverLimitChips } from "../../../_components/OverLimitChips";
import { RangeForm } from "../../../_components/RangeForm";
import { DayCard, type DayRow } from "./DayCard";
import { LimitForm } from "./LimitForm";

export const metadata: Metadata = { title: "當日報帳" };

const dayHref = (date: string) => `/receipts/daily?from=${date}&to=${date}`;

/** 最近有單據的那一天(含今天,不看未來的);都沒有就是今天 */
async function latestDay(today: string): Promise<string> {
  const [row] = await getDb()
    .select({ date: sql<string | null>`max(${receipts.invoiceDate})` })
    .from(receipts)
    .where(lte(receipts.invoiceDate, today));
  return row?.date ?? today;
}

/** 前後最近、有單據的日子 */
async function neighborDays(date: string): Promise<{ prev: string | null; next: string | null }> {
  const [row] = await getDb()
    .select({
      prev: sql<string | null>`max(${receipts.invoiceDate}) filter (where ${receipts.invoiceDate} < ${date})`,
      next: sql<string | null>`min(${receipts.invoiceDate}) filter (where ${receipts.invoiceDate} > ${date})`,
    })
    .from(receipts);
  return { prev: row?.prev ?? null, next: row?.next ?? null };
}

/**
 * 當日報帳:一天報了哪些單據、合計多少、有沒有超過當日上限;左右切到前後有單據的那一天。
 *
 * 沒指定日期時看最近有單據的那一天。也可以指定一段期間(ADR-0011),一天一張卡片往下列。
 * 已確認的單據在這裡一樣可以改要不要列入;已匯出的要先解開。
 *
 * 超過的那一天會標出來,使用者在這裡取消打勾,決定哪幾張不報。上限只是提醒 ——
 * 不勾、照樣匯出也可以,決定權在使用者(規則在 core 的 `summarizeDailySpend`)。
 */
export default async function DailyPage({
  searchParams,
}: {
  searchParams: Promise<{ from?: string; to?: string; month?: string }>;
}) {
  const user = await requireUser();
  const sp = await searchParams;
  const requested = readRequestedRange(sp);
  const today = todayInTaipei();
  let range: DateRange;
  if (requested.kind === "ok") {
    range = requested.range;
  } else {
    const latest = await latestDay(today);
    range = { start: latest, end: latest };
  }
  const label = formatDateRange(range);
  const day = range.start === range.end ? range.start : null;
  const back = `/receipts/daily?${rangeQuery(range)}`;

  const [limitCents, neighbors, unsorted, reopenedBatches] = await Promise.all([
    getDailyLimit(),
    day === null ? null : neighborDays(day),
    // 只拿畫面要用的欄位:整列會連辨識原始資料(raw_data)一起搬出來
    getDb()
      .select({
        id: receipts.id,
        invoiceDate: receipts.invoiceDate,
        sellerName: receipts.sellerName,
        sellerNameZh: receipts.sellerNameZh,
        sellerTaxId: receipts.sellerTaxId,
        amount: receipts.amount,
        currency: receipts.currency,
        status: receipts.status,
        excludedFromReport: receipts.excludedFromReport,
        categoryName: categories.name,
        invoiceNumber: receipts.invoiceNumber,
        recognitionStatus: receipts.recognitionStatus,
        recognitionError: receipts.recognitionError,
        recognitionWarnings: receipts.recognitionWarnings,
        imagePath: receipts.imagePath,
        lineItems: receipts.lineItems,
        reopenedFromBatchId: receipts.reopenedFromBatchId,
      })
      .from(receipts)
      .leftJoin(categories, eq(receipts.categoryId, categories.id))
      .where(and(gte(receipts.invoiceDate, range.start), lte(receipts.invoiceDate, range.end)))
      .orderBy(asc(receipts.createdAt), asc(receipts.id)),
    listReopenedBatches(getDb()),
  ]);
  // 新的日期在前,同一天的依商店排
  const rows = sortByDateAndShop(unsorted, "desc");
  const rates = await getUsdRates(rows.map((r) => ({ date: r.invoiceDate, currency: r.currency })));

  const days = summarizeDailySpend(rows, limitCents, rates);
  const overDays = days.filter((d) => d.isOver);
  const rangeTotals = totalsByCurrency(days);
  const rangeUsdCents = days.reduce((sum, d) => sum + d.usdCents, 0);
  const rangeMissing = [...new Set(days.flatMap((d) => d.missingRates))];
  const rangeCount = days.reduce((sum, d) => sum + d.count, 0);

  // 疑似重複的判斷跟待審核頁同一套
  const duplicates = new Set(
    buildReviewDays(unsorted)
      .flatMap((d) => d.shops.flatMap((s) => s.items))
      .filter((i) => i.duplicate === "same-amount")
      .map((i) => i.receipt.id),
  );

  const rowsByDate = new Map<string, DayRow[]>();
  for (const rec of rows) {
    if (!rec.invoiceDate) continue;
    const list = rowsByDate.get(rec.invoiceDate) ?? [];
    list.push({
      id: rec.id,
      title: sellerTitle(rec, "(未填賣方)"),
      sellerName: rec.sellerName,
      sellerNameZh: rec.sellerNameZh,
      sellerTaxId: rec.sellerTaxId,
      amount: rec.amount,
      currency: rec.currency,
      excluded: rec.excludedFromReport,
      locked: rec.status === "exported",
      reopenedFrom: rec.reopenedFromBatchId,
      statusLabel: STATUS_LABELS[rec.status],
      statusChip: STATUS_CHIP[rec.status],
      category: rec.categoryName ?? "未分類",
      pending: rec.status === "pending_review",
      blocker: rec.status === "pending_review" ? dayConfirmBlocker(rec) : null,
      duplicate: duplicates.has(rec.id),
      warnings: reviewWarnings(rec.recognitionWarnings) ?? [],
      hasImage: rec.imagePath !== null,
      // 加翻譯之前辨識的單據,品項沒有 translation 這個欄位
      lineItems: (rec.lineItems ?? []).map((i) => ({ ...i, translation: i.translation ?? null })),
    });
    rowsByDate.set(rec.invoiceDate, list);
  }

  return (
    <>
      {day === null ? (
        <h1>每日明細</h1>
      ) : (
        <div className="day-nav">
          {neighbors?.prev ? (
            <Link href={dayHref(neighbors.prev)} className="btn tnum day-prev" aria-label={`前一天有單據的日子 ${neighbors.prev}`}>
              ‹ {shortDate(neighbors.prev)}
            </Link>
          ) : null}
          <h1 className="tnum">
            {shortDate(day)}
            <span className="day-weekday">{day === today ? "今天" : `週${weekdayOf(day)}`}</span>
          </h1>
          {neighbors?.next ? (
            <Link href={dayHref(neighbors.next)} className="btn tnum day-next" aria-label={`後一天有單據的日子 ${neighbors.next}`}>
              {shortDate(neighbors.next)} ›
            </Link>
          ) : null}
        </div>
      )}

      {requested.kind === "invalid" ? (
        <p className="banner banner-warn">
          <span>{requested.error},先顯示 {label}。</span>
        </p>
      ) : null}

      <RangeForm key={rangeQuery(range)} action="/receipts/daily" range={range} today={today} />
      {day !== today ? (
        <div className="row small">
          <Link href={dayHref(today)} className="chip">
            今天
          </Link>
        </div>
      ) : null}

      {day === null ? (
        <section className="card">
          <h2 className="tnum">{label}</h2>
          <div className="stats">
            <div className="stat">
              <span className="stat-label">單據</span>
              <span className="stat-value">{rangeCount}</span>
            </div>
            {rangeTotals.map((t) => (
              <div className="stat" key={t.currency}>
                <span className="stat-label">
                  合計({t.currency === "TWD" ? "台幣" : t.currency})
                </span>
                <span className="stat-value">{formatCurrencyCents(t.cents, t.currency)}</span>
              </div>
            ))}
            <div className="stat">
              <span className="stat-label">折合美金</span>
              <span className="stat-value">{formatCurrencyCents(rangeUsdCents, "USD")}</span>
            </div>
          </div>
          {rangeMissing.length > 0 ? (
            <p className="small muted">
              部分 {rangeMissing.join("、")} 查不到匯率,未算進美金
            </p>
          ) : null}
        </section>
      ) : null}

      {day === null && overDays.length > 0 ? (
        <p className="banner banner-danger" role="alert">
          <strong>這段期間有 {overDays.length} 天超過當日上限</strong>
          <OverLimitChips days={overDays} hrefFor={(date) => `#d-${date}`} />
        </p>
      ) : null}

      {days.length === 0 ? (
        <div className="empty">
          <Mascot />
          <p>{label} 沒有單據。</p>
          <Link href="/receipts/new" className="btn btn-primary">
            ＋ 上傳單據
          </Link>
        </div>
      ) : (
        <>
          {days.map((d) => (
            <DayCard
              key={d.date}
              date={d.date}
              rows={rowsByDate.get(d.date) ?? []}
              limitCents={limitCents}
              rates={rates[d.date] ?? {}}
              reopened={reopenedBatches.filter((b) =>
                rowsByDate.get(d.date)?.some((r) => r.reopenedFrom === b.id),
              )}
              back={back}
              single={day !== null}
            />
          ))}
          <Link href={`/exports?${rangeQuery(range)}`} className="btn">
            {day === null ? "匯出這段期間" : "匯出這一天"}
          </Link>
        </>
      )}

      {user.role === "admin" ? (
        <details className="card-flat">
          <summary className="small">
            當日上限:{limitCents === null ? "未設定" : formatCurrencyCents(limitCents, "USD")}
          </summary>
          <LimitForm value={limitCents === null ? "" : String(limitCents / 100)} />
        </details>
      ) : (
        <p className="small muted">
          當日上限:
          {limitCents === null ? "未設定(請管理者設定)" : formatCurrencyCents(limitCents, "USD")}
        </p>
      )}
    </>
  );
}
