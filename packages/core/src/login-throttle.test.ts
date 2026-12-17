import { describe, expect, it } from "vitest";
import {
  LOGIN_MAX_FAILURES_PER_EMAIL,
  LOGIN_MAX_FAILURES_PER_IP,
  LOGIN_THROTTLE_WINDOW_MS,
  assessLoginThrottle,
} from "./login-throttle";

const NOW = new Date("2026-12-17T10:00:00Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const times = (n: number, msAgo: number) => Array.from({ length: n }, () => ago(msAgo));

describe("assessLoginThrottle", () => {
  it("沒有失敗紀錄 → 放行", () => {
    expect(assessLoginThrottle({ emailFailures: [], ipFailures: [], now: NOW })).toEqual({
      allowed: true,
    });
  });

  it("email 失敗次數未達上限 → 放行", () => {
    expect(
      assessLoginThrottle({
        emailFailures: times(LOGIN_MAX_FAILURES_PER_EMAIL - 1, 60_000),
        ipFailures: [],
        now: NOW,
      }),
    ).toEqual({ allowed: true });
  });

  it("email 失敗達上限 → 擋下,並告知要等多久", () => {
    const r = assessLoginThrottle({
      emailFailures: times(LOGIN_MAX_FAILURES_PER_EMAIL, 60_000),
      ipFailures: [],
      now: NOW,
    });
    expect(r).toEqual({ allowed: false, retryAfterMs: LOGIN_THROTTLE_WINDOW_MS - 60_000 });
  });

  it("時間窗外的失敗不算", () => {
    expect(
      assessLoginThrottle({
        emailFailures: times(50, LOGIN_THROTTLE_WINDOW_MS + 1),
        ipFailures: [],
        now: NOW,
      }),
    ).toEqual({ allowed: true });
  });

  it("等待時間看的是「讓窗內少於上限」的那一筆,不是最早那筆", () => {
    // 6 筆:最早的一筆在 14 分鐘前,其餘 5 筆在 1 分鐘前。
    // 最早那筆滑出去後窗內還有 5 筆,仍然擋 —— 要等 1 分鐘前那批滑出去
    const r = assessLoginThrottle({
      emailFailures: [ago(14 * 60_000), ...times(LOGIN_MAX_FAILURES_PER_EMAIL, 60_000)],
      ipFailures: [],
      now: NOW,
    });
    expect(r).toEqual({ allowed: false, retryAfterMs: LOGIN_THROTTLE_WINDOW_MS - 60_000 });
  });

  it("IP 的門檻比較高", () => {
    expect(
      assessLoginThrottle({
        emailFailures: [],
        ipFailures: times(LOGIN_MAX_FAILURES_PER_IP - 1, 1000),
        now: NOW,
      }),
    ).toEqual({ allowed: true });
    expect(
      assessLoginThrottle({
        emailFailures: [],
        ipFailures: times(LOGIN_MAX_FAILURES_PER_IP, 1000),
        now: NOW,
      }),
    ).toMatchObject({ allowed: false });
  });

  it("兩個維度都擋時,等比較久的那個", () => {
    const r = assessLoginThrottle({
      emailFailures: times(LOGIN_MAX_FAILURES_PER_EMAIL, 10 * 60_000),
      ipFailures: times(LOGIN_MAX_FAILURES_PER_IP, 60_000),
      now: NOW,
    });
    expect(r).toEqual({ allowed: false, retryAfterMs: LOGIN_THROTTLE_WINDOW_MS - 60_000 });
  });

  it("未來的時間戳(時鐘不同步)當成現在,不會永遠擋住", () => {
    const r = assessLoginThrottle({
      emailFailures: Array.from(
        { length: LOGIN_MAX_FAILURES_PER_EMAIL },
        () => new Date(NOW.getTime() + 24 * 60 * 60 * 1000),
      ),
      ipFailures: [],
      now: NOW,
    });
    expect(r).toEqual({ allowed: false, retryAfterMs: LOGIN_THROTTLE_WINDOW_MS });
  });
});
