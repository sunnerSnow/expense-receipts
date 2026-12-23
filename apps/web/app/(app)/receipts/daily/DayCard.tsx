"use client";

import { startTransition, useActionState, useState, type FormEvent } from "react";
import Link from "next/link";
import {
  amountToCents,
  formatAmount,
  formatCurrencyCents,
  normalizeCurrency,
  pickForDailyLimit,
  summarizeDailySpend,
  toUsdCents,
  type DayRates,
} from "@expense-receipts/core";
import { saveDayExclusions, type DayActionState } from "./actions";

export interface DayRow {
  id: string;
  title: string;
  sellerName: string | null;
  sellerNameZh: string | null;
  sellerTaxId: string | null;
  amount: string;
  currency: string;
  excluded: boolean;
  /** 已匯出:不能再改(鐵律 5) */
  locked: boolean;
  statusLabel: string;
  statusChip: string;
  category: string;
}

const WEEKDAYS = ["日", "一", "二", "三", "四", "五", "六"];

/** `YYYY-MM-DD` 是星期幾。用 UTC 解析再用 UTC 讀,不受瀏覽器時區影響(伺服器與瀏覽器算出來要一樣) */
function weekdayOf(date: string): string {
  return WEEKDAYS[new Date(`${date}T00:00:00Z`).getUTCDay()] ?? "";
}

/**
 * 一天的明細:每張單據一列,勾選「不列入」之後上面的合計當場跟著變 ——
 * 使用者要看得到「再剔掉哪一張就回到上限內」,不能等存檔後才知道。
 *
 * 勾選是這個元件自己的狀態;合計、是否超過都是在 render 時從勾選算出來的
 * (計算規則在 core 的 `summarizeDailySpend`,跟伺服器用的是同一個函式)。
 * 存檔才會寫進資料庫。
 */
export function DayCard({
  date,
  rows,
  limitCents,
  rates,
}: {
  date: string;
  rows: DayRow[];
  /** 當日上限(美金分);null = 沒設 */
  limitCents: number | null;
  /** 這一天的匯率(1 美金 = 多少) */
  rates: DayRates;
}) {
  const [excluded, setExcluded] = useState(
    () => new Set(rows.filter((r) => r.excluded).map((r) => r.id)),
  );
  /** 自動挑選還沒確認時,放使用者原本的勾選;按取消就回到這裡 */
  const [beforePick, setBeforePick] = useState<Set<string> | null>(null);
  const [pickNote, setPickNote] = useState<string | null>(null);
  const [state, action, pending] = useActionState(
    async (prev: DayActionState, data: FormData) => {
      const result = await saveDayExclusions(prev, data);
      // 存失敗時還要能取消,所以成功才清掉
      if (!result.error) setBeforePick(null);
      return result;
    },
    {} as DayActionState,
  );

  const [day] = summarizeDailySpend(
    rows.map((r) => ({
      invoiceDate: date,
      amount: r.amount,
      currency: r.currency,
      excludedFromReport: excluded.has(r.id),
    })),
    limitCents,
    { [date]: rates },
  );
  const isOver = day?.isOver ?? false;
  const usdCents = day?.usdCents ?? 0;
  const missingRates = day?.missingRates ?? [];
  const spends = (day?.currencies ?? []).filter((c) => c.totalCents > 0);

  const rateText = (currency: string) => {
    const rate = rates[currency];
    return rate === undefined ? "" : `(1 美金 = ${Number(rate.toPrecision(5))} ${currency})`;
  };
  const overOriginal = day?.overByCurrency ?? [];

  const dirty = rows.some((r) => r.excluded !== excluded.has(r.id));
  const editable = rows.some((r) => !r.locked);
  const canPick = limitCents !== null && beforePick === null && rows.filter((r) => !r.locked).length > 1;

  /*
    自己接 submit、不用 <form action>:React 在 action 完成後會把表單重設回初始值,
    而勾選框是受控的(由上面的 state 決定)—— 重設只改到 DOM、state 沒變,
    結果是資料存對了、畫面上的勾卻不見了(實際踩到)。
  */
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    startTransition(() => action(data));
  }

  /** 只是預覽,按「確認」才算數 */
  function autoPick() {
    if (limitCents === null) return;
    const drop = pickForDailyLimit(
      rows.map((r) => ({ ...r, excluded: excluded.has(r.id) })),
      limitCents,
      rates,
    );
    if (drop === null) return setPickNote("沒有放得進上限的單據");
    if (drop.length === excluded.size && drop.every((id) => excluded.has(id))) {
      return setPickNote("現在就是最接近的組合");
    }
    setPickNote(null);
    setBeforePick(excluded);
    setExcluded(new Set(drop));
  }

  function cancelPick() {
    if (beforePick !== null) setExcluded(beforePick);
    setBeforePick(null);
  }

  function toggle(id: string, checked: boolean) {
    setPickNote(null);
    setExcluded((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  return (
    <form onSubmit={submit} className="card day-card" id={`d-${date}`} data-over={isOver}>
      <div className="row-between">
        <h2 className="tnum">
          {date.slice(5).replace("-", "/")}
          <span className="day-weekday">週{weekdayOf(date)}</span>
        </h2>
        {isOver ? <span className="chip chip-danger">超過上限</span> : null}
      </div>

      {/* 跟上限比的是美金合計;原幣與用的匯率列在下面,對得回單據上的數字 */}
      <div className="day-currency">
        <div className="stats">
          <div className="stat">
            <span className="stat-label">列入報帳(折合美金)</span>
            <span className="stat-value">{formatCurrencyCents(usdCents, "USD")}</span>
          </div>
          {limitCents !== null ? (
            <div className="stat">
              <span className="stat-label">{isOver ? "超出" : "還可以報"}</span>
              <span className="stat-value">
                {formatCurrencyCents(isOver ? (day?.overCents ?? 0) : limitCents - usdCents, "USD")}
              </span>
              {overOriginal.length > 0 ? (
                <span className="small muted tnum">
                  約 {overOriginal.map((o) => formatCurrencyCents(o.cents, o.currency)).join(" 或 ")}
                </span>
              ) : null}
            </div>
          ) : null}
        </div>
        {limitCents !== null ? (
          /* 原生 <progress>:長度由 value/max 決定,不必寫內嵌樣式;超過時維持滿格 */
          <progress
            className="meter"
            value={Math.min(usdCents, limitCents)}
            max={limitCents}
            data-over={isOver}
            aria-label={`已用當日上限的 ${Math.round((usdCents / limitCents) * 100)}%`}
          />
        ) : null}
        {spends.length > 0 ? (
          <p className="small muted tnum">
            原幣{" "}
            {spends
              .map((c) => formatCurrencyCents(c.totalCents, c.currency) + rateText(c.currency))
              .join("、")}
          </p>
        ) : null}
      </div>

      {missingRates.length > 0 ? (
        <p className="banner banner-warn">
          <span>
            查不到 {missingRates.join("、")} 的匯率,<strong>沒有算進合計</strong>
          </span>
        </p>
      ) : null}

      {canPick ? (
        <button type="button" className="btn btn-sm" onClick={autoPick} disabled={pending}>
          自動挑到接近上限
        </button>
      ) : null}
      {pickNote ? <p className="small" role="status">{pickNote}</p> : null}

      <ul className="day-rows">
        {rows.map((r) => {
          const off = excluded.has(r.id);
          const code = normalizeCurrency(r.currency);
          const usd = code === "USD" ? null : toUsdCents(amountToCents(r.amount), code, rates);
          return (
            <li key={r.id} className="day-row" data-off={off}>
              {r.locked ? null : <input type="hidden" name="id" value={r.id} />}
              <label className="day-check">
                <input
                  type="checkbox"
                  name="exclude"
                  value={r.id}
                  checked={off}
                  disabled={r.locked}
                  onChange={(e) => toggle(r.id, e.target.checked)}
                />
                <span>不列入</span>
              </label>
              <Link href={`/receipts/${r.id}`} className="day-row-main">
                <span className="item-title">{r.title}</span>
                <span className="item-meta">
                  <span className={r.statusChip}>{r.statusLabel}</span>
                  <span className="chip">{r.category}</span>
                </span>
              </Link>
              <span className="item-amount">
                {formatAmount(r.amount, r.currency)}
                {usd !== null ? (
                  <span className="item-usd">約 {formatCurrencyCents(usd, "USD")}</span>
                ) : null}
              </span>
            </li>
          );
        })}
      </ul>

      {state.error ? <p className="error-text">{state.error}</p> : null}
      {state.saved && !dirty ? <p className="ok-text">已儲存</p> : null}

      {beforePick !== null ? (
        <div className="grid-2">
          <button type="button" className="btn" onClick={cancelPick} disabled={pending}>
            取消
          </button>
          <button type="submit" className="btn btn-primary" disabled={pending}>
            {pending ? "儲存中…" : "確認"}
          </button>
        </div>
      ) : editable ? (
        <button type="submit" className="btn btn-block" disabled={pending || !dirty}>
          {pending ? (
            <>
              <span className="spinner" aria-hidden="true" /> 儲存中…
            </>
          ) : dirty ? (
            "儲存"
          ) : (
            "沒有變更"
          )}
        </button>
      ) : (
        <p className="small muted">都已匯出</p>
      )}
    </form>
  );
}
