import { formatAmount, type ReceiptLineItem } from "@expense-receipts/core";

/** 單據上的品項表(單據明細、當日報帳、待審核共用) */
export function LineItemsTable({ items, currency }: { items: ReceiptLineItem[]; currency: string }) {
  return (
    <div className="table-wrap">
      <table className="table">
        <tbody>
          {items.map((item, i) => (
            // 同一張單據可能有兩列一模一樣的品項,只能用位置當 key(清單不會重排)
            <tr key={i}>
              <td>
                {item.name}
                {item.translation ? <span className="item-translation">{item.translation}</span> : null}
                {item.nonMeal ? <span className="chip chip-warn">非伙食</span> : null}
              </td>
              <td className="num">
                {/* 折扣列是負數;formatAmount 只處理正數,負號自己加 */}
                {item.amount === null
                  ? "—"
                  : item.amount.startsWith("-")
                    ? `−${formatAmount(item.amount.slice(1), currency)}`
                    : formatAmount(item.amount, currency)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * 在清單裡原地展開一張單據的品項與照片,不用離開清單。
 * 開合由清單控制,才能一次展開整天來比較。
 */
export function ReceiptPeek({
  id,
  title,
  items,
  currency,
  hasImage,
  open,
  onOpenChange,
}: {
  id: string;
  title: string;
  items: ReceiptLineItem[];
  currency: string;
  hasImage: boolean;
  open: boolean;
  onOpenChange: (id: string, open: boolean) => void;
}) {
  if (items.length === 0 && !hasImage) return null;
  // 收合時瀏覽器不會載入 lazy 的圖,幾十張大照片才不會一次全抓
  const photo = (
    <img className="receipt-image" src={`/receipts/${id}/image`} alt={`${title} 的單據照片`} loading="lazy" />
  );
  return (
    <details open={open} onToggle={(e) => e.target === e.currentTarget && onOpenChange(id, e.currentTarget.open)}>
      <summary>{items.length > 0 ? `品項(${items.length})` : "看照片"}</summary>
      {items.length === 0 ? (
        photo
      ) : (
        <>
          <LineItemsTable items={items} currency={currency} />
          {hasImage ? (
            <details className="peek-photo">
              <summary>看照片</summary>
              {photo}
            </details>
          ) : null}
        </>
      )}
    </details>
  );
}

/** 加入或移出一個 id,回新的集合 */
export function withId(set: ReadonlySet<string>, id: string, on: boolean): ReadonlySet<string> {
  if (set.has(id) === on) return set;
  const next = new Set(set);
  if (on) next.add(id);
  else next.delete(id);
  return next;
}

/** 有品項或照片可以展開 */
export function canPeek(r: { lineItems: ReceiptLineItem[]; hasImage: boolean }): boolean {
  return r.lineItems.length > 0 || r.hasImage;
}

/** 一次展開或收合一整天的品項 */
export function PeekAllButton({
  ids,
  opened,
  onChange,
}: {
  ids: string[];
  opened: ReadonlySet<string>;
  onChange: (opened: ReadonlySet<string>) => void;
}) {
  if (ids.length < 2) return null;
  const allOpen = ids.every((id) => opened.has(id));
  return (
    <button
      type="button"
      className="btn btn-sm"
      onClick={() =>
        onChange(
          allOpen
            ? new Set([...opened].filter((id) => !ids.includes(id)))
            : new Set([...opened, ...ids]),
        )
      }
    >
      {allOpen ? "收合品項" : "展開品項"}
    </button>
  );
}
