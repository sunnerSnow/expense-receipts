const RETURN_PATH_MAX_LENGTH = 200;

/**
 * 檢查網址上「處理完要回哪一頁」的值:只收允許清單裡的站內頁面,查詢參數只收
 * 英數字、底線、連字號。不合格回 null,由呼叫端走預設的去處。
 *
 * 這個值會拿去轉址,而網址誰都能改 —— 不檢查的話,可以做出「確認完被帶去別的網站」的連結。
 */
export function safeReturnPath(value: unknown, allowedPaths: readonly string[]): string | null {
  if (typeof value !== "string" || value.length > RETURN_PATH_MAX_LENGTH) return null;
  const path = /^(\/[a-z/]+)(?:\?[A-Za-z0-9_=&-]*)?$/.exec(value)?.[1];
  return path !== undefined && allowedPaths.includes(path) ? value : null;
}
