import { redirect } from "next/navigation";

/** 分類管理搬到帳號頁了;舊網址(書籤、舊版快取的連結)直接帶過去 */
export default function CategoriesPage(): never {
  redirect("/account#categories");
}
