import Link from "next/link";
import { Badge } from "@/components/ui/Badge";
import { formatCurrency } from "@/lib/utils/currency";
import { KIND_LABELS } from "@/lib/utils/moneyAccounts";
import type { AccountBalance, Currency, MoneyAccount } from "@/types";
import { balanceCaption, isBalanceWarning } from "../_lib/balanceDisplay";

export function AccountCard({ account, balance, currency }: { account: MoneyAccount; balance?: AccountBalance; currency: Currency }) {
  const value = balance?.balance;
  return (
    <Link
      href={`/dashboard/accounts/${account.id}`}
      className="block rounded-[var(--radius-card)] border border-[var(--color-border)] bg-[var(--color-surface)] p-4 shadow-[var(--shadow-card)] transition-colors hover:border-[var(--color-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]"
    >
      <div className="flex items-start justify-between gap-2">
        <p className="text-base font-semibold text-(--color-text-strong)">{account.name}</p>
        <Badge label={account.archived ? "Archived" : KIND_LABELS[account.kind]} variant={account.archived ? "warning" : "default"} />
      </div>
      <p className="mt-3 text-xs text-(--color-text-faint)">{balanceCaption(account.kind)}</p>
      <p className={`text-2xl font-bold tabular-nums ${value !== undefined && isBalanceWarning(account.kind, value) ? "text-[var(--color-danger)]" : "text-(--color-text-strong)"}`}>
        {value === undefined ? "—" : formatCurrency(value, currency)}
      </p>
    </Link>
  );
}
