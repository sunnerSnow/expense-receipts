import Link from "next/link";
import { and, asc, eq, gte, lte } from "drizzle-orm";
import { categories, receipts } from "@expense-receipts/db";
import {
  formatCurrencyCents,
  formatDateRange,
  sortByDateAndShop,
  summarizeDailySpend,
  totalsByCurrency,
  type DateRange,
} from "@expense-receipts/core";
import { requireUser } from "@/lib/auth";
import { getDailyLimit } from "@/lib/daily-limit";
import {
  currentMonthRange,
  rangeQuery,
  readRequestedRange,
  todayInTaipei,
} from "@/lib/date-range";
import { getDb } from "@/lib/db";
import { getUsdRates } from "@/lib/exchange-rates";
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

  const [limitCents, unsorted] = await Promise.all([
    getDailyLimit(),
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
      })
      .from(receipts)
      .leftJoin(categories, eq(receipts.categoryId, categories.id))
      .where(and(gte(receipts.invoiceDate, range.start), lte(receipts.invoiceDate, range.end)))
      .orderBy(asc(receipts.createdAt), asc(receipts.id)),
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

  const rowsByDate = new Map<string, DayRow[]>();
  for (const rec of rows) {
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
      category: rec.categoryName ?? "未分類",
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
          <div className="stat">
            <span className="stat-label">折合美金</span>
            <span className="stat-value">{formatCurrencyCents(rangeUsdCents, "USD")}</span>
          </div>
        </div>
        {rangeMissing.length > 0 ? (
          <p className="small muted">
            有幾天查不到 {rangeMissing.join("、")} 的匯率,折合美金沒有算進那些單據。
          </p>
        ) : null}
        <p className="small muted">
          合計只算列入報帳的單據;美金是用每張單據當天的匯率換算的。已確認的單據在下面一樣可以勾「不列入」,已匯出的才不能改。
        </p>
        <Link href={`/exports?${rangeQuery(range)}`} className="btn btn-sm">
          匯出這段期間
        </Link>
      </section>

      <section className="card">
        <div className="stats">
          <div className="stat">
            <span className="stat-label">當日上限(美金)</span>
            <span className="stat-value">
              {limitCents === null ? "未設定" : formatCurrencyCents(limitCents, "USD")}
            </span>
          </div>
          {limitCents !== null ? (
            <div className="stat">
              <span className="stat-label">超過的天數</span>
              <span className="stat-value">{overDays.length}</span>
            </div>
          ) : null}
        </div>
        {limitCents === null ? (
          <p className="small muted">
            {user.role === "admin"
              ? "還沒設定上限。設定之後,超過的日子會在這裡和匯出頁提醒你。"
              : "還沒設定上限,請管理者到這一頁設定。"}
          </p>
        ) : (
          <p className="small muted">
            同一天所有幣別用當天匯率換成美金,加起來跟上限比。匯率是各國央行公布的參考匯率,跟信用卡實際入帳的會有一點差。上限是提醒,不會擋住匯出
            —— 超過時要不要剔掉由你決定。
          </p>
        )}
        {user.role === "admin" ? (
          <details>
            <summary className="small">{limitCents === null ? "設定上限" : "修改上限"}</summary>
            <LimitForm value={limitCents === null ? "" : String(limitCents / 100)} />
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
            <DayCard
              key={d.date}
              date={d.date}
              rows={dayRows}
              limitCents={limitCents}
              rates={rates[d.date] ?? {}}
            />
          );
        })
      )}
    </>
  );
}
