import type { MoneyAccount } from "@/types";
import {
  moneyAccountsSlice, fetchMoneyAccounts, fetchAccountBalances, accountSaved,
  MONEY_ACCOUNTS_LOAD_ERROR, BALANCES_LOAD_ERROR,
} from "./moneyAccountsSlice";

const { reducer } = moneyAccountsSlice;
const init = () => reducer(undefined, { type: "@@INIT" });
const bank: MoneyAccount = {
  id: "b1", name: "Sparkasse", kind: "bank", platform: null, opening_balance: 100, opening_date: "2026-11-01",
  archived: false, created_by: null, created_at: "2026-11-01T00:00:00Z",
};

describe("moneyAccountsSlice", () => {
  it("starts empty", () => {
    expect(init()).toEqual({
      items: [], balances: {}, unassigned: { expenses: 0, purchases: 0, payouts: 0 },
      loaded: false, balancesLoaded: false, isFetching: false, error: null, balancesError: null,
    });
  });

  it("stores fetched accounts", () => {
    const s = reducer(init(), { type: fetchMoneyAccounts.fulfilled.type, payload: [bank] });
    expect(s.items).toEqual([bank]);
    expect(s.loaded).toBe(true);
  });

  it("indexes balances by account and stores unassigned counts", () => {
    const s = reducer(init(), {
      type: fetchAccountBalances.fulfilled.type,
      payload: {
        accounts: [{ account_id: "b1", balance: 50, money_in: 0, money_out: 50, paid_from: 50, contributed: 0, withdrawn: 0 }],
        unassigned_expenses: 3, unassigned_purchases: 1, unassigned_payouts: 2,
      },
    });
    expect(s.balances.b1.balance).toBe(50);
    expect(s.unassigned).toEqual({ expenses: 3, purchases: 1, payouts: 2 });
    expect(s.balancesLoaded).toBe(true);
  });

  it("shows fixed messages on failure", () => {
    expect(reducer(init(), { type: fetchMoneyAccounts.rejected.type, error: { message: "pg boom" } }).error)
      .toBe(MONEY_ACCOUNTS_LOAD_ERROR);
    const bal = reducer(init(), { type: fetchAccountBalances.rejected.type, error: { message: "pg boom" } });
    expect(bal.balancesError).toBe(BALANCES_LOAD_ERROR);
    expect(bal.error).toBeNull();
  });

  it("keeps the accounts and balances errors independent", () => {
    const failed = reducer(init(), { type: fetchAccountBalances.rejected.type, error: { message: "x" } });
    const refetch = reducer(failed, { type: fetchMoneyAccounts.pending.type });
    expect(refetch.balancesError).toBe(BALANCES_LOAD_ERROR);
    expect(reducer(refetch, { type: fetchAccountBalances.pending.type }).balancesError).toBeNull();
  });

  it("skips fetchMoneyAccounts while one is in flight", async () => {
    const dispatch = jest.fn();
    const getState = () => ({ moneyAccounts: { ...init(), isFetching: true } });
    await fetchMoneyAccounts()(dispatch, getState, undefined);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("accountSaved inserts or replaces by id", () => {
    const one = reducer(init(), accountSaved(bank));
    const two = reducer(one, accountSaved({ ...bank, name: "Sparkasse Giro" }));
    expect(two.items).toHaveLength(1);
    expect(two.items[0].name).toBe("Sparkasse Giro");
  });
});
