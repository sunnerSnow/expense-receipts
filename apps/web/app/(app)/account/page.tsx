import type { Metadata } from "next";
import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { logout } from "../../login/actions";
import { CategoriesSection } from "../categories/CategoriesSection";
import { ChangePasswordForm } from "./ChangePasswordForm";

export const metadata: Metadata = { title: "帳號" };

export default async function AccountPage() {
  const user = await requireUser();

  return (
    <>
      <h1>帳號</h1>

      <section className="card">
        <div className="row-between">
          <div className="stack-sm">
            <span className="stat-label">{user.email}</span>
            <strong>{user.name}</strong>
          </div>
          <span className={user.role === "admin" ? "chip chip-ok" : "chip"}>
            {user.role === "admin" ? "管理者" : "成員"}
          </span>
        </div>
      </section>

      {/* 使用者管理不放導覽列:位置要留給每天會用到的頁面(見 (app)/layout.tsx) */}
      {user.role === "admin" ? (
        <Link href="/users" className="btn btn-block">
          使用者管理
        </Link>
      ) : null}

      <section id="categories" className="stack">
        <CategoriesSection />
      </section>

      <ChangePasswordForm />

      <form action={logout}>
        <button type="submit" className="btn btn-danger btn-block">
          登出
        </button>
      </form>
    </>
  );
}
