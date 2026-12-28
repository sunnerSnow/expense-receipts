"use client";

import { startTransition, useActionState, useState, type FormEvent } from "react";
import Link from "next/link";
import {
  BATCH_ACTION_MAX,
  amountToCents,
  formatAmount,
  formatCurrencyCents,
  formatDateRange,
  normalizeCurrency,
  pickForDailyLimit,
  summarizeDailySpend,
  toUsdCents,
  type DayRates,
  type ReceiptLineItem,
} from "@expense-receipts/core";
import { coverRanges, rangeQuery } from "@/lib/date-range";
import { shortDate, weekdayOf } from "@/lib/day-label";
import { readDayDraft, writeDayDraft } from "@/lib/drafts";
import { receiptHref } from "@/lib/return-path";
import { PeekAllButton, ReceiptPeek, canPeek, withId } from "../../../_components/ReceiptItems";
import { runBatch, type BatchState } from "../review/actions";
import type { ReopenedBatch } from "@/lib/reopen-export";
import { reopenDay, saveDayExclusions, undoReopenDay, type DayActionState } from "./actions";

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
  /** 從哪一批解開的(ADR-0015) */
  reopenedFrom: string | null;
  statusLabel: string;
  statusChip: string;
  category: string;
  /** 待確認 */
  pending: boolean;
  /** 待確認、但還不能入帳的原因 */
  blocker: string | null;
  /** 同一天同店同金額,可能是同一張拍了兩次 */
  duplicate: boolean;
  /** 辨識後要人核對的幾點 */
  warnings: string[];
  hasImage: boolean;
  lineItems: ReceiptLineItem[];
}

/**
 * 一天的明細:每張單據一列,打勾的列入報帳,取消打勾上面的合計當場跟著變 ——
 * 使用者要看得到「再剔掉哪一張就回到上限內」,不能等存檔後才知道。
 *
 * 勾選是這個元件自己的狀態;合計、是否超過都是在 render 時從勾選算出來的
 * (計算規則在 core 的 `summarizeDailySpend`,跟伺服器用的是同一個函式)。
 * 存檔才會寫進資料庫;還沒存的記在 `lib/drafts`,點進單據再回來還在。
 */
export function DayCard({
  date,
  rows,
  limitCents,
  rates,
  reopened,
  back,
  single = false,
}: {
  date: string;
  rows: DayRow[];
  /** 當日上限(美金分);null = 沒設 */
  limitCents: number | null;
  /** 這一天的匯率(1 美金 = 多少) */
  rates: DayRates;
  /** 這一天有單據、解開後還沒重新匯出的那幾批 */
  reopened: ReopenedBatch[];
  /** 目前這一頁的網址,點進單據後才回得來 */
  back: string;
  /** 整頁只看這一天:日期已經是頁面標題,卡片裡不再寫一次 */
  single?: boolean;
}) {
  const [excluded, setExcluded] = useState(() => {
    const changed = readDayDraft(date)?.changed;
    const isOff = (r: DayRow) => (r.locked ? r.excluded : (changed?.get(r.id) ?? r.excluded));
    return new Set(rows.filter(isOff).map((r) => r.id));
  });
  /** 自動挑選還沒確認時,放使用者原本的勾選;按取消就回到這裡 */
  const [beforePick, setBeforePick] = useState<ReadonlySet<string> | null>(
    () => readDayDraft(date)?.beforePick ?? null,
  );
  const [pickNote, setPickNote] = useState<string | null>(null);
  const [state, action, pending] = useActionState(
    async (prev: DayActionState, data: FormData) => {
      const result = await saveDayExclusions(prev, data);
      // 存失敗時還要能取消,所以成功才清掉
      if (!result.error) {
        setBeforePick(null);
        writeDayDraft(date, null);
      }
      return result;
    },
    {} as DayActionState,
  );

  const [confirmState, confirmAction, confirming] = useActionState(runBatch, {} as BatchState);
  const [reopenState, reopenAction, reopening] = useActionState(reopenDay, {} as DayActionState);
  const [undoState, undoAction, undoing] = useActionState(
    async (prev: DayActionState, data: FormData) => {
      const result = await undoReopenDay(prev, data);
      if (!result.error) {
        // 鎖回去的那幾張,還沒存的勾選就不算了;其他的留著
        const relocked = rows.filter((r) => reopened.some((b) => b.id === r.reopenedFrom));
        const ids = new Set(relocked.map((r) => r.id));
        change(new Set([...(beforePick ?? excluded)].filter((id) => !ids.has(id))), null);
      }
      return result;
    },
    {} as DayActionState,
  );
  /** 展開看品項的單據 */
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());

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
  // 照目前的勾選算;真的能按要等勾選存好(canConfirm),不然看到的跟存的不一樣
  const ready = rows
    .filter((r) => r.pending && !excluded.has(r.id) && r.blocker === null)
    .slice(0, BATCH_ACTION_MAX);
  const doubtful = ready.filter((r) => r.duplicate).length;
  const unchecked = ready.filter((r) => r.warnings.length > 0).length;
  const canConfirm = !dirty && !pending && beforePick === null && ready.length > 0;
  const needsSave = dirty && beforePick === null && ready.length > 0;
  const locked = rows.filter((r) => r.locked);
  const editable = locked.length < rows.length;
  // 一天可能跨好幾批:重新匯出要涵蓋全部的期間
  const reopenedRange = coverRanges(reopened.map((b) => b.range));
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

  function change(next: ReadonlySet<string>, before: ReadonlySet<string> | null) {
    setExcluded(new Set(next));
    setBeforePick(before);
    writeDayDraft(date, {
      changed: new Map(
        rows.filter((r) => next.has(r.id) !== r.excluded).map((r) => [r.id, next.has(r.id)]),
      ),
      beforePick: before,
    });
  }

  function confirmDay() {
    const data = new FormData();
    data.set("intent", "confirm-day");
    for (const r of ready) data.append("id", r.id);
    startTransition(() => confirmAction(data));
  }

  function reopen() {
    const data = new FormData();
    for (const r of locked) data.append("id", r.id);
    startTransition(() => reopenAction(data));
  }

  function undo() {
    const data = new FormData();
    for (const b of reopened) data.append("batchId", b.id);
    startTransition(() => undoAction(data));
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
    change(new Set(drop), excluded);
  }

  function cancelPick() {
    if (beforePick !== null) change(beforePick, null);
  }

  function toggle(id: string, included: boolean) {
    setPickNote(null);
    change(withId(excluded, id, !included), beforePick);
  }

  return (
    <form onSubmit={submit} className="card day-card day-anchor" id={`d-${date}`} data-over={isOver}>
      {single ? null : (
        <div className="row-between">
          <h2 className="tnum">
            <Link href={`/receipts/daily?from=${date}&to=${date}`} className="link-tap">
              {shortDate(date)}
              <span className="day-weekday">週{weekdayOf(date)}</span>
            </Link>
          </h2>
          {isOver ? <span className="chip chip-danger">超過上限</span> : null}
        </div>
      )}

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

      {locked.length > 0 ? (
        <div className="banner">
          <span>{editable ? `${locked.length} 張已匯出` : "已匯出"},要改會解開同一批的所有單據(包含其他天),改完要重新匯出</span>
          <button type="button" className="btn btn-sm" onClick={reopen} disabled={reopening}>
            {reopening ? "處理中…" : "解開修改"}
          </button>
          {reopenState.error ? <span className="error-text" role="alert">{reopenState.error}</span> : null}
        </div>
      ) : null}
      {reopenedRange !== null ? (
        <div className="banner banner-info" role="status">
          <span>
            已解開 {formatDateRange(reopenedRange)},改完{" "}
            <Link href={`/exports?${rangeQuery(reopenedRange)}`} className="link-tap">
              重新匯出整批
            </Link>
          </span>
          {reopened.every((b) => b.undoable) ? (
            <button type="button" className="btn btn-sm" onClick={undo} disabled={undoing || pending}>
              {undoing ? "處理中…" : "不用改,取消解開"}
            </button>
          ) : null}
          {undoState.error ? <span className="error-text" role="alert">{undoState.error}</span> : null}
        </div>
      ) : null}

      <div className="row">
        <PeekAllButton
          ids={rows.filter(canPeek).map((r) => r.id)}
          opened={opened}
          onChange={setOpened}
        />
        {canPick ? (
          <button type="button" className="btn btn-sm" onClick={autoPick} disabled={pending}>
            自動挑到接近上限
          </button>
        ) : null}
      </div>
      {pickNote ? <p className="small" role="status">{pickNote}</p> : null}

      <ul className="day-rows">
        {rows.map((r) => {
          const off = excluded.has(r.id);
          const code = normalizeCurrency(r.currency);
          const usd = code === "USD" ? null : toUsdCents(amountToCents(r.amount), code, rates);
          return (
            <li key={r.id} id={`r-${r.id}`} className="day-row" data-off={off}>
              {r.locked ? null : <input type="hidden" name="id" value={r.id} />}
              {/* 送出的仍是「不列入」的那幾張:部署時還開著的舊頁面送來的,意思才不會相反 */}
              {off && !r.locked ? <input type="hidden" name="exclude" value={r.id} /> : null}
              <label className="day-check">
                <input
                  type="checkbox"
                  checked={!off}
                  disabled={r.locked}
                  onChange={(e) => toggle(r.id, e.target.checked)}
                />
                <span>列入</span>
              </label>
              <Link href={receiptHref(r.id, back)} className="day-row-main">
                <span className="item-title">{r.title}</span>
                <span className="item-meta">
                  <span className={r.statusChip}>{r.statusLabel}</span>
                  <span className="chip">{r.category}</span>
                  {r.duplicate ? <span className="chip chip-danger">疑似重複</span> : null}
                </span>
              </Link>
              <span className="item-amount">
                {formatAmount(r.amount, r.currency)}
                {usd !== null ? (
                  <span className="item-usd">約 {formatCurrencyCents(usd, "USD")}</span>
                ) : null}
              </span>
              <div className="review-extra small">
                {r.blocker !== null ? <p className="error-text">{r.blocker}</p> : null}
                {r.pending && r.warnings.length > 0 ? (
                  <ul className="review-warnings">
                    {r.warnings.map((w) => (
                      <li key={w}>{w}</li>
                    ))}
                  </ul>
                ) : null}
                <ReceiptPeek
                  id={r.id}
                  title={r.title}
                  items={r.lineItems}
                  currency={r.currency}
                  hasImage={r.hasImage}
                  open={opened.has(r.id)}
                  onOpenChange={(id, on) => setOpened((prev) => withId(prev, id, on))}
                />
              </div>
            </li>
          );
        })}
      </ul>

      {state.error ? <p className="error-text">{state.error}</p> : null}
      {state.saved && !dirty ? <p className="ok-text">已儲存</p> : null}
      {confirmState.done && !dirty ? <p className="ok-text" role="status">{confirmState.done}</p> : null}
      {confirmState.error && !dirty ? <p className="error-text" role="alert">{confirmState.error}</p> : null}

      {beforePick !== null ? (
        <div className="pick-actions">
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
      ) : null}

      {/*
        入帳不能反悔,所以自己一列,只要還有待確認的就一直在(不能按時是灰的)。
        不能跟上面的按鈕輪流出現在同一個位置:連點「儲存」會直接按到入帳。
      */}
      {rows.some((r) => r.pending) ? (
        <>
          {!dirty && doubtful > 0 ? <p className="small">其中 {doubtful} 張疑似重複</p> : null}
          {!dirty && unchecked > 0 ? <p className="small">其中 {unchecked} 張有提示要核對</p> : null}
          <button
            type="button"
            className="btn btn-primary btn-block"
            onClick={confirmDay}
            disabled={!canConfirm || confirming}
          >
            {confirming ? "確認中…" : needsSave ? "儲存後才能入帳" : `確認入帳(${ready.length})`}
          </button>
        </>
      ) : null}
    </form>
  );
}
