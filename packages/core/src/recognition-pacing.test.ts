import { describe, expect, it } from "vitest";
import { nextQueueStep, retryDelayMs } from "./recognition-pacing";
import { RECOGNITION_STALE_AFTER_MS } from "./recognition-recovery";

describe("nextQueueStep", () => {
  it("前面不到 4 張就開始,否則再等", () => {
    expect([0, 3, 4, 40].map((n) => nextQueueStep(n, 0, 2_000))).toEqual(["start", "start", "wait", "wait"]);
  });

  it("再等下去會來不及時放棄,不會硬送", () => {
    expect(nextQueueStep(4, 188_000, 2_000)).toBe("wait");
    expect(nextQueueStep(4, 188_001, 2_000)).toBe("give_up");
    expect(nextQueueStep(3, 188_001, 2_000)).toBe("start");
  });

  it("沒查到前面幾張時當作還沒輪到", () => {
    expect(nextQueueStep(null, 0, 2_000)).toBe("wait");
    expect(nextQueueStep(null, 190_000, 2_000)).toBe("give_up");
  });
});

describe("retryDelayMs", () => {
  it("限流等得比較久,其他錯誤很快再試;次數用完就停", () => {
    expect([0, 1, 2, 3].map((n) => retryDelayMs(n, 0, true))).toEqual([15_000, 30_000, 45_000, null]);
    expect([0, 1, 2].map((n) => retryDelayMs(n, 0, false))).toEqual([2_000, 6_000, null]);
  });

  it("等完就來不及跑完時不再試", () => {
    expect(retryDelayMs(0, 175_000, true)).toBe(15_000);
    expect(retryDelayMs(0, 175_001, true)).toBeNull();
  });

  it("最壞的情況也在執行上限內跑完,而且比「視為孤兒」的門檻短", () => {
    // 每次都拖到逾時才失敗
    for (const isRateLimited of [true, false]) {
      let elapsed = 190_000; // 排隊排到最後一刻
      for (const start of [0, elapsed]) {
        elapsed = start + 95_000;
        for (let n = 0; ; n += 1) {
          const delay = retryDelayMs(n, elapsed, isRateLimited);
          if (delay === null) break;
          elapsed += delay + 95_000;
        }
        expect(elapsed).toBeLessThanOrEqual(285_000);
        expect(elapsed).toBeLessThan(RECOGNITION_STALE_AFTER_MS);
      }
    }
  });
});
