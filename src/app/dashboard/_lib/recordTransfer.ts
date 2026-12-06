import type { Currency } from "@/types";

/** Local (not UTC) YYYY-MM-DD — toISOString() is off by a day near midnight. */
export function localDateISO(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export type PayoutPlatform = "ebay" | "amazon";

export interface TransferForm {
  platform: PayoutPlatform | "";
  currency: Currency;
  amount: string;
  date: string;
  notes: string;
  /** Bank account id the payout landed in, or "" when not specified. */
  toAccountId: string;
}

function parsedAmount(amount: string): number {
  const n = Number(amount);
  return Number.isFinite(n) ? n : 0;
}

function amountIsPositive(amount: string): boolean {
  return amount.trim() !== "" && parsedAmount(amount) > 0;
}

export function isTransferFormValid(f: TransferForm): boolean {
  return f.platform !== "" && amountIsPositive(f.amount) && f.date !== "";
}

export function transferInsertPayload(f: TransferForm, userId: string) {
  if (!isTransferFormValid(f) || f.platform === "") throw new Error("Invalid transfer form");
  return {
    platform: f.platform,
    amount: parsedAmount(f.amount),
    currency: f.currency,
    date: f.date,
    notes: f.notes.trim() || null,
    created_by: userId,
    to_account_id: f.toAccountId || null,
  };
}
