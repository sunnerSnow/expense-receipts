/**
 * 切換頁面時立刻顯示的骨架。
 *
 * 沒有這個檔案,點了導覽列之後畫面會停在原本那一頁,直到伺服器查完資料才動 ——
 * 感覺像沒點到。有了它,一點就換頁,內容好了再補上。
 */
export default function Loading() {
  return (
    <div className="stack" role="status" aria-label="載入中">
      <span className="skeleton skeleton-title" />
      <span className="skeleton skeleton-card" />
      <span className="skeleton skeleton-row" />
      <span className="skeleton skeleton-row" />
      <span className="skeleton skeleton-row" />
    </div>
  );
}
