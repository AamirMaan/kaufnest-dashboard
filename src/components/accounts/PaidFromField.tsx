"use client";

import { Field, Select } from "@/components/ui/FormFields";
import { paidFromOptions } from "@/lib/utils/moneyAccounts";
import { useMoneyAccounts } from "./useMoneyAccounts";

interface Props {
  value: string;
  onChange: (id: string) => void;
  /** Purchases: stock is never bought with a platform balance. */
  excludePlatform?: boolean;
  /** The record's saved account — kept in the list even if archived since. */
  currentId?: string | null;
}

/** "Paid from" Select. Hidden for users without Accounts: View — they can't read money_accounts. */
export function PaidFromField({ value, onChange, excludePlatform, currentId }: Props) {
  const { accounts, canSee } = useMoneyAccounts();
  if (!canSee) return null;
  const options = paidFromOptions(accounts, { excludePlatform, currentId });
  return (
    <Field label="Paid from">
      <Select value={value} onChange={(e) => onChange(e.target.value)} aria-label="Paid from">
        <option value="">Unassigned</option>
        {options.map((o) => (
          <option key={o.value} value={o.value}>{o.label}</option>
        ))}
      </Select>
    </Field>
  );
}
