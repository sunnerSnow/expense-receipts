import type { Metadata } from "next";
import Link from "next/link";
import { Mascot } from "../../_components/Mascot";
import { and, count, desc, eq, inArray, isNotNull, isNull, lt, or } from "drizzle-orm";
import { receipts } from "@expense-receipts/db";
import { formatCurrencyCents, isCalendarDate, summarizeDailySpend } from "@expense-receipts/core";
import { requireUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { getDailyLimit } from "@/lib/daily-limit";
import { shortDate, weekdayOf } from "@/lib/day-label";
import { getUsdRates } from "@/lib/exchange-rates";
import { receiptHref } from "@/lib/return-path";

export const metadata: Metadata = { title: "單據列表" };

/** 一頁列幾天(只算有單據的日子) */
const DAYS_PER_PAGE = 14;

/**
 * 單據首頁:一天一列,新的在前;點進去看那一天的單據。
 *
 * 報帳以一天為單位,這裡不把單據攤開,也不分月份。更早的日子用 `?before=日期` 往前翻。
 */
export default async function ReceiptsPage({
  searchParams,
}: {
  searchParams: Promise<{ before?: string | string[] }>;
}) {
  // 頁面要自己檢查登入:共用外框(layout)在用戶端導覽的請求裡可以被略過
  await requireUser();
  const sp = await searchParams;
  const before = typeof sp.before === "string" && isCalendarDate(sp.before) ? sp.before : null;
  const db = getDb();

  /**
   * 「待處理」不看日期。
   *
   * 原因:AI 辨識中的單據還沒有日期(invoice_date 是 NULL),沒讀出日期的也一樣 ——
   * 這些單據不屬於任何一天,只靠下面的清單會整批消失不見。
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

  // 多拿一天,才知道後面還有沒有
  const datesQuery = db
    .selectDistinct({ date: receipts.invoiceDate })
    .from(receipts)
    .where(before === null ? isNotNull(receipts.invoiceDate) : lt(receipts.invoiceDate, before))
    .orderBy(desc(receipts.invoiceDate))
    .limit(DAYS_PER_PAGE + 1);

  const [dateRows, attention, [pending], limitCents] = await Promise.all([
    datesQuery,
    attentionQuery,
    pendingQuery,
    getDailyLimit(),
  ]);
  const pendingCount = pending?.count ?? 0;
  const dates = dateRows.flatMap((d) => (d.date === null ? [] : [d.date])).slice(0, DAYS_PER_PAGE);
  const oldest = dates.at(-1);
  const hasMore = dateRows.length > DAYS_PER_PAGE;

  const rows =
    dates.length === 0
      ? []
      : await db
          .select({
            invoiceDate: receipts.invoiceDate,
            amount: receipts.amount,
            currency: receipts.currency,
            status: receipts.status,
            excludedFromReport: receipts.excludedFromReport,
          })
          .from(receipts)
          .where(inArray(receipts.invoiceDate, dates));
  const rates = await getUsdRates(rows.map((r) => ({ date: r.invoiceDate, currency: r.currency })));
  const days = summarizeDailySpend(rows, limitCents, rates).map((d) => {
    const reported = rows.filter((r) => r.invoiceDate === d.date && !r.excludedFromReport);
    return {
      ...d,
      pending: reported.filter((r) => r.status === "pending_review").length,
      allExported: reported.length > 0 && reported.every((r) => r.status === "exported"),
    };
  });

  return (
    <>
      <h1>單據列表</h1>

      {pendingCount > 0 ? (
        <Link href="/receipts/review" className="btn btn-primary btn-block">
          審核 {pendingCount} 張待確認的單據
        </Link>
      ) : null}

      {/*
        待處理不看日期:辨識中或缺日期的單據不屬於任何一天,
        放在最上面才不會整批消失(這是實際踩過的坑)。
      */}
      {attention.length > 0 ? (
        <section className="banner banner-warn">
          <strong>待處理({attention.length})</strong>
          <div className="list">
            {attention.map((a) => (
              <Link key={a.id} href={receiptHref(a.id, before === null ? "/receipts" : `/receipts?before=${before}`)} className="item">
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

      {days.length === 0 ? (
        <div className="empty">
          <Mascot />
          <p>{before === null ? "還沒有單據,拍一張給我吧。" : "沒有更早的單據了。"}</p>
          <Link href="/receipts/new" className="btn btn-primary">
            ＋ 上傳單據
          </Link>
        </div>
      ) : (
        <div className="list">
          {days.map((d) => (
            <Link key={d.date} href={`/receipts/daily?from=${d.date}&to=${d.date}`} className="item">
              <span className="item-title tnum">
                {shortDate(d.date)}
                <span className="day-weekday">週{weekdayOf(d.date)}</span>
              </span>
              <span className="item-amount">{formatCurrencyCents(d.usdCents, "USD")}</span>
              <span className="item-meta">
                <span className="tnum">{d.count} 張</span>
                {d.pending > 0 ? <span className="chip chip-warn">{d.pending} 張待確認</span> : null}
                {d.isOver ? (
                  <span className="chip chip-danger tnum">
                    超出 {formatCurrencyCents(d.overCents, "USD")}
                  </span>
                ) : null}
                {d.missingRates.length > 0 ? (
                  <span className="chip chip-warn">{d.missingRates.join("、")} 沒有匯率</span>
                ) : null}
                {d.allExported ? <span className="chip chip-locked">已匯出</span> : null}
              </span>
            </Link>
          ))}
        </div>
      )}

      {before !== null || hasMore ? (
        <div className="row">
          {before !== null ? (
            <Link href="/receipts" className="btn btn-sm">
              回最新
            </Link>
          ) : null}
          {hasMore ? (
            <Link href={`/receipts?before=${oldest}`} className="btn btn-sm spread">
              更早的日子
            </Link>
          ) : null}
        </div>
      ) : null}
    </>
  );
}
