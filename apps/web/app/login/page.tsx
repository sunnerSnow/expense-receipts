"use client";

import { useActionState, useEffect, useRef } from "react";
import { gsap } from "gsap";
import { Mascot, MascotFace } from "../_components/Mascot";
import { login, type LoginState } from "./actions";

const initialState: LoginState = {};

/**
 * 登入頁:登入表單就是一張剛印出來的收據,小幫手站在出單口上。
 *
 * 印出來的進場用 CSS(第一個畫面就開始,不用等 JavaScript);跟著滑鼠擺動、
 * 登入失敗時卡紙抖一下用 GSAP。沒有 JavaScript 或要求減少動態時就是一張靜止的收據。
 */
export default function LoginPage() {
  const [state, formAction, pending] = useActionState(login, initialState);
  const paper = useRef<HTMLDivElement>(null);

  // 同步的外部系統:滑鼠位置 → GSAP 控制的紙張角度
  useEffect(() => {
    const el = paper.current;
    const mm = gsap.matchMedia();
    mm.add("(prefers-reduced-motion: no-preference) and (hover: hover) and (pointer: fine)", () => {
      const swing = gsap.quickTo(el, "rotation", { duration: 0.9, ease: "power3.out" });
      const settle = () => swing(0);
      const follow = (e: PointerEvent) => {
        // 正在填表單時不要晃
        if (el?.contains(document.activeElement)) return settle();
        swing((0.5 - e.clientX / window.innerWidth) * 5);
      };
      window.addEventListener("pointermove", follow);
      window.addEventListener("blur", settle);
      el?.addEventListener("focusin", settle);
      return () => {
        window.removeEventListener("pointermove", follow);
        window.removeEventListener("blur", settle);
        el?.removeEventListener("focusin", settle);
      };
    });
    return () => mm.revert();
  }, []);

  // 同步的外部系統:登入結果 → GSAP 的卡紙動作。每次送出 state 都是新物件,同樣的錯誤也會再抖
  useEffect(() => {
    if (!state.error) return;
    const mm = gsap.matchMedia();
    mm.add("(prefers-reduced-motion: no-preference)", () => {
      gsap.fromTo(
        paper.current,
        { x: 0, y: 0 },
        { keyframes: { x: [0, -9, 8, -6, 4, 0], y: [0, -14, -14, -8, -3, 0] }, duration: 0.5, ease: "none" },
      );
    });
    return () => mm.revert();
  }, [state]);

  return (
    <main className="login">
      <header className="login-say">
        <p className="login-logo">
          <MascotFace />
          報帳單據
        </p>
        <h1>
          <span className="login-line">單據拍一張，</span>
          <span className="login-line">剩下的我來記</span>
        </h1>
      </header>

      <div className="login-printer">
        <div className="login-mascot">
          <Mascot pose={pending ? "busy" : "hello"} />
        </div>
        <div className="login-slot" aria-hidden="true" />
        <div className="login-clip">
          <div className="login-feed">
            <div ref={paper} className="login-swing">
              <form action={formAction} className="login-paper">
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
                </div>

                {/* 送出時先拿掉,同樣的錯誤再出現時報讀軟體才會再唸 */}
                {state.error && !pending ? (
                  <p className="error-text" role="alert">
                    {state.error}
                  </p>
                ) : null}

                <button type="submit" className="btn btn-primary btn-block" disabled={pending}>
                  {pending ? "登入中…" : "登入"}
                </button>
                <p className="field-hint">忘記密碼請找管理者重設</p>
              </form>
            </div>
          </div>
        </div>
      </div>
    </main>
  );
}
