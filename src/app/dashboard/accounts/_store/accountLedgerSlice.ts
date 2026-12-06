import { createAsyncThunk, createSlice } from "@reduxjs/toolkit";
import { createTenantClient } from "@/lib/supabase/client";
import { DEFAULT_PAGE_SIZE } from "@/lib/utils/pagedQuery";
import type { AccountLedger } from "@/types";
import { LEDGER_LOAD_ERROR } from "../_lib/accountErrors";
import { DEFAULT_LEDGER_FILTERS, ledgerFilterParams, type LedgerFilters } from "../_lib/ledgerFilters";
import { parseLedger } from "../_lib/ledgerRows";

interface Arg {
  accountId: string;
  currency: string;
  page: number;
  pageSize: number;
  filters: LedgerFilters;
}

interface AccountLedgerState {
  accountId: string | null;
  ledger: AccountLedger | null;
  page: number;
  pageSize: number;
  filters: LedgerFilters;
  loaded: boolean;
  isFetching: boolean;
  error: string | null;
  /** requestId of the latest pending fetch; fulfilled/rejected from any other request are ignored. */
  requestId: string | null;
}

const initialState: AccountLedgerState = {
  accountId: null,
  ledger: null,
  page: 1,
  pageSize: DEFAULT_PAGE_SIZE,
  filters: DEFAULT_LEDGER_FILTERS,
  loaded: false,
  isFetching: false,
  error: null,
  requestId: null,
};

/** One page of get_account_ledger (060); running balance is computed server-side so it is right on every page. */
export const fetchAccountLedger = createAsyncThunk("accountLedger/fetch", async (arg: Arg) => {
  const supabase = await createTenantClient();
  const { from, to } = ledgerFilterParams(arg.filters);
  const { data, error } = await supabase.rpc("get_account_ledger", {
    p_account_id: arg.accountId,
    p_currency: arg.currency,
    p_from: from,
    p_to: to,
    p_offset: (arg.page - 1) * arg.pageSize,
    p_limit: arg.pageSize,
  });
  if (error) throw new Error(LEDGER_LOAD_ERROR);
  try {
    return parseLedger(data);
  } catch {
    throw new Error(LEDGER_LOAD_ERROR);
  }
});

export const accountLedgerSlice = createSlice({
  name: "accountLedger",
  initialState,
  reducers: {},
  extraReducers: (builder) => {
    builder
      .addCase(fetchAccountLedger.pending, (state, action) => {
        if (state.accountId !== action.meta.arg.accountId) {
          state.ledger = null;
          state.loaded = false;
        }
        state.accountId = action.meta.arg.accountId;
        state.requestId = action.meta.requestId;
        state.isFetching = true;
        state.error = null;
      })
      .addCase(fetchAccountLedger.fulfilled, (state, action) => {
        if (action.meta.requestId !== state.requestId) return;
        state.accountId = action.meta.arg.accountId;
        state.ledger = action.payload;
        state.page = action.meta.arg.page;
        state.pageSize = action.meta.arg.pageSize;
        state.filters = action.meta.arg.filters;
        state.loaded = true;
        state.isFetching = false;
      })
      .addCase(fetchAccountLedger.rejected, (state, action) => {
        if (action.meta.requestId !== state.requestId) return;
        state.isFetching = false;
        state.error = LEDGER_LOAD_ERROR;
      });
  },
});
