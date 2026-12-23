"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  BATCH_UPLOAD_MAX,
  CAPTURE_MAX_IMAGE_BYTES,
  isEInvoiceLeftQr,
} from "@expense-receipts/core";
import { uploadImage } from "@/lib/upload-client";
import { readQr } from "./decode-qr";

type Phase = "waiting" | "working" | "done" | "skipped" | "failed";

interface Item {
  /** 上傳 id = 單據 id;重試沿用同一個,不會多出一份 */
  id: string;
  file: File;
  phase: Phase;
  message: string | null;
}

/** 同時傳幾張:行動網路上再多只會互相拖慢。AI 辨識在背景跑,不受這個數字限制 */
const LANES = 2;

const PHASE_CHIP: Record<Phase, { label: string; className: string }> = {
  waiting: { label: "等待中", className: "chip" },
  working: { label: "上傳中", className: "chip chip-info" },
  done: { label: "已收下", className: "chip chip-ok" },
  skipped: { label: "略過", className: "chip chip-locked" },
  failed: { label: "失敗", className: "chip chip-danger" },
};

/** 檔案內容的指紋:同一張照片選了兩次時一模一樣 */
async function fingerprint(file: File): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** 送一張:掃條碼 → 照片直傳儲存空間 → 建單。失敗丟例外,訊息給人看 */
async function send(item: Item): Promise<void> {
  const mimeType = item.file.type || "image/jpeg";
  if (item.file.size > CAPTURE_MAX_IMAGE_BYTES) {
    throw new Error(`照片太大(上限 ${CAPTURE_MAX_IMAGE_BYTES / 1024 / 1024}MB)`);
  }
  const code = await readQr(item.file);
  const { duplicate } = await uploadImage(item.id, item.file, mimeType);
  if (duplicate) return;

  const res = await fetch("/api/receipts/offline", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      id: item.id,
      mimeType,
      note: "",
      qr: code !== null && isEInvoiceLeftQr(code) ? code : undefined,
    }),
  });
  if (res.ok) return;
  const body = (await res.json().catch(() => null)) as { error?: string } | null;
  throw new Error(
    res.status === 401 ? "登入過期了,請重新登入再試" : (body?.error ?? `伺服器回應 ${res.status}`),
  );
}

/** 一次上傳好幾張。全部停在待確認,之後到待審核頁一起看 */
export function BatchUpload({
  files,
  onRunningChange,
}: {
  files: File[];
  /** 傳送中要鎖住選檔欄位:重選會換掉這個元件,就看不到這一批的進度了 */
  onRunningChange: (running: boolean) => void;
}) {
  const router = useRouter();
  const [items, setItems] = useState<Item[]>(() =>
    files.slice(0, BATCH_UPLOAD_MAX).map((file) => ({
      id: crypto.randomUUID(),
      file,
      phase: "waiting",
      message: null,
    })),
  );
  const [running, setRunning] = useState(false);

  const patch = (id: string, phase: Phase, message: string | null = null) =>
    setItems((prev) => prev.map((i) => (i.id === id ? { ...i, phase, message } : i)));

  async function run() {
    setRunning(true);
    onRunningChange(true);
    // 傳到一半關掉分頁,剩下的就沒了 —— 請瀏覽器先問一聲
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    try {
      const seen = new Map<string, string>();
      const queue: Item[] = [];
      for (const item of items) {
        const key = await fingerprint(item.file).catch(() => item.id);
        const first = seen.get(key);
        if (first !== undefined) {
          if (item.phase !== "skipped") patch(item.id, "skipped", `和 ${first} 是同一張照片`);
          continue;
        }
        seen.set(key, item.file.name);
        if (item.phase === "waiting" || item.phase === "failed") queue.push(item);
      }

      const lane = async () => {
        for (let item = queue.shift(); item; item = queue.shift()) {
          patch(item.id, "working");
          try {
            await send(item);
            patch(item.id, "done");
          } catch (err) {
            patch(item.id, "failed", (err as Error)?.message ?? "上傳失敗");
          }
        }
      };
      await Promise.all(Array.from({ length: LANES }, lane));
    } finally {
      window.removeEventListener("beforeunload", warn);
      setRunning(false);
      onRunningChange(false);
      // 建單走的是 API,不會清掉切頁快取;不清的話列表會看不到剛傳的
      router.refresh();
    }
  }

  const count = (phase: Phase) => items.filter((i) => i.phase === phase).length;
  const done = count("done");
  const failed = count("failed");
  const settled = done + failed + count("skipped");
  const started = running || settled > 0;
  const finished = started && !running;

  return (
    <>
      <section className="card">
        <div className="row-between">
          <h2>已選 {items.length} 張</h2>
          {started ? (
            <span className="small tnum" role="status">
              {settled}/{items.length} 處理完
            </span>
          ) : null}
        </div>
        {files.length > BATCH_UPLOAD_MAX ? (
          <p className="error-text">
            一次最多 {BATCH_UPLOAD_MAX} 張,後面 {files.length - BATCH_UPLOAD_MAX} 張沒有收,請分次上傳。
          </p>
        ) : null}
        <p className="small muted">
          {finished
            ? "AI 會在背景辨識,可以離開這頁。"
            : "每張都會停在待確認,不會直接入帳。傳完之前請不要關掉這一頁。"}
        </p>
        <ul className="day-rows">
          {items.map((i) => (
            <li key={i.id} className="batch-row">
              <span className="item-title">{i.file.name}</span>
              <span className={PHASE_CHIP[i.phase].className}>
                {i.phase === "working" ? <span className="spinner" aria-hidden="true" /> : null}
                {PHASE_CHIP[i.phase].label}
              </span>
              {i.message ? <span className="batch-row-note small">{i.message}</span> : null}
            </li>
          ))}
        </ul>
      </section>

      <div className="actions-bar">
        <div className="actions-bar-inner">
          {finished && failed > 0 ? (
            <button type="button" className="btn" onClick={run}>
              重試失敗的 {failed} 張
            </button>
          ) : null}
          {finished ? (
            <Link href="/receipts/review" className="btn btn-primary">
              去審核
            </Link>
          ) : (
            <button type="button" className="btn btn-primary" onClick={run} disabled={running}>
              {running ? "上傳中…" : `上傳 ${items.length} 張`}
            </button>
          )}
        </div>
      </div>
    </>
  );
}
