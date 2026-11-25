import { DEFAULT_LEDGER_FILTERS } from "../_lib/ledgerFilters";
import { LEDGER_LOAD_ERROR } from "../_lib/accountErrors";
import { accountLedgerSlice, fetchAccountLedger } from "./accountLedgerSlice";

const { reducer } = accountLedgerSlice;
const init = () => reducer(undefined, { type: "@@INIT" });
const LEDGER = { opening: 0, closing: 10, money_in: 10, money_out: 0, total: 1, rows: [] };
const arg = (accountId: string) => ({ accountId, currency: "EUR", page: 1, pageSize: 50, filters: DEFAULT_LEDGER_FILTERS });

describe("accountLedgerSlice", () => {
  it("clears the previous account's ledger when a different account starts loading", () => {
    const loaded = reducer(init(), { type: fetchAccountLedger.fulfilled.type, payload: LEDGER, meta: { arg: arg("a1") } });
    const s = reducer(loaded, { type: fetchAccountLedger.pending.type, meta: { arg: arg("a2") } });
    expect(s.ledger).toBeNull();
    expect(s.accountId).toBe("a2");
    expect(s.isFetching).toBe(true);
  });
  it("keeps the ledger while paging the same account", () => {
    const loaded = reducer(init(), { type: fetchAccountLedger.fulfilled.type, payload: LEDGER, meta: { arg: arg("a1") } });
    const s = reducer(loaded, { type: fetchAccountLedger.pending.type, meta: { arg: { ...arg("a1"), page: 2 } } });
    expect(s.ledger).toEqual(LEDGER);
  });
  it("stores page, filters and ledger on success; fixed message on failure", () => {
    const ok = reducer(init(), { type: fetchAccountLedger.fulfilled.type, payload: LEDGER, meta: { arg: { ...arg("a1"), page: 3 } } });
    expect(ok).toMatchObject({ accountId: "a1", ledger: LEDGER, page: 3, loaded: true, isFetching: false });
    const bad = reducer(ok, { type: fetchAccountLedger.rejected.type, error: { message: "pg" }, meta: { arg: arg("a1") } });
    expect(bad.error).toBe(LEDGER_LOAD_ERROR);
  });
});
