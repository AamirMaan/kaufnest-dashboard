import { createAsyncThunk, createSlice, type PayloadAction } from "@reduxjs/toolkit";
import { createTenantClient } from "@/lib/supabase/client";
import { fetchAllRowsOrThrow } from "@/lib/utils/fetchAllRows";
import { parseBalances } from "@/lib/utils/moneyAccounts";
import type { AccountBalance, AccountBalancesResult, MoneyAccount } from "@/types";
import type { RootState } from "@/store/store";

export const MONEY_ACCOUNTS_LOAD_ERROR = "Could not load accounts.";
export const BALANCES_LOAD_ERROR = "Could not load account balances.";
/** Safety cap for fetchAllRowsOrThrow — accounts are user-created, a handful per tenant. */
export const MONEY_ACCOUNTS_CAP = 500;

interface MoneyAccountsState {
  items: MoneyAccount[];
  balances: Record<string, AccountBalance>;
  unassigned: { expenses: number; purchases: number; payouts: number };
  loaded: boolean;
  balancesLoaded: boolean;
  isFetching: boolean;
  /** Accounts list fetch only — balances have their own error. */
  error: string | null;
  balancesError: string | null;
}

const initialState: MoneyAccountsState = {
  items: [],
  balances: {},
  unassigned: { expenses: 0, purchases: 0, payouts: 0 },
  loaded: false,
  balancesLoaded: false,
  isFetching: false,
  error: null,
  balancesError: null,
};

export const fetchMoneyAccounts = createAsyncThunk("moneyAccounts/fetch", async () => {
  const supabase = await createTenantClient();
  try {
    return await fetchAllRowsOrThrow<MoneyAccount>(async (from, to) => {
      const { data, error, count } = await supabase
        .from("money_accounts")
        .select("*", { count: "exact" })
        .order("name")
        .range(from, to);
      return { data: data as MoneyAccount[] | null, error, count };
    }, MONEY_ACCOUNTS_CAP);
  } catch {
    throw new Error(MONEY_ACCOUNTS_LOAD_ERROR);
  }
}, {
  // Several consumers mount useMoneyAccounts at once; one fetch is enough.
  condition: (_, { getState }) => {
    const s = (getState() as RootState).moneyAccounts;
    return !s.isFetching;
  },
});

export const fetchAccountBalances = createAsyncThunk(
  "moneyAccounts/fetchBalances",
  async (currency: string): Promise<AccountBalancesResult> => {
    const supabase = await createTenantClient();
    const { data, error } = await supabase.rpc("get_account_balances", { p_currency: currency });
    // NULL = no 'accounts' access; never forward the raw Postgres error.
    if (error || data === null) throw new Error(BALANCES_LOAD_ERROR);
    return parseBalances(data);
  },
);

export const moneyAccountsSlice = createSlice({
  name: "moneyAccounts",
  initialState,
  reducers: {
    accountSaved(state, action: PayloadAction<MoneyAccount>) {
      const i = state.items.findIndex((a) => a.id === action.payload.id);
      if (i >= 0) state.items[i] = action.payload;
      else state.items.push(action.payload);
    },
  },
  extraReducers: (builder) => {
    builder
      .addCase(fetchMoneyAccounts.pending, (state) => {
        state.isFetching = true;
        state.error = null;
      })
      .addCase(fetchMoneyAccounts.fulfilled, (state, action) => {
        state.items = action.payload;
        state.loaded = true;
        state.isFetching = false;
      })
      .addCase(fetchMoneyAccounts.rejected, (state) => {
        state.isFetching = false;
        state.error = MONEY_ACCOUNTS_LOAD_ERROR;
      })
      .addCase(fetchAccountBalances.pending, (state) => {
        state.balancesError = null;
      })
      .addCase(fetchAccountBalances.fulfilled, (state, action) => {
        state.balances = Object.fromEntries(action.payload.accounts.map((b) => [b.account_id, b]));
        state.unassigned = {
          expenses: action.payload.unassigned_expenses,
          purchases: action.payload.unassigned_purchases,
          payouts: action.payload.unassigned_payouts,
        };
        state.balancesLoaded = true;
      })
      .addCase(fetchAccountBalances.rejected, (state) => {
        state.balancesError = BALANCES_LOAD_ERROR;
      });
  },
});

export const { accountSaved } = moneyAccountsSlice.actions;
