"use client";

import { Field, Select } from "@/components/ui/FormFields";
import { paidIntoOptions, takesPaidInto } from "@/lib/utils/moneyAccounts";
import { useAccess } from "@/store/useAccess";
import { useMoneyAccounts } from "./useMoneyAccounts";

interface Props {
  platform: string;
  date: string;
  value: string;
  onChange: (id: string) => void;
  /** The sale's saved bank — kept in the list even if archived since. */
  currentId?: string | null;
}

/**
 * "Paid into" bank for a direct sale (061). Only for platforms other than eBay/Amazon,
 * whose money reaches a bank via payouts. Hidden without Accounts: View; read-only with
 * View — setting it needs Accounts: Edit, which the DB enforces too.
 */
export function PaidIntoField({ platform, date, value, onChange, currentId }: Props) {
  const { accounts, canSee } = useMoneyAccounts();
  const { can } = useAccess();
  if (!canSee || !takesPaidInto(platform)) return null;
  const options = paidIntoOptions(accounts, { date, currentId });
  if (options.length === 0 && !value) return null;
  return (
    <Field label="Paid into">
      <Select value={value} onChange={(e) => onChange(e.target.value)} aria-label="Paid into" disabled={!can("accounts", 2)}>
        <option value="">Not paid into a bank</option>
        {options.map((o) => (
          <option key={o.value} value={o.value}>{o.label}</option>
        ))}
      </Select>
      <p className="mt-1 text-xs text-(--color-text-muted)">For a buyer who paid you directly. The amount counts in this bank&apos;s balance.</p>
    </Field>
  );
}
