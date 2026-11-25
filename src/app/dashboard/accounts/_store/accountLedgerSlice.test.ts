import { DEFAULT_LEDGER_FILTERS } from "../_lib/ledgerFilters";
import { LEDGER_LOAD_ERROR } from "../_lib/accountErrors";
import { accountLedgerSlice, fetchAccountLedger } from "./accountLedgerSlice";

const { reducer } = accountLedgerSlice;
const init = () => reducer(undefined, { type: "@@INIT" });
const LEDGER = { opening: 0, closing: 10, money_in: 10, money_out: 0, total: 1, rows: [] };
const arg = (accountId: string, page = 1) => ({
  accountId,
  currency: "EUR",
  page,
  pageSize: 50,
  filters: DEFAULT_LEDGER_FILTERS,
});
const meta = (accountId: string, requestId: string, page = 1) => ({ arg: arg(accountId, page), requestId });
const pending = (state: ReturnType<typeof init>, accountId: string, requestId: string, page = 1) =>
  reducer(state, { type: fetchAccountLedger.pending.type, meta: meta(accountId, requestId, page) });
const fulfilled = (state: ReturnType<typeof init>, accountId: string, requestId: string, page = 1) =>
  reducer(state, { type: fetchAccountLedger.fulfilled.type, payload: LEDGER, meta: meta(accountId, requestId, page) });

describe("accountLedgerSlice", () => {
  it("clears the previous account's ledger when a different account starts loading", () => {
    const loaded = fulfilled(pending(init(), "a1", "r1"), "a1", "r1");
    const s = pending(loaded, "a2", "r2");
    expect(s.ledger).toBeNull();
    expect(s.accountId).toBe("a2");
    expect(s.isFetching).toBe(true);
  });
  it("keeps the ledger while paging the same account", () => {
    const loaded = fulfilled(pending(init(), "a1", "r1"), "a1", "r1");
    const s = pending(loaded, "a1", "r2", 2);
    expect(s.ledger).toEqual(LEDGER);
  });
  it("stores page, filters and ledger on success; fixed message on failure", () => {
    const ok = fulfilled(pending(init(), "a1", "r1", 3), "a1", "r1", 3);
    expect(ok).toMatchObject({ accountId: "a1", ledger: LEDGER, page: 3, loaded: true, isFetching: false });
    const bad = reducer(
      pending(ok, "a1", "r2"),
      { type: fetchAccountLedger.rejected.type, error: { message: "pg" }, meta: meta("a1", "r2") },
    );
    expect(bad.error).toBe(LEDGER_LOAD_ERROR);
  });
  it("ignores a stale fulfilled from an earlier request", () => {
    const s = pending(pending(init(), "a1", "r1"), "a2", "r2");
    const stale = fulfilled(s, "a1", "r1");
    expect(stale.ledger).toBeNull();
    expect(stale.accountId).toBe("a2");
    expect(stale.isFetching).toBe(true);
  });
  it("ignores a stale rejected from an earlier request", () => {
    const s = pending(pending(init(), "a1", "r1"), "a2", "r2");
    const stale = reducer(s, { type: fetchAccountLedger.rejected.type, error: { message: "pg" }, meta: meta("a1", "r1") });
    expect(stale.error).toBeNull();
    expect(stale.accountId).toBe("a2");
    expect(stale.isFetching).toBe(true);
  });
});
