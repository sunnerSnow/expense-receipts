import { describe, expect, it } from "vitest";
import {
  assessDeductibility,
  canChangeReportInclusion,
  canReopenExported,
  canUndoReopen,
  canTransitionStatus,
  confirmBlocker,
  dayConfirmBlocker,
  isExportable,
  docTypeForGroup,
  docTypeGroup,
  taxAmountApplies,
} from "./receipt";

const COMPANY = "53212539";

describe("assessDeductibility", () => {
  it("統一發票打對公司統編 → 可扣抵", () => {
    expect(
      assessDeductibility({ docType: "einvoice", buyerTaxId: COMPANY, companyTaxId: COMPANY }),
    ).toBe("deductible");
    expect(
      assessDeductibility({ docType: "triplicate", buyerTaxId: COMPANY, companyTaxId: COMPANY }),
    ).toBe("deductible");
  });

  it("統一發票但買方統編不是本公司 → 需人工確認", () => {
    expect(
      assessDeductibility({ docType: "einvoice", buyerTaxId: "12345678", companyTaxId: COMPANY }),
    ).toBe("review");
  });

  it("未打統編或非統一發票 → 僅費用憑證", () => {
    expect(
      assessDeductibility({ docType: "einvoice", buyerTaxId: null, companyTaxId: COMPANY }),
    ).toBe("expense_only");
    expect(
      assessDeductibility({ docType: "receipt", buyerTaxId: COMPANY, companyTaxId: COMPANY }),
    ).toBe("expense_only");
    expect(
      assessDeductibility({ docType: "foreign", buyerTaxId: null, companyTaxId: COMPANY }),
    ).toBe("expense_only");
  });

  describe("沒有設定公司統編(只報海外單據 / 不主張扣抵)", () => {
    it("有買方統編的統一發票 → review,不憑空宣告可扣抵", () => {
      expect(
        assessDeductibility({ docType: "triplicate", buyerTaxId: COMPANY, companyTaxId: null }),
      ).toBe("review");
      expect(
        assessDeductibility({ docType: "einvoice", buyerTaxId: "12345678", companyTaxId: null }),
      ).toBe("review");
    });

    it("國外單據與收據不受影響,仍是僅費用憑證", () => {
      expect(
        assessDeductibility({ docType: "foreign", buyerTaxId: "0105526048623", companyTaxId: null }),
      ).toBe("expense_only");
      expect(
        assessDeductibility({ docType: "receipt", buyerTaxId: null, companyTaxId: null }),
      ).toBe("expense_only");
    });

    it("統一發票沒打統編 → 仍是僅費用憑證", () => {
      expect(
        assessDeductibility({ docType: "einvoice", buyerTaxId: null, companyTaxId: null }),
      ).toBe("expense_only");
    });
  });
});

describe("canUndoReopen", () => {
  const same = {
    status: "confirmed",
    excludedFromReport: false,
    exportBatchId: null,
    reopenedAt: new Date("2026-12-28T04:00:00.123Z"),
    updatedAt: new Date("2026-12-28T04:00:00.123Z"),
  } as const;

  it("整批都沒動過才能取消解開", () => {
    expect(canUndoReopen(2, [same, same])).toBe(true);
    expect(
      canUndoReopen(2, [same, { ...same, updatedAt: new Date("2026-12-28T04:00:00.124Z") }]),
    ).toBe(false);
    expect(canUndoReopen(2, [same, { ...same, reopenedAt: null }])).toBe(false);
    expect(canUndoReopen(2, [same, { ...same, excludedFromReport: true }])).toBe(false);
  });

  it("有一張被刪掉、或已經匯出到別批,就不能取消", () => {
    expect(canUndoReopen(2, [same])).toBe(false);
    expect(canUndoReopen(2, [same, { ...same, status: "exported", exportBatchId: "b2" }])).toBe(false);
    expect(canUndoReopen(0, [])).toBe(false);
  });
});

describe("canReopenExported", () => {
  it("只有已匯出、查得到批次的能解開", () => {
    expect(canReopenExported({ status: "exported", exportBatchId: "b1" })).toBe(true);
    expect(canReopenExported({ status: "exported", exportBatchId: null })).toBe(false);
    expect(canReopenExported({ status: "confirmed", exportBatchId: null })).toBe(false);
    expect(canReopenExported({ status: "pending_review", exportBatchId: null })).toBe(false);
  });
});

describe("canTransitionStatus", () => {
  it("允許 pending_review → confirmed → exported", () => {
    expect(canTransitionStatus("pending_review", "confirmed")).toBe(true);
    expect(canTransitionStatus("confirmed", "exported")).toBe(true);
  });

  it("拒絕跳關與回頭", () => {
    expect(canTransitionStatus("pending_review", "exported")).toBe(false);
    expect(canTransitionStatus("confirmed", "pending_review")).toBe(false);
    expect(canTransitionStatus("exported", "confirmed")).toBe(false);
  });
});

describe("canChangeReportInclusion", () => {
  it("待確認與已確認都可以切換", () => {
    expect(canChangeReportInclusion("pending_review")).toBe(true);
    expect(canChangeReportInclusion("confirmed")).toBe(true);
  });

  it("已匯出不可修改(鐵律 5)", () => {
    expect(canChangeReportInclusion("exported")).toBe(false);
  });
});

describe("isExportable", () => {
  const base = { status: "confirmed", excludedFromReport: false, exportBatchId: null } as const;

  it("已確認、列入報帳、還沒被帶走 → 可匯出", () => {
    expect(isExportable(base)).toBe(true);
  });

  it("不列入報帳的不匯出", () => {
    expect(isExportable({ ...base, excludedFromReport: true })).toBe(false);
  });

  it("還沒確認的不匯出", () => {
    expect(isExportable({ ...base, status: "pending_review" })).toBe(false);
  });

  it("已匯出或已被某批次帶走的不重複匯出", () => {
    expect(isExportable({ ...base, status: "exported", exportBatchId: "b1" })).toBe(false);
    expect(isExportable({ ...base, exportBatchId: "b1" })).toBe(false);
  });
});

describe("單據類型歸成兩類(發票 / 國外單據)", () => {
  it("國外單據自成一類,其餘都算發票", () => {
    expect(docTypeGroup("foreign")).toBe("foreign");
    for (const t of ["einvoice", "triplicate", "duplicate", "cash_register", "receipt", "other"] as const) {
      expect(docTypeGroup(t)).toBe("invoice");
    }
  });

  it("選的類別跟原本同一類時保留原本的細分", () => {
    expect(docTypeForGroup("invoice", "duplicate")).toBe("duplicate");
    expect(docTypeForGroup("invoice", "other")).toBe("other");
    expect(docTypeForGroup("foreign", "foreign")).toBe("foreign");
  });

  it("換類別、或沒有原值時用該類的預設", () => {
    expect(docTypeForGroup("invoice", "foreign")).toBe("triplicate");
    expect(docTypeForGroup("invoice", null)).toBe("triplicate");
    expect(docTypeForGroup("foreign", "triplicate")).toBe("foreign");
  });
});

describe("taxAmountApplies", () => {
  it("國外單據不記稅額,其他都記", () => {
    expect(taxAmountApplies("foreign")).toBe(false);
    expect(taxAmountApplies("triplicate")).toBe(true);
    expect(taxAmountApplies("einvoice")).toBe(true);
    expect(taxAmountApplies("receipt")).toBe(true);
  });
});

describe("confirmBlocker", () => {
  const ok = {
    status: "pending_review",
    recognitionStatus: "succeeded",
    invoiceDate: "2026-12-02",
    amount: "90.00",
  } as const;

  it("資料齊全可以確認;缺資料、辨識中、已確認的不行", () => {
    expect(confirmBlocker(ok)).toBeNull();
    expect(confirmBlocker({ ...ok, recognitionStatus: "queued" })).toContain("辨識中");
    expect(confirmBlocker({ ...ok, invoiceDate: null })).toContain("日期");
    expect(confirmBlocker({ ...ok, amount: "0.00" })).toContain("金額");
    expect(confirmBlocker({ ...ok, status: "confirmed" })).not.toBeNull();
    expect(confirmBlocker({ ...ok, status: "exported" })).not.toBeNull();
  });
});

describe("dayConfirmBlocker", () => {
  const ready = {
    status: "pending_review",
    recognitionStatus: "succeeded",
    recognitionError: null,
    invoiceDate: "2026-12-10",
    amount: "8.00",
  } as const;

  it("辨識失敗、還沒有人接手的不能整天一起確認", () => {
    const failed = { ...ready, recognitionStatus: "failed", recognitionError: "AI 忙線" } as const;
    expect(dayConfirmBlocker(failed)).toContain("AI 忙線");
    expect(confirmBlocker(failed)).toBeNull();
  });

  it("人改過之後(失敗訊息清掉)就可以", () => {
    expect(dayConfirmBlocker({ ...ready, recognitionStatus: "failed" })).toBeNull();
  });

  it("其他情況跟 confirmBlocker 一樣", () => {
    expect(dayConfirmBlocker(ready)).toBeNull();
    for (const r of [
      { ...ready, invoiceDate: null },
      { ...ready, amount: "0" },
      { ...ready, status: "confirmed" as const },
      { ...ready, recognitionStatus: "queued" as const },
    ]) {
      expect(dayConfirmBlocker(r)).toBe(confirmBlocker(r));
      expect(dayConfirmBlocker(r)).not.toBeNull();
    }
  });
});
