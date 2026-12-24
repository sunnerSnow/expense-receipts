import { describe, expect, it } from "vitest";
import { settleDraftItem } from "./day-draft";

describe("settleDraftItem", () => {
  it("拿掉那一張,其他沒存的勾選留著", () => {
    const draft = { changed: new Map([["a", true], ["b", true]]), beforePick: null };
    expect(settleDraftItem(draft, "a", false)).toEqual({
      changed: new Map([["b", true]]),
      beforePick: null,
    });
    expect(draft.changed.size).toBe(2);
  });

  it("沒有東西要記了回 null", () => {
    expect(settleDraftItem({ changed: new Map([["a", true]]), beforePick: null }, "a", false)).toBeNull();
  });

  it("自動挑選預覽中:沒動到的那張也要更新取消後的樣子", () => {
    const draft = { changed: new Map([["b", true]]), beforePick: new Set(["d"]) };
    expect(settleDraftItem(draft, "c", true)).toEqual({
      changed: new Map([["b", true]]),
      beforePick: new Set(["d", "c"]),
    });
    expect(settleDraftItem(draft, "d", false)).toEqual({
      changed: new Map([["b", true]]),
      beforePick: new Set(),
    });
  });
});
