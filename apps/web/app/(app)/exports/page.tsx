import type { Metadata } from "next";
import Link from "next/link";
import { and, desc, eq, gte, isNotNull, isNull, lte, sql } from "drizzle-orm";
import { exportBatches, receipts, users } from "@expense-receipts/db";
import {
  formatAmount,
  formatCents,
  formatDateRange,
  summarizeReceipts,
  type DateRange,
} from "@expense-receipts/core";
import { requireUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { checkDailyLimit } from "@/lib/daily-limit";
import {
  currentMonthRange,
  rangeQuery,
  readRequestedRange,
  todayInTaipei,
} from "@/lib/date-range";
import { OverLimitChips } from "../../_components/OverLimitChips";
import { RangeForm } from "../../_components/RangeForm";
import { ExportForm } from "./ExportForm";
import { listReopenedBatches } from "@/lib/reopen-export";
import { ReopenBatch } from "./ReopenBatch";

export const metadata: Metadata = { title: "匯出" };

// 匯出在 server action 裡當場做完:要讀每一張影像來打包 zip(ADR-0010)
export const maxDuration = 300;

/** 匯出紀錄上的期間:自訂區間的批次寫起訖日,更早的舊批次只有年月(ADR-0011) */
function batchPeriodLabel(b: {
  periodStart: string | null;
  periodEnd: string | null;
  periodYear: number;
  periodMonth: number;
}): string {
  if (b.periodStart && b.periodEnd) {
    return formatDateRange({ start: b.periodStart, end: b.periodEnd });
  }
  return `${b.periodYear}-${String(b.periodMonth).padStart(2, "0")}`;
}

export default async function ExportsPage({
  searchParams,
}: {
  searchParams: Promise<{ from?: string; to?: string; month?: string }>;
}) {
  // 頁面要自己檢查登入:共用外框(layout)在用戶端導覽的請求裡可以被略過
  await requireUser();
  const sp = await searchParams;
  const db = getDb();

  /**
   * 所有「已確認、列入報帳、未匯出」的單據落在哪段日期(條件與 core 的 isExportable 一致)。
   *
   * 沒指定區間時就用這一段當預設:使用者進來先看到「還有哪些沒匯出」,
   * 再自己把區間縮到某一趟出差。預設用當月的話常常是 0 筆,會以為匯出壞了。
   */
  const waitingQuery = db
    .select({
      first: sql<string | null>`min(${receipts.invoiceDate})`,
      last: sql<string | null>`max(${receipts.invoiceDate})`,
      count: sql<number>`count(*)::int`,
    })
    .from(receipts)
    .where(
      and(
        eq(receipts.status, "confirmed"),
        eq(receipts.excludedFromReport, false),
        isNull(receipts.exportBatchId),
        isNotNull(receipts.invoiceDate),
      ),
    );
  // 匯出紀錄跟區間無關,一起查
  const batchesQuery = db
    .select({
      id: exportBatches.id,
      periodYear: exportBatches.periodYear,
      periodMonth: exportBatches.periodMonth,
      periodStart: exportBatches.periodStart,
      periodEnd: exportBatches.periodEnd,
      receiptCount: exportBatches.receiptCount,
      currencyTotals: exportBatches.currencyTotals,
      filePath: exportBatches.filePath,
      imageZipPath: exportBatches.imageZipPath,
      createdAt: exportBatches.createdAt,
      createdByName: users.name,
      // 解開過的批次底下就沒有單據了(ADR-0014):檔案還在,但不是最新的
      isCurrent: sql<boolean>`exists (select 1 from ${receipts} where ${receipts.exportBatchId} = ${exportBatches.id})`,
    })
    .from(exportBatches)
    .leftJoin(users, eq(exportBatches.createdBy, users.id))
    .orderBy(desc(exportBatches.createdAt));

  const [[waiting], batches, reopened] = await Promise.all([
    waitingQuery,
    batchesQuery,
    listReopenedBatches(db),
  ]);
  const waitingRange: DateRange | null =
    waiting?.first && waiting.last ? { start: waiting.first, end: waiting.last } : null;

  const requested = readRequestedRange(sp);
  const range: DateRange =
    requested.kind === "ok" ? requested.range : (waitingRange ?? currentMonthRange());
  const label = formatDateRange(range);
  const inRange = and(
    gte(receipts.invoiceDate, range.start),
    lte(receipts.invoiceDate, range.end),
  );

  // 預覽:這個區間「已確認且尚未匯出」的單據 —— 就是按下匯出會被帶走的那些
  const pendingQuery = db
    .select({
      amount: receipts.amount,
      currency: receipts.currency,
      categoryId: receipts.categoryId,
      deductibility: receipts.deductibility,
    })
    .from(receipts)
    .where(
      and(
        eq(receipts.status, "confirmed"),
        eq(receipts.excludedFromReport, false),
        isNull(receipts.exportBatchId),
        inRange,
      ),
    );

  // 這個區間還沒確認的筆數:提醒使用者「先去確認,不然這批不會被匯出」
  const unconfirmedQuery = db
    .select({ id: receipts.id })
    .from(receipts)
    .where(
      and(
        eq(receipts.status, "pending_review"),
        eq(receipts.excludedFromReport, false),
        inRange,
      ),
    );

  const [pending, unconfirmed, { over: overLimit, uncertain }] = await Promise.all([
    pendingQuery,
    unconfirmedQuery,
    // 超過當日上限的日子:匯出前再提醒一次
    checkDailyLimit(range),
  ]);
  const summary = summarizeReceipts(pending);
  const outside = (waiting?.count ?? 0) - summary.count;

  return (
    <>
      <h1>匯出</h1>
      <p className="muted small">待確認與不列入的不會匯出</p>

      {reopened.map((b) => (
        <div className="banner banner-info" key={b.id}>
          <span>已解開 {formatDateRange(b.range)},改完或補上單據後再產生一次匯出檔</span>
          {b.undoable ? <ReopenBatch batchId={b.id} undo /> : null}
        </div>
      ))}
      {/* 解開整批後只匯出其中一天、或改了日期落到期間外,新檔案就會少單據 */}
      {requested.kind === "ok" && summary.count > 0 && outside > 0 && waitingRange ? (
        <p className="banner banner-warn">
          <span>
            還有 <strong>{outside}</strong> 筆未匯出的不在這段期間,{" "}
            <Link href={`/exports?${rangeQuery(waitingRange)}`} className="link-tap">
              改選全部
            </Link>
          </span>
        </p>
      ) : null}

      {waitingRange === null ? (
        <p className="banner">
          沒有待匯出的單據
        </p>
      ) : summary.count > 0 && outside > 0 ? null : (
        <p className="small muted">
          未匯出共 <strong>{waiting?.count ?? 0}</strong> 筆:
          <Link href={`/exports?${rangeQuery(waitingRange)}`} className="tnum link-tap">
            {formatDateRange(waitingRange)}
          </Link>
        </p>
      )}

      {requested.kind === "invalid" ? (
        <p className="banner banner-warn">
          <span>{requested.error},先顯示 {label}。</span>
        </p>
      ) : null}

      <RangeForm key={rangeQuery(range)} action="/exports" range={range} today={todayInTaipei()} />

      <section className="card">
        <h2 className="tnum">{label}</h2>
        {summary.count > 0 ? (
          <>
            <div className="stats">
              <div className="stat">
                <span className="stat-label">待匯出筆數</span>
                <span className="stat-value">{summary.count}</span>
              </div>
              {summary.byCurrency.map((c) => (
                <div className="stat" key={c.currency}>
                  <span className="stat-label">
                    {c.currency === "TWD" ? "台幣" : c.currency}({c.count} 筆)
                  </span>
                  <span className="stat-value">
                    {formatAmount((c.totalCents / 100).toFixed(2), c.currency)}
                  </span>
                </div>
              ))}
            </div>

            {summary.hasForeignCurrency ? (
              <p className="small muted">外幣列原幣,不換算台幣</p>
            ) : null}
          </>
        ) : (
          <p className="small muted">這段期間沒有可匯出的單據</p>
        )}
        <Link href={`/receipts/daily?${rangeQuery(range)}`} className="btn btn-sm">
          看每天的單據
        </Link>
      </section>

      {unconfirmed.length > 0 ? (
        <p className="banner banner-warn">
          {/* .banner 是直向的 flex:一句話要包成一個 span,不然粗體數字會自己斷成一行 */}
          <span>
            還有 <strong>{unconfirmed.length}</strong> 筆待確認,不會匯出。{" "}
            <Link href={`/receipts/daily?${rangeQuery(range)}`} className="link-tap">
              先去確認
            </Link>
          </span>
        </p>
      ) : null}

      {overLimit.length > 0 ? (
        <p className="banner banner-danger" role="alert">
          <strong>
            這段期間有 {overLimit.length} 天超過當日上限
          </strong>
          <OverLimitChips
            days={overLimit}
            hrefFor={(date) => `/receipts/daily?${rangeQuery(range)}#d-${date}`}
          />
        </p>
      ) : null}

      {uncertain.length > 0 ? (
        <p className="banner banner-warn">
          <span>
            有 <strong>{uncertain.length}</strong> 天查不到匯率,無法判斷是否超過上限:
            {uncertain
              .map((d) => `${d.date.slice(5).replace("-", "/")}(${d.missingRates.join("、")})`)
              .join("、")}
            。
          </span>
        </p>
      ) : null}

      <ExportForm
        from={range.start}
        to={range.end}
        label={label}
        count={summary.count}
        overLimitDays={overLimit.length}
        uncertainDays={uncertain.length}
      />

      <h2>匯出紀錄</h2>
      {batches.length === 0 ? (
        <p className="muted small">還沒有任何匯出紀錄。</p>
      ) : (
        <div className="list">
          {batches.map((b) => (
            <div className="item" key={b.id}>
              <span className="item-title tnum">{batchPeriodLabel(b)}</span>
              <span className="item-amount">
                {Object.entries(b.currencyTotals ?? {}).map(([cur, total]) => (
                  <span key={cur} className="stack-sm">
                    {formatAmount(total, cur)}
                  </span>
                ))}
              </span>
              <span className="item-meta">
                <span className="chip">{b.receiptCount} 筆</span>
                {b.isCurrent ? null : <span className="chip chip-locked">舊版</span>}
                <span className="tnum">{b.createdAt.toISOString().slice(0, 16).replace("T", " ")}</span>
                <span>{b.createdByName ?? "—"}</span>
              </span>
              {b.filePath || b.imageZipPath || b.isCurrent ? (
                <span className="item-actions">
                  {b.filePath ? (
                    <a href={`/exports/${b.id}/download?file=csv`} className="btn btn-sm">
                      下載 CSV
                    </a>
                  ) : null}
                  {b.imageZipPath ? (
                    <a href={`/exports/${b.id}/download?file=zip`} className="btn btn-sm">
                      下載 zip(含照片)
                    </a>
                  ) : null}
                  {b.isCurrent ? <ReopenBatch batchId={b.id} /> : null}
                </span>
              ) : null}
            </div>
          ))}
        </div>
      )}
    </>
  );
}
