"use client";

import { useCallback, useEffect } from "react";
import { useAppDispatch, useAppSelector } from "@/store/hooks";
import { useAccess } from "@/store/useAccess";
import { fetchMoneyAccounts } from "@/store/slices/moneyAccountsSlice";

/** Loads the tenant's money accounts once (if the user may see them). */
export function useMoneyAccounts() {
  const dispatch = useAppDispatch();
  const { can } = useAccess();
  const canSee = can("accounts", 1);
  const { items, loaded, isFetching, error } = useAppSelector((s) => s.moneyAccounts);

  // `error` is the accounts-list fetch only (balances keep `balancesError`).
  useEffect(() => {
    if (canSee && !loaded && !isFetching && !error) dispatch(fetchMoneyAccounts());
  }, [canSee, loaded, isFetching, error, dispatch]);

  const nameOf = useCallback(
    (id: string | null | undefined) => (id ? items.find((a) => a.id === id)?.name ?? "—" : "Unassigned"),
    [items],
  );

  return { accounts: items, loaded, canSee, nameOf };
}
