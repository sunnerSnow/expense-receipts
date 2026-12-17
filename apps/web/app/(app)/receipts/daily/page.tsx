import Link from "next/link";
import { and, asc, desc, eq, gte, lt } from "drizzle-orm";
import { categories, receipts } from "@expense-receipts/db";
import { formatCents, summarizeDailySpend } from "@expense-receipts/core";
import { requireUser } from "@/lib/auth";
import { getDailyLimitCents, monthBounds } from "@/lib/daily-limit";
import { getDb } from "@/lib/db";
import { STATUS_CHIP, STATUS_LABELS } from "@/lib/labels";
import { Mascot } from "../../../_components/Mascot";
import { DayCard, type DayRow } from "./DayCard";
import { LimitForm } from "./LimitForm";

function currentMonth(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

/**
 * 每日明細:一個月裡每一天報了哪些單據、合計多少、有沒有超過當日上限。
 *
 * 超過的那一天會標出來,使用者在這裡勾選哪幾張不列入報帳。上限只是提醒 ——
 * 不勾、照樣匯出也可以,決定權在使用者(規則在 core 的 `summarizeDailySpend`)。
 */
export default async function DailyPage({
  searchParams,
}: {
  searchParams: Promise<{ month?: string }>;
}) {
  const user = await requireUser();
  const sp = await searchParams;
  const month = sp.month && /^\d{4}-(0[1-9]|1[0-2])$/.test(sp.month) ? sp.month : currentMonth();
  const { start, next } = monthBounds(month);

  const [limitCents, rows] = await Promise.all([
    getDailyLimitCents(),
    getDb()
      .select()
      .from(receipts)
      .leftJoin(categories, eq(receipts.categoryId, categories.id))
      .where(and(gte(receipts.invoiceDate, start), lt(receipts.invoiceDate, next)))
      .orderBy(desc(receipts.invoiceDate), asc(receipts.createdAt)),
  ]);

  const days = summarizeDailySpend(
    rows.map((r) => r.receipts),
    limitCents,
  );
  const overDays = days.filter((d) => d.isOver);

  const rowsByDate = new Map<string, DayRow[]>();
  for (const r of rows) {
    const rec = r.receipts;
    if (!rec.invoiceDate) continue;
    const list = rowsByDate.get(rec.invoiceDate) ?? [];
    list.push({
      id: rec.id,
      title: rec.sellerName ?? rec.sellerTaxId ?? "(未填賣方)",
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
      <Link href={`/receipts?month=${month}`} className="small">
        ← 回列表
      </Link>
      <div className="row-between">
        <h1>每日明細</h1>
        <span className="muted small tnum">{month}</span>
      </div>

      <section className="card">
        <div className="stats">
          <div className="stat">
            <span className="stat-label">當日上限</span>
            <span className="stat-value">
              {limitCents === null ? "未設定" : formatCents(limitCents)}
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
              ? "還沒設定上限。設定之後,超過的日子會在這裡和月結頁提醒你。"
              : "還沒設定上限,請管理者到這一頁設定。"}
          </p>
        ) : (
          <p className="small muted">
            只算列入報帳的台幣單據。上限是提醒,不會擋住匯出 —— 超過時要不要剔掉由你決定。
          </p>
        )}
        {user.role === "admin" ? (
          <details>
            <summary className="small">{limitCents === null ? "設定上限" : "修改上限"}</summary>
            <LimitForm current={limitCents === null ? "" : String(limitCents / 100)} />
          </details>
        ) : null}
      </section>

      {overDays.length > 0 ? (
        <p className="banner banner-danger" role="alert">
          <strong>{month} 有 {overDays.length} 天超過當日上限</strong>
          <span className="row small">
            {overDays.map((d) => (
              <a key={d.date} href={`#d-${d.date}`} className="chip chip-danger tnum">
                {d.date.slice(5).replace("-", "/")} 超出 {formatCents(d.overCents)}
              </a>
            ))}
          </span>
        </p>
      ) : null}

      <details className="card-flat">
        <summary className="small">換一個月份</summary>
        <form method="get" className="row stack-inset">
          <div className="field">
            <label htmlFor="d-month">月份</label>
            <input id="d-month" className="input" type="month" name="month" defaultValue={month} />
          </div>
          <button type="submit" className="btn btn-sm">
            查看
          </button>
        </form>
      </details>

      {days.length === 0 ? (
        <div className="empty">
          <Mascot />
          <p>{month} 還沒有單據。</p>
        </div>
      ) : (
        days.map((d) => {
          const dayRows = rowsByDate.get(d.date) ?? [];
          return (
            <DayCard key={d.date} date={d.date}
              rows={dayRows}
              limitCents={limitCents}
            />
          );
        })
      )}
    </>
  );
}
