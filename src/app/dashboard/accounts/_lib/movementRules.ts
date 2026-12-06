import type { MoneyAccount, MoneyAccountKind, MoneyMovementType } from "@/types";
import { sortAccounts } from "@/lib/utils/moneyAccounts";

/** Mirrors money_direction_ok() in 060 — the trigger is the enforcement. */
export const MOVEMENT_RULES: Record<MoneyMovementType, { from: MoneyAccountKind[]; to: MoneyAccountKind[] }> = {
  card_payment: { from: ["bank"], to: ["credit_card"] },
  contribution: { from: ["partner"], to: ["bank", "credit_card"] },
  withdrawal: { from: ["bank"], to: ["partner"] },
  transfer: { from: ["bank"], to: ["bank"] },
};

export const MOVEMENT_LABELS: Record<MoneyMovementType, string> = {
  card_payment: "Card payment",
  contribution: "Partner contribution",
  withdrawal: "Partner withdrawal",
  transfer: "Bank transfer",
};

export const MOVEMENT_TYPES = Object.keys(MOVEMENT_RULES) as MoneyMovementType[];

export function isValidDirection(type: MoneyMovementType, from: MoneyAccountKind, to: MoneyAccountKind): boolean {
  const r = MOVEMENT_RULES[type];
  return r.from.includes(from) && r.to.includes(to);
}

export function accountsFor(side: "from" | "to", type: MoneyMovementType, accounts: MoneyAccount[]): MoneyAccount[] {
  const kinds = MOVEMENT_RULES[type][side];
  return sortAccounts(accounts.filter((a) => !a.archived && kinds.includes(a.kind)));
}

export interface MovementForm {
  type: MoneyMovementType;
  fromId: string;
  toId: string;
  amount: string;
  date: string;
  notes: string;
}

const parsed = (s: string) => (s.trim() === "" ? NaN : Number(s));

export function isMovementFormValid(f: MovementForm, accounts: MoneyAccount[]): boolean {
  const from = accounts.find((a) => a.id === f.fromId);
  const to = accounts.find((a) => a.id === f.toId);
  const amount = parsed(f.amount);
  return (
    !!from && !!to && from.id !== to.id && !from.archived && !to.archived &&
    isValidDirection(f.type, from.kind, to.kind) &&
    Number.isFinite(amount) && amount > 0 && f.date !== ""
  );
}

export function movementInsertPayload(f: MovementForm, accounts: MoneyAccount[], userId: string) {
  if (!isMovementFormValid(f, accounts)) throw new Error("Invalid movement form");
  return {
    type: f.type,
    from_account_id: f.fromId,
    to_account_id: f.toId,
    amount: Number(f.amount),
    date: f.date,
    notes: f.notes.trim() || null,
    created_by: userId,
  };
}
