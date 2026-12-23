import Form from "next/form";
import Link from "next/link";
import { Mascot } from "../../_components/Mascot";
import { and, asc, count, desc, eq, gte, inArray, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import { categories, receipts } from "@expense-receipts/db";
import {
  formatAmount,
  formatCents,
  sortByDateAndShop,
  summarizeReceipts,
  RECEIPT_STATUSES,
  type ReceiptStatus,
} from "@expense-receipts/core";
import { requireUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { checkDailyLimit, monthBounds } from "@/lib/daily-limit";
import { OverLimitChips } from "../../_components/OverLimitChips";
import { monthToDateRange } from "@expense-receipts/core";
import {
  DEDUCTIBILITY_CHIP,
  DEDUCTIBILITY_LABELS,
  STATUS_CHIP,
  STATUS_LABELS,
  sellerTitle,
} from "@/lib/labels";

function currentMonth(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

function isStatus(v: string | undefined): v is ReceiptStatus {
  return v !== undefined && (RECEIPT_STATUSES as readonly string[]).includes(v);
}

export default async function ReceiptsPage({
  searchParams,
}: {
  searchParams: Promise<{ month?: string; status?: string }>;
}) {
  // 頁面要自己檢查登入:共用外框(layout)在用戶端導覽的請求裡可以被略過
  await requireUser();
  const sp = await searchParams;
  const status = isStatus(sp.status) ? sp.status : undefined;
  const db = getDb();

  /**
   * 有單據的月份。
   *
   * 為什麼需要:報帳的實際節奏是「事後補上個月的單據」(出差回來才整理),
   * 所以預設顯示當月常常是空的 —— 使用者會以為資料不見了。有了這份清單就能
   * 一是挑出合理的預設月份,二是在畫面上直接給快速切換的連結。
   */
  const monthsQuery = db
    .select({
      month: sql<string>`to_char(${receipts.invoiceDate}, 'YYYY-MM')`,
      count: sql<number>`count(*)::int`,
    })
    .from(receipts)
    .where(isNotNull(receipts.invoiceDate))
    .groupBy(sql`to_char(${receipts.invoiceDate}, 'YYYY-MM')`)
    .orderBy(desc(sql`to_char(${receipts.invoiceDate}, 'YYYY-MM')`));

  /**
   * 「待處理」不受月份篩選限制。
   *
   * 原因:AI 辨識中的單據還沒有日期(invoice_date 是 NULL),沒讀出日期的也一樣 ——
   * 這些單據落在所有月份區間之外,只靠下面那張表會整批消失不見。
   */
  const attentionQuery = db
    .select({
      id: receipts.id,
      recognitionStatus: receipts.recognitionStatus,
      recognitionError: receipts.recognitionError,
      invoiceDate: receipts.invoiceDate,
      sellerName: receipts.sellerName,
      amount: receipts.amount,
    })
    .from(receipts)
    .where(
      and(
        eq(receipts.status, "pending_review"),
        or(inArray(receipts.recognitionStatus, ["queued", "failed"]), isNull(receipts.invoiceDate)),
      ),
    )
    .orderBy(desc(receipts.createdAt));

  // 互不相關的查詢一起送,不要一個等一個:每多等一趟,切換頁面就多慢一趟
  const pendingQuery = db
    .select({ count: count() })
    .from(receipts)
    // 標成不列入報帳的不用再審,跟待審核頁的張數一致
    .where(and(eq(receipts.status, "pending_review"), eq(receipts.excludedFromReport, false)));
  const [monthsWithData, attention, [pending]] = await Promise.all([
    monthsQuery,
    attentionQuery,
    pendingQuery,
  ]);
  const pendingCount = pending?.count ?? 0;

  const requested = sp.month && /^\d{4}-\d{2}$/.test(sp.month) ? sp.month : null;
  // 沒指定月份時:當月有資料就用當月,否則退到最近一個有資料的月份
  const defaultMonth = monthsWithData.some((m) => m.month === currentMonth())
    ? currentMonth()
    : (monthsWithData[0]?.month ?? currentMonth());
  const month = requested ?? defaultMonth;
  const autoSwitched = requested === null && month !== currentMonth();
  const { start, next } = monthBounds(month);

  const conds = [gte(receipts.invoiceDate, start), lt(receipts.invoiceDate, next)];
  if (status) conds.push(eq(receipts.status, status));

  const [{ over: overLimit }, unsorted] = await Promise.all([
    checkDailyLimit(monthToDateRange(month) ?? { start, end: start }),
    // 只拿畫面要用的欄位:整列會連辨識原始資料(raw_data)一起搬出來
    db
      .select({
        id: receipts.id,
        invoiceDate: receipts.invoiceDate,
        sellerName: receipts.sellerName,
        sellerNameZh: receipts.sellerNameZh,
        sellerTaxId: receipts.sellerTaxId,
        amount: receipts.amount,
        currency: receipts.currency,
        status: receipts.status,
        deductibility: receipts.deductibility,
        excludedFromReport: receipts.excludedFromReport,
        categoryId: receipts.categoryId,
        categoryName: categories.name,
      })
      .from(receipts)
      .leftJoin(categories, eq(receipts.categoryId, categories.id))
      .where(and(...conds))
      .orderBy(asc(receipts.createdAt), asc(receipts.id)),
  ]);
  // 新的日期在前,同一天的依商店排
  const rows = sortByDateAndShop(unsorted, "desc");

  // 不列入報帳的單據照樣列在下面(找得到、改得回來),但不算進統計
  const excludedCount = rows.filter((r) => r.excludedFromReport).length;
  const summary = summarizeReceipts(rows.filter((r) => !r.excludedFromReport));

  const catNames = new Map<string, string>();
  for (const r of rows) if (r.categoryId && r.categoryName) catNames.set(r.categoryId, r.categoryName);

  return (
    <>
      <div className="row-between">
        <h1>單據列表</h1>
        <span className="muted small tnum">{month}</span>
      </div>

      {pendingCount > 0 ? (
        <Link href="/receipts/review" className="btn btn-primary btn-block">
          審核 {pendingCount} 張待確認的單據
        </Link>
      ) : null}

      {/*
        待處理不受月份限制:辨識中或缺日期的單據不屬於任何月份,
        放在最上面才不會整批消失(這是實際踩過的坑)。
      */}
      {attention.length > 0 ? (
        <section className="banner banner-warn">
          <strong>待處理({attention.length})</strong>
          <span className="small">辨識中或缺日期的單據不屬於任何月份,補齊資料並確認入帳後就會離開這裡。</span>
          <div className="list">
            {attention.map((a) => (
              <Link key={a.id} href={`/receipts/${a.id}`} className="item">
                <span className="item-title">{a.sellerName ?? "(尚未辨識)"}</span>
                <span className="item-amount tnum">{a.invoiceDate ?? "—"}</span>
                <span className="item-meta">
                  {a.recognitionStatus === "queued" ? (
                    <span className="chip chip-info">
                      <span className="spinner" aria-hidden="true" /> 辨識中
                    </span>
                  ) : a.recognitionStatus === "failed" ? (
                    <>
                      <span className="chip chip-danger">辨識失敗</span>
                      <span>{a.recognitionError ?? "原因未知"}</span>
                    </>
                  ) : (
                    <span className="chip chip-warn">缺日期</span>
                  )}
                </span>
              </Link>
            ))}
          </div>
        </section>
      ) : null}

      {/* 有單據的月份直接列出來:預設當月常常是空的,不給入口會讓人以為資料不見了 */}
      {monthsWithData.length > 0 ? (
        <div className="row small">
          <span className="muted">有單據的月份</span>
          {monthsWithData.map((m) => (
            <Link
              key={m.month}
              href={`/receipts?month=${m.month}`}
              className={m.month === month ? "chip chip-warn" : "chip"}
            >
              <span className="tnum">{m.month}</span>
              <span className="muted tnum">{m.count}</span>
            </Link>
          ))}
        </div>
      ) : null}

      {/* 超過當日上限的提醒:只提醒、不擋,到每日明細去決定哪幾張不要報 */}
      {overLimit.length > 0 ? (
        <p className="banner banner-danger" role="alert">
          <strong>
            {month} 有 {overLimit.length} 天超過當日上限
          </strong>
          <OverLimitChips
            days={overLimit}
            hrefFor={(date) => `/receipts/daily?month=${month}#d-${date}`}
          />
        </p>
      ) : null}

      {autoSwitched ? (
        <p className="small muted">
          {currentMonth()} 沒有單據,已自動顯示最近有資料的 <strong>{month}</strong>。
        </p>
      ) : null}

      <section className="card">
        {/*
          只顯示有意義的數字:全是外幣的月份不需要看到兩個 NT$0。
          外幣不併入台幣總額(340 泰銖不是 340 台幣),各幣別分開列。
        */}
        <div className="stats">
          <div className="stat">
            <span className="stat-label">筆數</span>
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
          {summary.deductibleCents > 0 ? (
            <div className="stat">
              <span className="stat-label">可扣抵進項</span>
              <span className="stat-value">{formatCents(summary.deductibleCents)}</span>
            </div>
          ) : null}
        </div>

        {excludedCount > 0 ? (
          <p className="small muted">
            另有 {excludedCount} 筆標記為「不列入報帳」,沒有算進上面的數字。
          </p>
        ) : null}

        {summary.hasForeignCurrency ? (
          <p className="small muted">
            外幣金額是單據上的原幣,未換算台幣;可扣抵進項與分類小計只計台幣單據。
          </p>
        ) : null}

        <Link href={`/receipts/daily?month=${month}`} className="btn btn-sm">
          看每日明細與當日上限
        </Link>

        {summary.byCategory.length > 0 ? (
          <details>
            <summary className="small">分類小計</summary>
            <div className="table-wrap">
              <table className="table">
                <tbody>
                  {summary.byCategory.map((c) => (
                    <tr key={c.categoryId ?? "__none__"}>
                      <td>{c.categoryId ? (catNames.get(c.categoryId) ?? "(未知分類)") : "未分類"}</td>
                      <td className="num muted">{c.count} 筆</td>
                      <td className="num">{formatCents(c.totalCents)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        ) : null}
      </section>

      {/* 月份切換已有上面的 chip,精確篩選收進 details 免得占掉半個螢幕 */}
      <details className="card-flat">
        <summary className="small">
          進階篩選{status ? `:${STATUS_LABELS[status]}` : ""}
        </summary>
        <Form action="/receipts" className="stack stack-inset">
          <div className="grid-2">
            <div className="field">
              <label htmlFor="f-month">月份</label>
              <input id="f-month" className="input" type="month" name="month" defaultValue={month} />
            </div>
            <div className="field">
              <label htmlFor="f-status">狀態</label>
              <select id="f-status" className="select" name="status" defaultValue={status ?? ""}>
                <option value="">全部</option>
                {RECEIPT_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {STATUS_LABELS[s]}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <button type="submit" className="btn btn-sm">
            套用
          </button>
        </Form>
      </details>

      {rows.length === 0 ? (
        <div className="empty">
          <Mascot />
          <p>{month} 還沒有單據,拍一張給我吧。</p>
          <Link href="/receipts/new" className="btn btn-primary">
            ＋ 上傳單據
          </Link>
        </div>
      ) : (
        <div className="list">
          {rows.map((rec) => {
            return (
              <Link key={rec.id} href={`/receipts/${rec.id}`} className="item">
                <span className="item-title">{sellerTitle(rec, "(未填賣方)")}</span>
                <span className="item-amount">{formatAmount(rec.amount, rec.currency)}</span>
                <span className="item-meta">
                  <span className="tnum">{rec.invoiceDate}</span>
                  <span className={STATUS_CHIP[rec.status]}>{STATUS_LABELS[rec.status]}</span>
                  {rec.excludedFromReport ? (
                    <span className="chip chip-locked">不列入報帳</span>
                  ) : null}
                  <span className="chip">{rec.categoryName ?? "未分類"}</span>
                  {rec.deductibility ? (
                    <span className={DEDUCTIBILITY_CHIP[rec.deductibility]}>
                      {DEDUCTIBILITY_LABELS[rec.deductibility]}
                    </span>
                  ) : null}
                </span>
              </Link>
            );
          })}
        </div>
      )}
    </>
  );
}
