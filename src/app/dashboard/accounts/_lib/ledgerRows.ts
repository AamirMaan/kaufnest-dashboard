import type { AccountLedger, LedgerRow, LedgerSource, MoneyMovementType } from "@/types";
import { MOVEMENT_LABELS } from "./movementRules";

export const SOURCE_LABELS: Record<LedgerSource, string> = {
  movement: "Movement", payout: "Payout", expense: "Expense", purchase: "Purchase", sales: "Sales", shipping: "Shipping",
};

const num = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const strOrNull = (v: unknown) => (v === null || v === undefined ? null : String(v));

/** get_account_ledger (060) JSON → typed rows. NULL means no access or no such account. */
export function parseLedger(raw: unknown): AccountLedger {
  if (!raw || typeof raw !== "object") throw new Error("Empty ledger");
  const o = raw as Record<string, unknown>;
  const rows = (Array.isArray(o.rows) ? o.rows : []) as Record<string, unknown>[];
  return {
    opening: num(o.opening),
    closing: num(o.closing),
    money_in: num(o.money_in),
    money_out: num(o.money_out),
    total: num(o.total),
    rows: rows.map((r): LedgerRow => {
      const source = String(r.source) as LedgerSource;
      const sourceId = strOrNull(r.source_id);
      const date = String(r.date);
      return {
        key: `${source}:${sourceId ?? date}`,
        date,
        source,
        source_id: sourceId,
        label: String(r.label ?? ""),
        counterparty: strOrNull(r.counterparty),
        amount_in: num(r.amount_in),
        amount_out: num(r.amount_out),
        running_balance: num(r.running_balance),
        notes: strOrNull(r.notes),
        created_by: strOrNull(r.created_by),
      };
    }),
  };
}

export function ledgerDescription(row: LedgerRow): string {
  if (row.source === "movement") return MOVEMENT_LABELS[row.label as MoneyMovementType] ?? row.label;
  return row.label;
}
