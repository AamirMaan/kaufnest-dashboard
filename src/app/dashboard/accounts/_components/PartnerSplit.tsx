import { formatCurrency } from "@/lib/utils/currency";
import type { AccountBalance, Currency, MoneyAccount } from "@/types";

/** Direct contributions vs. costs paid personally, plus every partner's net side by side. */
export function PartnerSplit({ account, partners, balances, currency }: {
  account: MoneyAccount; partners: MoneyAccount[]; balances: Record<string, AccountBalance>; currency: Currency;
}) {
  const b = balances[account.id];
  // Movements only: a credit note paid personally is a negative paid_from,
  // not money taken out.
  const paidIn = b?.contributed ?? 0;
  const paidPersonally = b?.paid_from ?? 0;
  const takenOut = b?.withdrawn ?? 0;
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <div className="rounded-[var(--radius-card)] border border-[var(--color-border)] bg-[var(--color-surface)] p-4 space-y-1">
        <h3 className="text-base font-semibold text-(--color-text-strong)">What {account.name} put in</h3>
        <p className="text-sm text-(--color-text-base)">Money paid in: <span className="tabular-nums font-semibold">{formatCurrency(paidIn, currency)}</span></p>
        <p className="text-sm text-(--color-text-base)">Costs paid personally: <span className="tabular-nums font-semibold">{formatCurrency(paidPersonally, currency)}</span></p>
        <p className="text-sm text-(--color-text-base)">Taken out: <span className="tabular-nums font-semibold">{formatCurrency(takenOut, currency)}</span></p>
      </div>
      <div className="rounded-[var(--radius-card)] border border-[var(--color-border)] bg-[var(--color-surface)] p-4 space-y-1">
        <h3 className="text-base font-semibold text-(--color-text-strong)">All partners (net contributed)</h3>
        {partners.map((p) => (
          <p key={p.id} className="flex justify-between text-sm text-(--color-text-base)">
            <span>{p.name}</span>
            <span className="tabular-nums font-semibold">{formatCurrency(balances[p.id]?.balance ?? 0, currency)}</span>
          </p>
        ))}
      </div>
    </div>
  );
}
