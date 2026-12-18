import Link from "next/link";
import { and, asc, desc, eq, gte, lte } from "drizzle-orm";
import { categories, receipts } from "@expense-receipts/db";
import {
  formatCurrencyCents,
  formatDateRange,
  limitCurrencies,
  summarizeDailySpend,
  totalsByCurrency,
  type DateRange,
} from "@expense-receipts/core";
import { requireUser } from "@/lib/auth";
import { getDailyLimits } from "@/lib/daily-limit";
import {
  currentMonthRange,
  rangeQuery,
  readRequestedRange,
  todayInTaipei,
} from "@/lib/date-range";
import { getDb } from "@/lib/db";
import { STATUS_CHIP, STATUS_LABELS, sellerTitle } from "@/lib/labels";
import { Mascot } from "../../../_components/Mascot";
import { OverLimitChips } from "../../../_components/OverLimitChips";
import { RangeForm } from "../../../_components/RangeForm";
import { DayCard, type DayRow } from "./DayCard";
import { LimitForm } from "./LimitForm";

/**
 * 每日明細:一段日期裡每一天報了哪些單據、合計多少、有沒有超過當日上限。
 *
 * 區間由使用者指定(一趟出差的起訖日,或只看某一天),沒指定時看這個月(ADR-0011)。
 * 已確認的單據在這裡一樣可以勾「不列入」,只有已匯出的不能再改。
 *
 * 超過的那一天會標出來,使用者在這裡勾選哪幾張不列入報帳。上限只是提醒 ——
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
  const range: DateRange = requested.kind === "ok" ? requested.range : currentMonthRange();
  const label = formatDateRange(range);
  const today = todayInTaipei();

  const [limits, seenCurrencies, rows] = await Promise.all([
    getDailyLimits(),
    // 單據上出現過的幣別:設定上限時要列出來(不限這段期間,下一趟的上限可以先設好)
    getDb().selectDistinct({ currency: receipts.currency }).from(receipts),
    getDb()
      .select()
      .from(receipts)
      .leftJoin(categories, eq(receipts.categoryId, categories.id))
      .where(and(gte(receipts.invoiceDate, range.start), lte(receipts.invoiceDate, range.end)))
      .orderBy(desc(receipts.invoiceDate), asc(receipts.createdAt)),
  ]);

  const days = summarizeDailySpend(
    rows.map((r) => r.receipts),
    limits,
  );
  const limitRows = limitCurrencies(
    limits,
    seenCurrencies.map((c) => c.currency),
  ).map((currency) => ({ currency, cents: limits[currency] ?? null }));
  const setLimits = limitRows.filter((l) => l.cents !== null);
  const overDays = days.filter((d) => d.isOver);
  const rangeTotals = totalsByCurrency(days);
  const rangeCount = days.reduce((sum, d) => sum + d.count, 0);

  const rowsByDate = new Map<string, DayRow[]>();
  for (const r of rows) {
    const rec = r.receipts;
    if (!rec.invoiceDate) continue;
    const list = rowsByDate.get(rec.invoiceDate) ?? [];
    list.push({
      id: rec.id,
      title: sellerTitle(rec, "(未填賣方)"),
      amount: rec.amount,
      currency: rec.currency,
      excluded: rec.excludedFromReport,
      locked: rec.status === "exported",
      statusLabel: STATUS_LABELS[rec.status],
      statusChip: STATUS_CHIP[rec.status],
      category: r.categories?.name ?? "未分類",
    });
    rowsByDate.set(rec.invoiceDate, list);
  }

  return (
    <>
      <h1>每日明細</h1>

      {requested.kind === "invalid" ? (
        <p className="banner banner-warn">
          <span>{requested.error},先顯示 {label}。</span>
        </p>
      ) : null}

      <RangeForm key={rangeQuery(range)} action="/receipts/daily" range={range} today={today} />
      <div className="row small">
        <span className="muted">快速選</span>
        <Link href={`/receipts/daily?from=${today}&to=${today}`} className="chip">
          今天
        </Link>
        <Link href={`/receipts/daily?${rangeQuery(currentMonthRange())}`} className="chip">
          這個月
        </Link>
      </div>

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
                列入報帳合計({t.currency === "TWD" ? "台幣" : t.currency})
              </span>
              <span className="stat-value">{formatCurrencyCents(t.cents, t.currency)}</span>
            </div>
          ))}
        </div>
        <p className="small muted">
          合計只算列入報帳的單據,各幣別分開算、不換算。已確認的單據在下面一樣可以勾「不列入」,已匯出的才不能改。
        </p>
        <Link href={`/exports?${rangeQuery(range)}`} className="btn btn-sm">
          匯出這段期間
        </Link>
      </section>

      <section className="card">
        <div className="stats">
          {setLimits.length === 0 ? (
            <div className="stat">
              <span className="stat-label">當日上限</span>
              <span className="stat-value">未設定</span>
            </div>
          ) : (
            setLimits.map((l) => (
              <div className="stat" key={l.currency}>
                <span className="stat-label">
                  當日上限({l.currency === "TWD" ? "台幣" : l.currency})
                </span>
                <span className="stat-value">{formatCurrencyCents(l.cents ?? 0, l.currency)}</span>
              </div>
            ))
          )}
          {setLimits.length > 0 ? (
            <div className="stat">
              <span className="stat-label">超過的天數</span>
              <span className="stat-value">{overDays.length}</span>
            </div>
          ) : null}
        </div>
        {setLimits.length === 0 ? (
          <p className="small muted">
            {user.role === "admin"
              ? "還沒設定上限。設定之後,超過的日子會在這裡和匯出頁提醒你。"
              : "還沒設定上限,請管理者到這一頁設定。"}
          </p>
        ) : (
          <p className="small muted">
            上限跟著單據的幣別走,不換算匯率:每個幣別只跟自己的上限比,沒設上限的幣別不會提醒。上限是提醒,不會擋住匯出
            —— 超過時要不要剔掉由你決定。
          </p>
        )}
        {user.role === "admin" ? (
          <details>
            <summary className="small">{setLimits.length === 0 ? "設定上限" : "修改上限"}</summary>
            <LimitForm
              rows={limitRows.map((l) => ({
                currency: l.currency,
                value: l.cents === null ? "" : String(l.cents / 100),
              }))}
            />
          </details>
        ) : null}
      </section>

      {overDays.length > 0 ? (
        <p className="banner banner-danger" role="alert">
          <strong>這段期間有 {overDays.length} 天超過當日上限</strong>
          <OverLimitChips days={overDays} hrefFor={(date) => `#d-${date}`} />
        </p>
      ) : null}

      {days.length === 0 ? (
        <div className="empty">
          <Mascot />
          <p>{label} 沒有單據。</p>
        </div>
      ) : (
        days.map((d) => {
          const dayRows = rowsByDate.get(d.date) ?? [];
          return (
            <DayCard key={d.date} date={d.date}
              rows={dayRows}
              limits={limits}
            />
          );
        })
      )}
    </>
  );
}
