import type { MoneyAccount, MoneyAccountKind } from "@/types";

export interface AccountForm {
  name: string;
  kind: MoneyAccountKind;
  openingBalance: string;
  openingDate: string;
}

/** Platform accounts are seeded by 060, never created from the UI. */
export const ACCOUNT_KINDS_CREATABLE: MoneyAccountKind[] = ["bank", "credit_card", "partner"];

export function emptyAccountForm(today: string): AccountForm {
  return { name: "", kind: "bank", openingBalance: "0", openingDate: today };
}

export function formFromAccount(a: MoneyAccount): AccountForm {
  return { name: a.name, kind: a.kind, openingBalance: String(a.opening_balance), openingDate: a.opening_date ?? "" };
}

export function isAccountFormValid(f: AccountForm): boolean {
  const name = f.name.trim();
  const bal = f.openingBalance.trim() === "" ? NaN : Number(f.openingBalance);
  return name.length >= 1 && name.length <= 80 && Number.isFinite(bal) && (f.kind === "platform" || f.openingDate !== "");
}

export function accountUpdatePayload(f: AccountForm) {
  return { name: f.name.trim(), opening_balance: Number(f.openingBalance), opening_date: f.openingDate || null };
}

/** Platform balances come from sales/payouts, so only the name is editable (060 also locks the opening fields). */
export function accountUpdatePayloadFor(kind: MoneyAccountKind, f: AccountForm) {
  return kind === "platform" ? { name: f.name.trim() } : accountUpdatePayload(f);
}

export function accountInsertPayload(f: AccountForm, userId: string) {
  return { ...accountUpdatePayload(f), kind: f.kind, created_by: userId };
}
