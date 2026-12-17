import { describe, expect, it } from "vitest";
import { RECOGNITION_STALE_AFTER_MS, isRecognitionStale } from "./recognition-recovery";

const NOW = new Date("2026-12-17T10:00:00Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms);

describe("isRecognitionStale", () => {
  it("剛派工的不算孤兒", () => {
    expect(isRecognitionStale(ago(5_000), NOW)).toBe(false);
    expect(isRecognitionStale(ago(RECOGNITION_STALE_AFTER_MS - 1), NOW)).toBe(false);
  });

  it("剛好落在門檻上算孤兒(邊界含等於)", () => {
    expect(isRecognitionStale(ago(RECOGNITION_STALE_AFTER_MS), NOW)).toBe(true);
  });

  it("超過門檻算孤兒", () => {
    expect(isRecognitionStale(ago(60 * 60 * 1000), NOW)).toBe(true);
  });

  it("時間在未來(時鐘不同步)不算孤兒", () => {
    expect(isRecognitionStale(new Date(NOW.getTime() + 60_000), NOW)).toBe(false);
  });

  it("時間壞掉 → 判定為孤兒,讓使用者有路可走", () => {
    expect(isRecognitionStale(new Date(Number.NaN), NOW)).toBe(true);
  });

  it("可以自訂門檻;不合法的門檻退回預設值", () => {
    expect(isRecognitionStale(ago(10_000), NOW, 5_000)).toBe(true);
    expect(isRecognitionStale(ago(10_000), NOW, -1)).toBe(false);
    expect(isRecognitionStale(ago(10_000), NOW, Number.NaN)).toBe(false);
  });
});
