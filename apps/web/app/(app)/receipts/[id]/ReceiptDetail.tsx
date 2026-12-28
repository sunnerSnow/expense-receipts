"use client";

import { Mascot } from "../../../_components/Mascot";
import { LineItemsTable } from "../../../_components/ReceiptItems";
import { useActionState, useEffect } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  DOC_TYPE_GROUPS,
  docTypeGroup,
  type Deductibility,
  type ReceiptDocType,
  type ReceiptLineItem,
  type ReceiptSource,
  type ReceiptStatus,
  type RecognitionStatus,
} from "@expense-receipts/core";
import {
  DEDUCTIBILITY_CHIP,
  DEDUCTIBILITY_LABELS,
  DOC_TYPE_GROUP_LABELS,
  SOURCE_LABELS,
  STATUS_CHIP,
  STATUS_LABELS,
} from "@/lib/labels";
import { forgetReviewPick, settleDayDraft } from "@/lib/drafts";
import { backLabel, backToReceipt } from "@/lib/return-path";
import {
  confirmReceipt,
  deleteReceipt,
  undoReopenReceiptBatch,
  reopenReceiptBatch,
  retryRecognition,
  setReportInclusion,
  updateReceipt,
  type ActionState,
} from "../actions";

type Category = { id: string; name: string };

export type ReceiptView = {
  id: string;
  status: ReceiptStatus;
  docType: ReceiptDocType;
  source: ReceiptSource;
  invoiceNumber: string | null;
  invoiceDate: string | null;
  sellerName: string | null;
  /** 賣方名稱的繁體中文(AI 翻的);沒有時是 null */
  sellerNameZh: string | null;
  sellerTaxId: string | null;
  buyerTaxId: string | null;
  currency: string;
  amount: string;
  taxAmount: string | null;
  /** 單據上的品項明細(AI 讀出來的,只供核對,不進匯出) */
  lineItems: ReceiptLineItem[];
  deductibility: Deductibility | null;
  categoryId: string | null;
  note: string | null;
  hasImage: boolean;
  recognitionStatus: RecognitionStatus;
  recognitionError: string | null;
  recognitionWarnings: string[] | null;
  /** 掛在辨識中太久(執行它的 function 多半已被中止),開放重新辨識 */
  recognitionStale: boolean;
  /** 不列入報帳:不算進統計,匯出也不帶走 */
  excludedFromReport: boolean;
  /** 解開後整批都沒改過,可以取消解開(ADR-0015) */
  undoable: boolean;
};


export function ReceiptDetail({
  receipt,
  categories,
  back,
}: {
  receipt: ReceiptView;
  categories: Category[];
  /** 從哪一頁點進來的(含日期、篩選);直接開或剛上傳完是 null */
  back: string | null;
}) {
  const router = useRouter();
  const [editState, editAction, editing] = useActionState(updateReceipt, {} as ActionState);
  const [confirmState, confirmAction, confirming] = useActionState(
    async (prev: ActionState, data: FormData) => {
      const result = await confirmReceipt(prev, data);
      if (result.goTo) router.replace(result.goTo);
      return result;
    },
    {} as ActionState,
  );
  const [deleteState, deleteAction, deleting] = useActionState(deleteReceipt, {} as ActionState);
  const [retryState, retryAction, retrying] = useActionState(retryRecognition, {} as ActionState);
  const [includeState, includeAction, including] = useActionState(
    setReportInclusion,
    {} as ActionState,
  );

  const [reopenState, reopenAction, reopening] = useActionState(
    reopenReceiptBatch,
    {} as ActionState,
  );

  const [undoState, undoAction, undoing] = useActionState(
    undoReopenReceiptBatch,
    {} as ActionState,
  );

  const recognizing = receipt.recognitionStatus === "queued";
  // AI 單據在辨識出結果之前,類型欄位只是建單時的預設值
  const typeKnown = !(
    receipt.source === "ai" &&
    (recognizing || (receipt.recognitionStatus === "failed" && Boolean(receipt.recognitionError)))
  );

  /*
    「重新辨識」會出現在兩個地方之一,用的是同一個動作:
    - 辨識失敗或卡住時,放在最上面的提示裡 —— 這時它是使用者最想按的東西,
      不該要人滑過整張照片和表單到最下面才找得到
    - 其他時候(辨識成功但想重跑)放在下方的次要動作列
  */
  const canRetry =
    receipt.source === "ai" &&
    receipt.status === "pending_review" &&
    (!recognizing || receipt.recognitionStale);
  const retryInBanner =
    canRetry &&
    ((recognizing && receipt.recognitionStale) ||
      (receipt.recognitionStatus === "failed" && Boolean(receipt.recognitionError)));
  const backField = back ? <input type="hidden" name="back" value={back} /> : null;
  const retryForm = (
    <form action={retryAction} onSubmit={() => forgetReviewPick(receipt.id)}>
      <input type="hidden" name="id" value={receipt.id} />
      {backField}
      <button type="submit" className="btn btn-sm" disabled={retrying}>
        {retrying ? "處理中…" : "重新辨識"}
      </button>
    </form>
  );
  const readOnly = receipt.status === "exported" || recognizing;
  const warnings = receipt.recognitionWarnings ?? [];

  // 外部系統同步:辨識結果寫回資料庫不會通知瀏覽器,辨識中自己輪詢,不然使用者得
  // 手動重整。已經判定卡住的就不再輪詢(等使用者按重新辨識)
  const polling = recognizing && !receipt.recognitionStale;
  useEffect(() => {
    if (!polling) return;
    const timer = setInterval(() => router.refresh(), 2000);
    return () => clearInterval(timer);
  }, [polling, router]);

  return (
    <>
      <div className="stack-sm">
        <p className="small">
          <Link href={back ? backToReceipt(back, receipt.id) : "/receipts"} className="link-tap">
            {backLabel(back)}
          </Link>
        </p>
        <div className="row-between">
          <h1>單據明細</h1>
          <span className={STATUS_CHIP[receipt.status]}>{STATUS_LABELS[receipt.status]}</span>
        </div>
        <div className="row small">
          <span className="chip">{SOURCE_LABELS[receipt.source]}</span>
          {/* 辨識還沒有結果時類型只是預設值,顯示出來會讓人以為已經判斷過了 */}
          {typeKnown ? (
            <span className="chip">{DOC_TYPE_GROUP_LABELS[docTypeGroup(receipt.docType)]}</span>
          ) : null}
          {receipt.deductibility ? (
            <span className={DEDUCTIBILITY_CHIP[receipt.deductibility]}>
              {DEDUCTIBILITY_LABELS[receipt.deductibility]}
            </span>
          ) : null}
          {receipt.excludedFromReport ? <span className="chip chip-locked">不列入報帳</span> : null}
        </div>
      </div>

      {receipt.excludedFromReport ? (
        <p className="banner">
          <strong>不列入報帳</strong>,不會匯出
        </p>
      ) : null}

      {recognizing && !receipt.recognitionStale ? (
        <div className="banner banner-info banner-with-mascot">
          <Mascot pose="busy" />
          <span>
            <strong>正在讀這張單據…</strong>
            <br />
            <span className="small">可以先離開,好了會自動更新</span>
          </span>
        </div>
      ) : null}

      {recognizing && receipt.recognitionStale ? (
        <div className="banner banner-warn">
          <strong>辨識好像卡住了</strong>
          <span>等了幾分鐘還沒有結果,再試一次。</span>
          {retryInBanner ? retryForm : null}
          {retryState.error ? <span className="error-text">{retryState.error}</span> : null}
        </div>
      ) : null}

      {receipt.recognitionStatus === "failed" && receipt.recognitionError ? (
        <div className="banner banner-danger">
          <strong>辨識失敗</strong>
          <span>{receipt.recognitionError}</span>
          <span className="small">可重新辨識,或手動填寫</span>
          {retryInBanner ? retryForm : null}
          {retryState.error ? <span className="error-text">{retryState.error}</span> : null}
        </div>
      ) : null}

      {warnings.length > 0 ? (
        <div className="banner banner-warn">
          <strong>請核對這幾點</strong>
          <ul>
            {warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {receipt.hasImage ? (
        // 限制高度:直式收據照片(3024×4032)會佔掉大半個手機螢幕,
        // 把要核對的欄位推到螢幕外。點圖開原尺寸對照。
        <div className="card">
          <a href={`/receipts/${receipt.id}/image`} target="_blank" rel="noreferrer">
            <img className="receipt-image" src={`/receipts/${receipt.id}/image`} alt="單據影像(點擊看原尺寸)" />
          </a>
          <span className="field-hint">點圖可開原尺寸對照</span>
        </div>
      ) : null}

      {receipt.lineItems.length > 0 ? (
        <section className="card">
          <h2>品項明細</h2>
          <LineItemsTable items={receipt.lineItems} currency={receipt.currency} />
        </section>
      ) : null}

      {receipt.undoable ? (
        <form action={undoAction} className="banner banner-info">
          <input type="hidden" name="id" value={receipt.id} />
          {backField}
          <span>已解開,還沒有改過</span>
          <button type="submit" className="btn btn-sm" disabled={undoing}>
            {undoing ? "處理中…" : "不用改,取消解開"}
          </button>
          {undoState.error ? <span className="error-text">{undoState.error}</span> : null}
        </form>
      ) : null}

      {receipt.status === "exported" ? (
        <form action={reopenAction} className="banner">
          <input type="hidden" name="id" value={receipt.id} />
          {backField}
          <span>已匯出。要修改會解開同一批單據,改完要重新匯出</span>
          <button type="submit" className="btn btn-sm" disabled={reopening}>
            {reopening ? "處理中…" : "解開修改"}
          </button>
          {reopenState.error ? <span className="error-text">{reopenState.error}</span> : null}
        </form>
      ) : recognizing ? (
        <p className="banner">辨識完成後才能編輯</p>
      ) : (
        <form action={editAction} className="card">
          <input type="hidden" name="id" value={receipt.id} />
          {backField}
          <h2>核對欄位</h2>

          <div className="grid-2">
            <div className="field">
              <label htmlFor="docTypeGroup">單據類型</label>
              {/* 掃碼進來的電子發票類型固定(伺服器端也不收這一格,見 updateReceipt) */}
              <select
                id="docTypeGroup"
                className="select"
                name="docTypeGroup"
                defaultValue={docTypeGroup(receipt.docType)}
                disabled={receipt.docType === "einvoice"}
              >
                {DOC_TYPE_GROUPS.map((g) => (
                  <option key={g} value={g}>
                    {DOC_TYPE_GROUP_LABELS[g]}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="invoiceDate">日期</label>
              <input
                id="invoiceDate"
                className="input"
                type="date"
                name="invoiceDate"
                defaultValue={receipt.invoiceDate ?? ""}
                required
              />
            </div>
          </div>

          <div className="field">
            <label htmlFor="sellerName">賣方名稱</label>
            <input
              id="sellerName"
              className="input"
              type="text"
              name="sellerName"
              defaultValue={receipt.sellerName ?? ""}
            />
            {receipt.sellerNameZh ? (
              <span className="field-hint">中文:{receipt.sellerNameZh}</span>
            ) : null}
          </div>

          <div className="grid-2">
            <div className="field field-amount">
              <label htmlFor="amount">總金額({receipt.currency})</label>
              <input
                id="amount"
                className="input"
                type="text"
                name="amount"
                defaultValue={receipt.amount}
                inputMode="decimal"
                required
              />
            </div>
            {/* 選成國外單據時這一格用 CSS 藏起來(.field-tax),伺服器端也不存它的值 */}
            <div className="field field-tax">
              <label htmlFor="taxAmount">稅額</label>
              <input
                id="taxAmount"
                className="input"
                type="text"
                name="taxAmount"
                defaultValue={receipt.taxAmount ?? ""}
                inputMode="decimal"
              />
            </div>
          </div>

          <div className="field">
            <label htmlFor="categoryId">分類</label>
            <select id="categoryId" className="select" name="categoryId" defaultValue={receipt.categoryId ?? ""}>
              <option value="">未分類</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>

          <details>
            <summary className="small">統編與發票號碼</summary>
            <div className="stack stack-inset">
              <div className="field">
                <label htmlFor="sellerTaxId">賣方統編</label>
                <input
                  id="sellerTaxId"
                  className="input"
                  type="text"
                  name="sellerTaxId"
                  defaultValue={receipt.sellerTaxId ?? ""}
                  inputMode="numeric"
                />
              </div>
              <div className="field">
                <label htmlFor="buyerTaxId">買方統編</label>
                <input
                  id="buyerTaxId"
                  className="input"
                  type="text"
                  name="buyerTaxId"
                  defaultValue={receipt.buyerTaxId ?? ""}
                  inputMode="numeric"
                />
                <span className="field-hint">打公司統編才可扣抵進項稅。</span>
              </div>
              <div className="field">
                <label htmlFor="invoiceNumber">發票號碼</label>
                <input
                  id="invoiceNumber"
                  className="input"
                  type="text"
                  name="invoiceNumber"
                  defaultValue={receipt.invoiceNumber ?? ""}
                />
              </div>
            </div>
          </details>

          <div className="field">
            <label htmlFor="note">備註</label>
            <input id="note" className="input" type="text" name="note" defaultValue={receipt.note ?? ""} />
          </div>

          {editState.error ? <p className="error-text">{editState.error}</p> : null}

          <button type="submit" className="btn btn-block" disabled={editing}>
            {editing ? (
              <>
                <span className="spinner" aria-hidden="true" /> 儲存中…
              </>
            ) : (
              "儲存變更"
            )}
          </button>
        </form>
      )}

      {/* 次要動作放內容區;主要動作(確認入帳)在吸底列 */}
      <div className="row">
        {canRetry && !retryInBanner ? retryForm : null}

        {/* 已匯出的不可改(鐵律 5);不列入的單據不會被匯出,所以這裡不會出現「已匯出又想排除」 */}
        {receipt.status !== "exported" ? (
          <form
            action={includeAction}
            onSubmit={() => {
              if (receipt.invoiceDate) {
                settleDayDraft(receipt.invoiceDate, receipt.id, !receipt.excludedFromReport);
              }
            }}
          >
            <input type="hidden" name="id" value={receipt.id} />
            {backField}
            <input type="hidden" name="excluded" value={receipt.excludedFromReport ? "false" : "true"} />
            <button type="submit" className="btn btn-sm" disabled={including}>
              {including ? "處理中…" : receipt.excludedFromReport ? "改回列入報帳" : "不列入報帳"}
            </button>
          </form>
        ) : null}

        {!readOnly ? (
          <form action={deleteAction}>
            <input type="hidden" name="id" value={receipt.id} />
            {backField}
            <button type="submit" className="btn btn-sm btn-danger" disabled={deleting}>
              {deleting ? "刪除中…" : "刪除"}
            </button>
          </form>
        ) : null}
      </div>

      {retryState.error && !retryInBanner ? <p className="error-text">{retryState.error}</p> : null}
      {includeState.error ? <p className="error-text">{includeState.error}</p> : null}
      {deleteState.error ? <p className="error-text">{deleteState.error}</p> : null}
      {confirmState.error ? <p className="error-text">{confirmState.error}</p> : null}

      {/*
        確認入帳吸在底部:明細頁有影像 + 十幾個欄位,主要動作若跟著內容排,
        在手機上會被推到兩個螢幕以下(實際踩過)。
      */}
      {receipt.status === "pending_review" && !recognizing ? (
        <div className="actions-bar">
          <div className="actions-bar-inner">
            <form action={confirmAction}>
              <input type="hidden" name="id" value={receipt.id} />
              {backField}
              <button type="submit" className="btn btn-primary btn-block" disabled={confirming}>
                {confirming ? (
                  <>
                    <span className="spinner" aria-hidden="true" /> 確認中…
                  </>
                ) : (
                  "確認入帳"
                )}
              </button>
            </form>
          </div>
        </div>
      ) : null}
    </>
  );
}
