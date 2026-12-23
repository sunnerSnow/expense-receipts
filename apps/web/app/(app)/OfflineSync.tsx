"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import {
  countPending,
  flushQueue,
  isOfflineQueueSupported,
  isServerReachable,
} from "@/lib/offline-queue";

/**
 * 掛在每一頁:註冊 service worker,並自動送出離線佇列。
 *
 * 為什麼是「開 App 就送」而不是 Background Sync:**iOS Safari 不支援
 * Background Sync**,而使用者主力是 iPhone。這個做法在所有瀏覽器都成立。
 */
export function OfflineSync() {
  const router = useRouter();
  const [pending, setPending] = useState(0);
  const [sending, setSending] = useState(false);
  const [justSent, setJustSent] = useState(0);

  const sync = useCallback(async () => {
    if (!isOfflineQueueSupported()) return;

    let count = 0;
    try {
      count = await countPending();
    } catch {
      return; // 私密瀏覽等情況讀不到,靜默略過
    }
    setPending(count);
    if (count === 0) return;

    // 探測伺服器而不是看 navigator.onLine:有網路介面不代表送得出去
    if (!(await isServerReachable())) return;

    setSending(true);
    try {
      const r = await flushQueue(true);
      setPending(await countPending());
      if (r.sent > 0) {
        setJustSent(r.sent);
        // 讓列表頁看得到剛送進來的「辨識中」單據
        router.refresh();
      }
    } catch {
      // 失敗不吵使用者:離線頁有完整的錯誤與重試介面
    } finally {
      setSending(false);
    }
  }, [router]);

  // 外部系統同步:service worker 註冊、瀏覽器的 online 事件、IndexedDB 佇列
  useEffect(() => {
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch(() => {
        // 註冊失敗只是少了離線開啟的能力,佇列本身照常運作
      });
    }
    void sync();
    window.addEventListener("online", sync);
    return () => window.removeEventListener("online", sync);
  }, [sync]);

  if (sending) {
    return (
      <p className="banner">
        <span className="spinner" aria-hidden="true" /> 正在送出 {pending} 筆離線單據…
      </p>
    );
  }

  if (justSent > 0) {
    return (
      <p className="banner banner-ok">
        已送出 {justSent} 筆離線單據,AI 辨識中
      </p>
    );
  }

  if (pending > 0) {
    return (
      <p className="banner banner-warn">
        有 {pending} 筆離線單據還沒送出。
        <Link href="/receipts/new/offline" className="link-tap">
          去看看
        </Link>
      </p>
    );
  }

  return null;
}
