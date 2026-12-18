"use client";

import { Field, Select } from "@/components/ui/FormFields";
import { shippingPaidFromOptions } from "@/lib/utils/moneyAccounts";
import { useAccess } from "@/store/useAccess";
import { useMoneyAccounts } from "./useMoneyAccounts";

interface Props {
  date: string;
  value: string;
  onChange: (id: string) => void;
  /** The order's saved account — kept in the list even if archived since. */
  currentId?: string | null;
}

/**
 * "Shipping paid from" on an order (062): the bank, card or partner that paid the label.
 * Empty = paid through the platform (taken from the eBay/Amazon balance). Hidden without
 * Accounts: View; read-only with View — setting it needs Accounts: Edit, which the DB enforces too.
 */
export function ShippingPaidFromField({ date, value, onChange, currentId }: Props) {
  const { accounts, canSee } = useMoneyAccounts();
  const { can } = useAccess();
  if (!canSee) return null;
  const options = shippingPaidFromOptions(accounts, { date, currentId });
  if (options.length === 0 && !value) return null;
  return (
    <Field label="Shipping paid from">
      <Select value={value} onChange={(e) => onChange(e.target.value)} aria-label="Shipping paid from" disabled={!can("accounts", 2)}>
        <option value="">Through the platform (eBay/Amazon)</option>
        {options.map((o) => (
          <option key={o.value} value={o.value}>{o.label}</option>
        ))}
      </Select>
      <p className="mt-1 text-xs text-(--color-text-muted)">
        Pick the card or bank you bought the label with. The shipping cost then shows on that account instead of the platform balance.
      </p>
    </Field>
  );
}
