import { resolveDateBounds, type DatePreset } from "@/lib/utils/filters";

export interface LedgerFilters {
  preset: DatePreset;
  dateFrom: string;
  dateTo: string;
}

export const DEFAULT_LEDGER_FILTERS: LedgerFilters = { preset: "all", dateFrom: "", dateTo: "" };

export function ledgerFilterParams(f: LedgerFilters): { from: string | null; to: string | null } {
  const { from, to } = resolveDateBounds(f);
  return { from, to };
}

export const isDefaultLedgerFilters = (f: LedgerFilters) => f.preset === "all";
