import { DEFAULT_LEDGER_FILTERS, isDefaultLedgerFilters, ledgerFilterParams } from "./ledgerFilters";

describe("ledgerFilters", () => {
  it("all time → open bounds", () => {
    expect(ledgerFilterParams(DEFAULT_LEDGER_FILTERS)).toEqual({ from: null, to: null });
    expect(isDefaultLedgerFilters(DEFAULT_LEDGER_FILTERS)).toBe(true);
  });
  it("custom range passes through", () => {
    const f = { preset: "custom" as const, dateFrom: "2026-11-01", dateTo: "2026-11-30" };
    expect(ledgerFilterParams(f)).toEqual({ from: "2026-11-01", to: "2026-11-30" });
    expect(isDefaultLedgerFilters(f)).toBe(false);
  });
});
