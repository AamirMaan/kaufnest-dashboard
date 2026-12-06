"use client";

import { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { useAppDispatch, useAppSelector } from "@/store/hooks";
import { useAccess } from "@/store/useAccess";
import { accountSaved, fetchAccountBalances, fetchMoneyAccounts } from "@/store/slices/moneyAccountsSlice";
import { PageHeader } from "@/components/layout/PageHeader";
import { Button } from "@/components/ui/Button";
import { AccountCard } from "./_components/AccountCard";
import { AccountFormModal } from "./_components/AccountFormModal";
import { RecordMovementModal } from "./_components/RecordMovementModal";
import { AssignPayoutBankBanner } from "./_components/AssignPayoutBankBanner";
import { groupAccounts } from "./_lib/balanceDisplay";

export default function AccountsPage() {
  const dispatch = useAppDispatch();
  const { items, balances, unassigned, loaded, error, balancesError } = useAppSelector((s) => s.moneyAccounts);
  const loadError = error ?? balancesError;
  const currency = useAppSelector((s) => s.companyProfile.profile?.currency) ?? "EUR";
  const { can } = useAccess();
  const canCreate = can("accounts", 2);
  const [showArchived, setShowArchived] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [movementOpen, setMovementOpen] = useState(false);

  function refresh() {
    dispatch(fetchMoneyAccounts());
    dispatch(fetchAccountBalances(currency));
  }

  useEffect(() => {
    dispatch(fetchMoneyAccounts());
    dispatch(fetchAccountBalances(currency));
  }, [dispatch, currency]);

  const groups = groupAccounts(items, { includeArchived: showArchived });
  const banks = items.filter((a) => a.kind === "bank" && !a.archived);
  const hasArchived = items.some((a) => a.archived);
  const onlyPlatforms = loaded && items.every((a) => a.kind === "platform");

  return (
    <div className="space-y-6">
      <PageHeader
        title="Accounts"
        description="Where your money is: banks, cards, eBay/Amazon and partners"
        action={
          canCreate ? (
            <div className="flex gap-2">
              <Button variant="secondary" onClick={() => setMovementOpen(true)}>Record movement</Button>
              <Button onClick={() => setAddOpen(true)}>+ Add account</Button>
            </div>
          ) : undefined
        }
      />

      {loadError && (
        <div className="flex items-center justify-between gap-3 rounded-(--radius-card) border border-(--color-border) bg-(--color-surface) p-4">
          <p className="text-sm text-(--color-text-muted)">{loadError}</p>
          <Button variant="secondary" onClick={refresh}><RefreshCw size={15} aria-hidden /> Retry</Button>
        </div>
      )}

      {canCreate && can("payouts", 2) && unassigned.payouts > 0 && (
        <AssignPayoutBankBanner count={unassigned.payouts} banks={banks} currency={currency} onAssigned={refresh} />
      )}

      {(unassigned.expenses > 0 || unassigned.purchases > 0) && (
        <p className="text-sm text-(--color-text-muted)">
          {unassigned.expenses} expenses and {unassigned.purchases} purchases have no “Paid from” account yet and aren’t in
          any balance. Set it when you edit them.
        </p>
      )}

      {!loaded && !error ? (
        <p className="text-sm text-(--color-text-muted)">Loading accounts…</p>
      ) : (
        groups.map((g) => (
          <section key={g.kind} className="space-y-3">
            <h2 className="text-base font-semibold text-(--color-text-strong)">{g.label}</h2>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {g.accounts.map((a) => <AccountCard key={a.id} account={a} balance={balances[a.id]} currency={currency} />)}
            </div>
          </section>
        ))
      )}

      {onlyPlatforms && (
        <p className="text-sm text-(--color-text-muted)">
          Add your bank, credit card and each partner to start tracking where your money goes.
        </p>
      )}

      {hasArchived && (
        <Button variant="ghost" onClick={() => setShowArchived((v) => !v)}>
          {showArchived ? "Hide archived accounts" : "Show archived accounts"}
        </Button>
      )}

      {addOpen && (
        <AccountFormModal
          onClose={() => setAddOpen(false)}
          onSaved={(a) => { dispatch(accountSaved(a)); setAddOpen(false); dispatch(fetchAccountBalances(currency)); }}
        />
      )}
      {movementOpen && (
        <RecordMovementModal
          currency={currency}
          onClose={() => setMovementOpen(false)}
          onSaved={() => { setMovementOpen(false); dispatch(fetchAccountBalances(currency)); }}
        />
      )}
    </div>
  );
}
