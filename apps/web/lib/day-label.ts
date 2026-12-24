const WEEKDAYS = ["日", "一", "二", "三", "四", "五", "六"];

/** `2026-12-03` → `12/03` */
export function shortDate(date: string): string {
  return date.slice(5).replace("-", "/");
}

/** `YYYY-MM-DD` 是星期幾。用 UTC 解析再用 UTC 讀,不受瀏覽器時區影響(伺服器與瀏覽器算出來要一樣) */
export function weekdayOf(date: string): string {
  return WEEKDAYS[new Date(`${date}T00:00:00Z`).getUTCDay()] ?? "";
}
