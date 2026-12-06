import type { MoneyAccount, MoneyAccountKind } from "@/types";
import { KIND_ORDER, sortAccounts } from "@/lib/utils/moneyAccounts";

export const GROUP_LABELS: Record<MoneyAccountKind, string> = {
  bank: "Banks", credit_card: "Cards", platform: "Platforms", partner: "Partners",
};

const CAPTIONS: Record<MoneyAccountKind, string> = {
  bank: "Balance", platform: "Still on platform", credit_card: "Owed", partner: "Net contributed",
};

export const balanceCaption = (kind: MoneyAccountKind) => CAPTIONS[kind];

export function isBalanceWarning(kind: MoneyAccountKind, balance: number): boolean {
  return (kind === "bank" || kind === "platform") && balance < 0;
}

export function groupAccounts(accounts: MoneyAccount[], opts: { includeArchived: boolean }) {
  const visible = sortAccounts(accounts.filter((a) => opts.includeArchived || !a.archived));
  return KIND_ORDER.map((kind) => ({ kind, label: GROUP_LABELS[kind], accounts: visible.filter((a) => a.kind === kind) }))
    .filter((g) => g.accounts.length > 0);
}
