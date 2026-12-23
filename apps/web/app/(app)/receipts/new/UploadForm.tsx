"use client";

import { startTransition, useActionState, useEffect, useRef, useState } from "react";
import {
  DOC_TYPE_GROUPS,
  einvoiceTaxAmount,
  formatAmount,
  isEInvoiceLeftQr,
  parseEInvoiceQr,
  type EInvoiceQr,
} from "@expense-receipts/core";
import { DOC_TYPE_GROUP_LABELS } from "@/lib/labels";
import { uploadImage } from "@/lib/upload-client";
import { createReceipt, type ActionState } from "../actions";
import { BatchUpload } from "./BatchUpload";
import { readQr } from "./decode-qr";

type Category = { id: string; name: string };

type Decoded =
  | { mode: "qr"; invoice: EInvoiceQr }
  /** QR 沒解出來:讓使用者選 AI 辨識或手動輸入 */
  | { mode: "fallback"; note: string }
  | null;

/** QR 解不到時的兩條路;預設走 AI(Phase 2 的重點就是省下手打) */
type Fallback = "ai" | "manual";


export function UploadForm({ categories }: { categories: Category[] }) {
  const [state, formAction, pending] = useActionState(createReceipt, {} as ActionState);
  const [decoded, setDecoded] = useState<Decoded>(null);
  const [decoding, setDecoding] = useState(false);
  const [fallback, setFallback] = useState<Fallback>("ai");
  /**
   * 選到的檔案與它的上傳 id。id 在選檔當下產生、重試時沿用 —— 影像鍵值與單據
   * 主鍵都是它,所以「上傳成功但建單失敗後再按一次」不會多出一份。
   */
  const [picked, setPicked] = useState<{ file: File; id: string; previewUrl: string } | null>(null);
  // 預覽圖用的 object URL 要自己釋放;用 ref 記住目前那一個,換檔與離開頁面時收掉
  const previewUrlRef = useRef<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  /** 一次選了好幾張:改走批次上傳,不顯示單張的欄位 */
  const [batch, setBatch] = useState<{ key: string; files: File[] } | null>(null);

  // 外部資源清理:預覽圖的 object URL 佔著整張照片的記憶體,離開頁面時釋放
  useEffect(() => {
    return () => {
      if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
      previewUrlRef.current = null;
    };
  }, []);

  async function onFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []);
    const file = files[0];
    setUploadError(null);
    setDecoding(false);
    // 換了一張(或取消選取):上一張的預覽用不到了
    if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
    previewUrlRef.current = null;
    setBatch(files.length > 1 ? { key: crypto.randomUUID(), files } : null);
    if (!file || files.length > 1) {
      setPicked(null);
      setDecoded(null);
      return;
    }
    const previewUrl = URL.createObjectURL(file);
    previewUrlRef.current = previewUrl;
    setPicked({ file, id: crypto.randomUUID(), previewUrl });
    setDecoding(true);
    // 先讓表單可用(預設 AI 辨識),解碼是「有找到才升級成掃碼模式」的加分項。
    // 這樣即使解碼慢或失敗,使用者也不會卡在灰掉的按鈕前。
    setDecoded({ mode: "fallback", note: "正在檢查有沒有電子發票條碼…" });
    const raw = await readQr(file);
    // 解碼期間又換了一張:這個結果是上一張的,不能套到現在這張
    if (previewUrlRef.current !== previewUrl) return;
    const invoice = raw && isEInvoiceLeftQr(raw) ? parseEInvoiceQr(raw) : null;
    setDecoded(
      invoice
        ? { mode: "qr", invoice }
        : { mode: "fallback", note: raw ? "未偵測到電子發票條碼。" : "影像中沒有可讀取的條碼。" },
    );
    setDecoding(false);
  }

  /**
   * 送出:先把照片直傳到儲存空間,再把欄位交給 server action 建單(ADR-0010)。
   * 照片不放進表單 —— 它不經過伺服器。
   */
  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!picked || uploading || pending) return;
    const formData = new FormData(e.currentTarget);
    const mimeType = picked.file.type || "image/jpeg";

    setUploading(true);
    setUploadError(null);
    try {
      // duplicate = 這個 id 已經建過單據;照樣呼叫 action,它會把人帶到那一筆
      await uploadImage(picked.id, picked.file, mimeType);
    } catch (err) {
      setUploadError(`照片上傳失敗:${(err as Error)?.message ?? "未知錯誤"}。請再試一次`);
      setUploading(false);
      return;
    }
    setUploading(false);

    formData.set("imageId", picked.id);
    formData.set("imageType", mimeType);
    startTransition(() => formAction(formData));
  }

  const busy = uploading || pending;

  return (
    <form onSubmit={onSubmit} className="stack">
      <div className="card">
        <div className="field">
          <label htmlFor="image">單據影像</label>
          {/*
            刻意不加 capture="environment":那會強制直接開相機,iOS 就不顯示
            「照片圖庫」。不加的話系統會跳選單,拍照與選相簿都在裡面 ——
            出差時常是先把收據拍在相機裡,回來再一批一批選檔上傳。
          */}
          {/* 沒有 name:照片不進表單資料,由 onSubmit 直傳儲存空間 */}
          <input
            id="image"
            className="input"
            type="file"
            accept="image/*"
            multiple
            required
            disabled={uploading}
            onChange={onFileChange}
          />
          <span className="field-hint">可以直接拍照,也可以從相簿一次選好幾張。</span>
        </div>

        {/*
          自己畫一張夠大的預覽:送出前就能看出拍糊或選錯張。瀏覽器畫在選檔欄位裡的
          小縮圖不可靠(iPhone 上常是一塊黑的)。
        */}
        {picked ? (
          <img className="receipt-image" src={picked.previewUrl} alt="已選照片的預覽" />
        ) : null}

        {decoding ? (
          <p className="chip chip-info">
            <span className="spinner" aria-hidden="true" /> 檢查有沒有電子發票條碼…
          </p>
        ) : null}
      </div>

      {batch ? <BatchUpload key={batch.key} files={batch.files} onRunningChange={setUploading} /> : null}

      {decoded === null ? null : decoded.mode === "fallback" ? (
        <>
          <div className="card">
            <p className="small muted">{decoded.note}</p>
            <div className="choice">
              {(["ai", "manual"] as const).map((m) => (
                <label key={m}>
                  <input
                    type="radio"
                    name="fallbackMode"
                    value={m}
                    checked={fallback === m}
                    onChange={() => setFallback(m)}
                  />
                  {m === "ai" ? "交給 AI 辨識" : "自己手動輸入"}
                </label>
              ))}
            </div>
          </div>

          {fallback === "ai" ? (
            <section className="card">
              <input type="hidden" name="source" value="ai" />
              <div className="row-between">
                <h2>AI 辨識</h2>
                <span className="chip chip-warn">結果需人工確認</span>
              </div>
              <p className="small muted">
                上傳後由 AI 辨識日期、店家、金額、稅額與分類。完成後這張單據會停在「待確認」,
                你核對金額再入帳。通常幾秒內完成。
              </p>
              <div className="field">
                <label htmlFor="ai-category">分類</label>
                <select id="ai-category" className="select" name="categoryId" defaultValue="">
                  <option value="">由 AI 建議</option>
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="ai-note">備註</label>
                <input id="ai-note" className="input" type="text" name="note" />
                <span className="field-hint">選填。填了就不會被 AI 摘要覆蓋。</span>
              </div>
            </section>
          ) : (
            <section className="card">
              <input type="hidden" name="source" value="manual" />
              <h2>手動輸入</h2>

              <div className="grid-2">
                <div className="field">
                  <label htmlFor="m-docType">單據類型</label>
                  <select id="m-docType" className="select" name="docTypeGroup" defaultValue="invoice">
                    {DOC_TYPE_GROUPS.map((g) => (
                      <option key={g} value={g}>
                        {DOC_TYPE_GROUP_LABELS[g]}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="m-date">日期</label>
                  <input id="m-date" className="input" type="date" name="invoiceDate" required />
                </div>
              </div>

              <div className="field">
                <label htmlFor="m-seller">賣方名稱</label>
                <input id="m-seller" className="input" type="text" name="sellerName" />
              </div>

              <div className="grid-2">
                <div className="field field-amount">
                  <label htmlFor="m-amount">總金額</label>
                  <input
                    id="m-amount"
                    className="input"
                    type="text"
                    name="amount"
                    inputMode="decimal"
                    required
                    placeholder="1050"
                  />
                </div>
                {/* 選成國外單據時這一格用 CSS 藏起來(.field-tax),伺服器端也不存它的值 */}
                <div className="field field-tax">
                  <label htmlFor="m-tax">稅額</label>
                  <input id="m-tax" className="input" type="text" name="taxAmount" inputMode="decimal" />
                </div>
              </div>

              <div className="grid-2">
                <div className="field">
                  <label htmlFor="m-currency">幣別</label>
                  <input id="m-currency" className="input" type="text" name="currency" defaultValue="TWD" />
                </div>
                <div className="field">
                  <label htmlFor="m-category">分類</label>
                  <select id="m-category" className="select" name="categoryId" defaultValue="">
                    <option value="">未分類</option>
                    {categories.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <details>
                <summary className="small">統編與發票號碼(選填)</summary>
                <div className="stack stack-inset">
                  <div className="field">
                    <label htmlFor="m-sellerTax">賣方統編</label>
                    <input id="m-sellerTax" className="input" type="text" name="sellerTaxId" inputMode="numeric" />
                  </div>
                  <div className="field">
                    <label htmlFor="m-buyerTax">買方統編</label>
                    <input id="m-buyerTax" className="input" type="text" name="buyerTaxId" inputMode="numeric" />
                  </div>
                  <div className="field">
                    <label htmlFor="m-invoiceNumber">發票號碼</label>
                    <input id="m-invoiceNumber" className="input" type="text" name="invoiceNumber" />
                  </div>
                </div>
              </details>

              <div className="field">
                <label htmlFor="m-note">備註</label>
                <input id="m-note" className="input" type="text" name="note" />
              </div>
            </section>
          )}
        </>
      ) : (
        <QrFieldset invoice={decoded.invoice} categories={categories} />
      )}

      {uploadError ? <p className="error-text">{uploadError}</p> : null}
      {state.error ? <p className="error-text">{state.error}</p> : null}

      {/*
        解碼期間仍鎖住送出:如果這張是電子發票,搶先送出會白花一次 AI 辨識、
        還得人工確認。縮圖 + worker 後解碼通常不到 1 秒,且有 8 秒逾時上限兜底。
      */}
      {batch ? null : (
        <div className="actions-bar">
          <div className="actions-bar-inner">
            <button
              type="submit"
              className="btn btn-primary btn-block"
              disabled={busy || decoding || decoded === null}
            >
              {busy ? (
                <>
                  <span className="spinner" aria-hidden="true" /> {uploading ? "上傳照片中…" : "儲存中…"}
                </>
              ) : decoding ? (
                "檢查條碼中…"
              ) : decoded === null ? (
                "先選一張單據影像"
              ) : decoded.mode === "fallback" && fallback === "ai" ? (
                "上傳並辨識"
              ) : (
                "儲存單據"
              )}
            </button>
          </div>
        </div>
      )}
    </form>
  );
}

/** 掃到電子發票條碼:欄位已是財政部規格的一手資料,只給人確認一眼就直接入帳 */
function QrFieldset({ invoice, categories }: { invoice: EInvoiceQr; categories: Category[] }) {
  const taxAmount = einvoiceTaxAmount(invoice);

  return (
    <section className="card">
      <input type="hidden" name="source" value="qr" />
      <input type="hidden" name="invoiceNumber" value={invoice.invoiceNumber} />
      <input type="hidden" name="invoiceDate" value={invoice.invoiceDate} />
      <input type="hidden" name="sellerTaxId" value={invoice.sellerTaxId} />
      <input type="hidden" name="buyerTaxId" value={invoice.buyerTaxId ?? ""} />
      <input type="hidden" name="amount" value={String(invoice.totalAmount)} />
      <input type="hidden" name="taxAmount" value={taxAmount ?? ""} />
      <input type="hidden" name="rawData" value={JSON.stringify(invoice)} />

      <div className="row-between">
        <h2>電子發票</h2>
        <span className="chip chip-ok">掃碼,將直接入帳</span>
      </div>
      <p className="small muted">條碼是財政部規格的一手資料,不經過 AI,核對一眼即可。</p>

      <div className="table-wrap">
        <table className="table">
          <tbody>
            <tr>
              <th scope="row">發票號碼</th>
              <td className="tnum">{invoice.invoiceNumber}</td>
            </tr>
            <tr>
              <th scope="row">日期</th>
              <td className="tnum">{invoice.invoiceDate}</td>
            </tr>
            <tr>
              <th scope="row">賣方統編</th>
              <td className="tnum">{invoice.sellerTaxId}</td>
            </tr>
            <tr>
              <th scope="row">買方統編</th>
              <td className="tnum">{invoice.buyerTaxId ?? "(個人,未打統編)"}</td>
            </tr>
            <tr>
              <th scope="row">含稅總額</th>
              <td className="num">{formatAmount(String(invoice.totalAmount), "TWD")}</td>
            </tr>
            <tr>
              <th scope="row">稅額</th>
              <td className="num">
                {taxAmount === null ? "條碼沒有記載" : formatAmount(String(taxAmount), "TWD")}
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <div className="field">
        <label htmlFor="qr-category">分類</label>
        <select id="qr-category" className="select" name="categoryId" defaultValue="">
          <option value="">未分類(可稍後補)</option>
          {categories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      </div>
    </section>
  );
}
