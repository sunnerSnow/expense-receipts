"use client";

import { useActionState } from "react";
import { Mascot, MascotFace } from "../_components/Mascot";
import { login, type LoginState } from "./actions";

const initialState: LoginState = {};

export default function LoginPage() {
  const [state, formAction, pending] = useActionState(login, initialState);

  return (
    <main>
      {/*
        黃框:標題拆成兩段繞著小幫手(上句靠左、下句靠右),登入卡往上疊進框裡。
        兩句合起來才是完整的標題,所以放在同一個 h1 裡。
      */}
      <div className="hero-frame">
        <p className="hero-logo">
          <MascotFace />
          報帳單據
        </p>
        <h1>
          <span className="hero-line hero-line-a">單據拍一張,</span>
          <span className="hero-stage">
            <Mascot />
          </span>
          <span className="hero-line hero-line-b">剩下的我來記。</span>
        </h1>
        <HeroDoodles />
        <p className="hero-lead">自動讀出金額與日期,月底一次匯出給會計。</p>
      </div>

      <form action={formAction} className="dock">
        <div className="field">
          <label htmlFor="email">Email</label>
          <input
            id="email"
            className="input"
            type="email"
            name="email"
            required
            autoComplete="email"
            inputMode="email"
            placeholder="you@company.com"
          />
        </div>

        <div className="field">
          <label htmlFor="password">密碼</label>
          <input
            id="password"
            className="input"
            type="password"
            name="password"
            required
            autoComplete="current-password"
          />
          <span className="field-hint">忘記密碼的話,請管理者到「使用者」頁幫你重設。</span>
        </div>

        {state.error ? <p className="error-text">{state.error}</p> : null}

        <button type="submit" className="btn btn-primary btn-block" disabled={pending}>
          {pending ? (
            <>
              <span className="spinner" aria-hidden="true" /> 登入中…
            </>
          ) : (
            "登入"
          )}
        </button>
      </form>
    </main>
  );
}

/** 黃框裡的兩個小塗鴉:硬幣與相機(這個工具的兩件事 —— 錢、拍照)。純裝飾 */
function HeroDoodles() {
  return (
    <>
      <svg
        className="hero-doodle hero-doodle-coin"
        viewBox="0 0 60 60"
        fill="none"
        stroke="#232323"
        strokeWidth="3.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <circle cx="30" cy="30" r="22" fill="#19DFA0" />
        <path d="M36 23c-2-3-12-3-12 2 0 6 13 3 13 10 0 5-11 5-14 1M30 16v5M30 39v5" />
      </svg>
      <svg
        className="hero-doodle hero-doodle-camera"
        viewBox="0 0 80 64"
        fill="none"
        stroke="#232323"
        strokeWidth="3.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M8 20h16l6-10h20l6 10h16v36H8z" fill="#fff" transform="rotate(-6 40 32)" />
        <circle cx="40" cy="36" r="11" fill="#9784FF" />
        <path d="M62 26h3" />
      </svg>
    </>
  );
}
