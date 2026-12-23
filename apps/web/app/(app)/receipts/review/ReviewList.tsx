"use client";

import { useActionState, useEffect, useState, startTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  BATCH_ACTION_MAX,
  formatAmount,
  type ReviewDay,
  type ReviewItem,
  type ReviewReceipt,
  type ReviewShop,
} from "@expense-receipts/core";
import { STATUS_LABELS, sellerTitle } from "@/lib/labels";
import { runBatch, type BatchState } from "./actions";

export interface ReviewRow extends ReviewReceipt {
  recognitionError: string | null;
  categoryName: string | null;
  hasImage: boolean;
  /** 辨識中而且還沒逾時 */
  isRecognizing: boolean;
}

type Intent = "confirm" | "delete" | "exclude" | "retry" | "rename";

export function ReviewList({ days }: { days: ReviewDay<ReviewRow>[] }) {
  const router = useRouter();
  const [state, action, pending] = useActionState(runBatch, {} as BatchState);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  /** 按了要再確認一次的動作,等人確認 */
  const [ask, setAsk] = useState<"delete" | "retry" | null>(null);
  /** 按了「統一店名」、等人確認的那一間(用第一張單據的 id 認) */
  const [askRename, setAskRename] = useState<string | null>(null);

  const items = days.flatMap((d) => d.shops.flatMap((s) => s.items));
  // 處理完的單據會從清單消失,勾選只認還在畫面上的
  const selected = items.filter((i) => picked.has(i.receipt.id));
  const clean = items.filter((i) => i.isClean);
  // 辨識中的不給一起勾:等一下才讀出來的內容還沒有人看過
  const readable = items.filter((i) => !i.receipt.isRecognizing);
  const failed = items.filter((i) => i.receipt.recognitionStatus === "failed");
  const recognizing = items.filter((i) => i.receipt.isRecognizing).length;
  const doubtful = selected.filter((i) => i.duplicate === "same-amount").length;

  // 外部系統同步:辨識結果寫回資料庫不會通知瀏覽器,還有在辨識的就定時重抓
  const polling = recognizing > 0;
  useEffect(() => {
    if (!polling) return;
    const timer = setInterval(() => router.refresh(), 4000);
    return () => clearInterval(timer);
  }, [polling, router]);

  function pick(list: ReviewItem<ReviewRow>[]) {
    setPicked(new Set(list.slice(0, BATCH_ACTION_MAX).map((i) => i.receipt.id)));
    setAsk(null);
  }

  function toggle(id: string, on: boolean) {
    setPicked((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
    setAsk(null);
  }

  function send(intent: Intent, ids: string[], extra: Record<string, string> = {}) {
    const data = new FormData();
    data.set("intent", intent);
    for (const id of ids) data.append("id", id);
    for (const [key, value] of Object.entries(extra)) data.set(key, value);
    setAsk(null);
    // 送出後一律清掉勾選:重新辨識完的內容還沒有人看過,不能還勾著就被確認
    setPicked(new Set());
    startTransition(() => action(data));
  }
  const sendSelected = (intent: Intent) =>
    send(
      intent,
      selected.map((i) => i.receipt.id),
    );

  function unifyName(shop: ReviewShop<ReviewRow>) {
    if (!shop.name) return;
    setAskRename(null);
    send("rename", shop.renamable.map((r) => r.id), {
      sellerName: shop.name.sellerName,
      sellerNameZh: shop.name.sellerNameZh ?? "",
    });
  }

  return (
    <>
      <section className="card">
        <p className="small muted">
          共 {items.length} 張,依日期與商店排列。「沒有疑問」是資料齊全、沒有疑似重複、也沒有提示要核對的。
        </p>
        {polling ? (
          <p className="chip chip-info" role="status">
            <span className="spinner" aria-hidden="true" /> 還有 {recognizing} 張辨識中
          </p>
        ) : null}
        <div className="row">
          <button type="button" className="btn btn-sm" onClick={() => pick(clean)} disabled={clean.length === 0}>
            勾沒有疑問的({clean.length})
          </button>
          {failed.length > 0 ? (
            <button type="button" className="btn btn-sm" onClick={() => pick(failed)}>
              勾辨識失敗的({failed.length})
            </button>
          ) : null}
          <button type="button" className="btn btn-sm" onClick={() => pick(readable)}>
            {readable.length > BATCH_ACTION_MAX ? `勾前 ${BATCH_ACTION_MAX} 張` : "全部勾選"}
          </button>
        </div>
      </section>

      {days.map((day) => (
        <section key={day.date ?? "none"} className="card">
          <h2 className="tnum">{day.date ?? "還沒有日期"}</h2>
          {day.shops.map((shop) => (
            <div
              key={shop.items[0]?.receipt.id}
              className="review-shop"
              data-testid="review-shop"
            >
              <div className="row-between">
                <h3>{shop.name ? sellerTitle(shop.name, "") : "(沒有店名)"}</h3>
                {day.date !== null && shop.items.length + shop.settled.length > 1 ? (
                  <span className="chip chip-warn">
                    這天同店 {shop.items.length + shop.settled.length} 張
                  </span>
                ) : null}
              </div>

              {shop.renamable.length > 0 && shop.name ? (
                <div className="row small">
                  <span>店名寫法不同,可以統一。</span>
                  {askRename === shop.items[0]?.receipt.id ? (
                    <>
                      <strong>
                        把寫法不同的 {shop.renamable.length} 張改成「{sellerTitle(shop.name, "")}」?
                        {shop.renamable.some((r) => r.status === "confirmed") ? "已確認的也會一起改。" : ""}
                      </strong>
                      <button type="button" className="btn btn-sm" onClick={() => setAskRename(null)}>
                        不是同一間
                      </button>
                      <button type="button" className="btn btn-sm" onClick={() => unifyName(shop)} disabled={pending}>
                        確定統一
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => setAskRename(shop.items[0]?.receipt.id ?? null)}
                      disabled={pending}
                    >
                      統一成這個店名
                    </button>
                  )}
                </div>
              ) : null}

              <ul className="day-rows">
                {shop.items.map((item) => (
                  <ReviewRowView
                    key={item.receipt.id}
                    item={item}
                    showName={shop.hasNameVariants}
                    disabled={item.receipt.isRecognizing}
                    checked={picked.has(item.receipt.id)}
                    onToggle={toggle}
                  />
                ))}
              </ul>

              {shop.settled.length > 0 ? (
                <p className="small muted">
                  同一天已經處理過:
                  {shop.settled.map((r, i) => (
                    <span key={r.id}>
                      {i > 0 ? "、" : ""}
                      {/* 統一店名會一起改到這些,要看得到原本叫什麼 */}
                      {shop.hasNameVariants ? `${sellerTitle(r, "(沒有店名)")} ` : ""}
                      <Link href={`/receipts/${r.id}`}>{formatAmount(r.amount, r.currency)}</Link>(
                      {r.excludedFromReport ? "不列入報帳" : STATUS_LABELS[r.status]})
                    </span>
                  ))}
                </p>
              ) : null}
            </div>
          ))}
        </section>
      ))}

      <div className="actions-bar">
        <div className="review-bar">
          {state.done ? <p className="ok-text" role="status">{state.done}</p> : null}
          {state.error ? <p className="error-text" role="alert">{state.error}</p> : null}
          {ask !== null ? (
            <>
              <p className="small">
                {ask === "delete"
                  ? `刪除勾選的 ${selected.length} 張?單據紀錄刪掉就救不回來(照片檔會保留)。`
                  : `重新辨識勾選的 ${selected.length} 張?手動改過的內容會被 AI 的結果蓋掉。`}
              </p>
              <div className="review-bar-buttons">
                <button type="button" className="btn" onClick={() => setAsk(null)}>
                  先不要
                </button>
                <button type="button" className={ask === "delete" ? "btn btn-danger" : "btn"} onClick={() => sendSelected(ask)} disabled={pending}>
                  {ask === "delete" ? "確定刪除" : "確定重新辨識"}
                </button>
              </div>
            </>
          ) : (
            <>
              {doubtful > 0 ? (
                <p className="small">勾選的裡面有 {doubtful} 張疑似重複,入帳前請看一下照片。</p>
              ) : null}
              <div className="review-bar-buttons">
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => sendSelected("confirm")}
                  disabled={pending || selected.length === 0}
                >
                  {pending ? "處理中…" : `確認入帳(${selected.length})`}
                </button>
                <button type="button" className="btn" onClick={() => sendSelected("exclude")} disabled={pending || selected.length === 0}>
                  不列入
                </button>
                <button type="button" className="btn" onClick={() => setAsk("retry")} disabled={pending || selected.length === 0}>
                  重新辨識
                </button>
                <button type="button" className="btn" onClick={() => setAsk("delete")} disabled={pending || selected.length === 0}>
                  刪除
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </>
  );
}

function ReviewRowView({
  item,
  showName,
  disabled,
  checked,
  onToggle,
}: {
  item: ReviewItem<ReviewRow>;
  showName: boolean;
  disabled: boolean;
  checked: boolean;
  onToggle: (id: string, on: boolean) => void;
}) {
  const r = item.receipt;
  const isFailed = r.recognitionStatus === "failed";
  const title = sellerTitle(r, "(沒有店名)");
  return (
    <li className="day-row">
      <label className="day-check">
        <input
          type="checkbox"
          checked={checked}
          disabled={disabled}
          onChange={(e) => onToggle(r.id, e.target.checked)}
          aria-label={`選取 ${title} ${r.amount}`}
        />
      </label>
      <Link href={`/receipts/${r.id}`} className="day-row-main">
        {showName ? <span className="item-title">{title}</span> : null}
        <span className="item-meta">
          {r.isRecognizing ? (
            <span className="chip chip-info">辨識中</span>
          ) : isFailed ? (
            <span className="chip chip-danger">辨識失敗</span>
          ) : (
            <span className="chip">{r.categoryName ?? "未分類"}</span>
          )}
          {item.duplicate === "same-amount" ? (
            <span className="chip chip-danger">疑似重複</span>
          ) : null}
        </span>
      </Link>
      <span className="item-amount">{formatAmount(r.amount, r.currency)}</span>
      <div className="review-extra small">
        {isFailed && r.recognitionError ? <p className="error-text">{r.recognitionError}</p> : null}
        {!r.isRecognizing && !isFailed && item.blocker ? <p className="error-text">{item.blocker}</p> : null}
        {(r.recognitionWarnings ?? []).length > 0 ? (
          <ul className="review-warnings">
            {(r.recognitionWarnings ?? []).map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        ) : null}
        {r.hasImage ? (
          <details>
            <summary>看照片</summary>
            {/* 收合時瀏覽器不會載入 lazy 的圖,幾十張大照片才不會一次全抓 */}
            <img className="receipt-image" src={`/receipts/${r.id}/image`} alt={`${title} 的單據照片`} loading="lazy" />
          </details>
        ) : null}
      </div>
    </li>
  );
}
