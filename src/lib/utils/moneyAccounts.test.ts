import type { MoneyAccount } from "@/types";
import { keepPaidInto, paidFromOptions, paidIntoOptions, pickDefaultPaidFrom, parseBalances, readLastPaidFrom, rememberPaidFrom, shippingPaidFromOptions, takesPaidInto } from "./moneyAccounts";

const acct = (id: string, name: string, kind: MoneyAccount["kind"], archived = false): MoneyAccount => ({
  id, name, kind, archived, platform: kind === "platform" ? "ebay" : null,
  opening_balance: 0, opening_date: null, created_by: null, created_at: "2026-11-01T00:00:00Z",
});
const ACCOUNTS = [
  acct("p1", "Aamir", "partner"), acct("c1", "Visa", "credit_card"), acct("b1", "Sparkasse", "bank"),
  acct("e1", "eBay", "platform"), acct("old", "Old bank", "bank", true),
];

describe("paidFromOptions", () => {
  it("orders by kind then name and hides archived accounts", () => {
    expect(paidFromOptions(ACCOUNTS, {}).map((o) => o.value)).toEqual(["b1", "c1", "e1", "p1"]);
  });
  it("labels with the kind", () => {
    expect(paidFromOptions(ACCOUNTS, {})[1].label).toBe("Visa · Credit card");
  });
  it("can exclude platform accounts", () => {
    expect(paidFromOptions(ACCOUNTS, { excludePlatform: true }).map((o) => o.value)).toEqual(["b1", "c1", "p1"]);
  });
  it("keeps the current archived account so an edit still shows it", () => {
    expect(paidFromOptions(ACCOUNTS, { currentId: "old" }).map((o) => o.value)).toContain("old");
  });
});

describe("pickDefaultPaidFrom", () => {
  it("uses the last-used account when it is still selectable", () => {
    expect(pickDefaultPaidFrom("c1", ACCOUNTS, {})).toBe("c1");
  });
  it("falls back to unassigned for an archived, unknown or excluded last-used id", () => {
    expect(pickDefaultPaidFrom("old", ACCOUNTS, {})).toBe("");
    expect(pickDefaultPaidFrom("nope", ACCOUNTS, {})).toBe("");
    expect(pickDefaultPaidFrom("e1", ACCOUNTS, { excludePlatform: true })).toBe("");
    expect(pickDefaultPaidFrom(null, ACCOUNTS, {})).toBe("");
  });
});

describe("parseBalances", () => {
  it("coerces numeric strings and defaults missing counts", () => {
    expect(parseBalances({ accounts: [{ account_id: "b1", balance: "12.50", money_in: 20, money_out: "7.5", paid_from: null }] }))
      .toEqual({
        accounts: [{ account_id: "b1", balance: 12.5, money_in: 20, money_out: 7.5, paid_from: 0, contributed: 0, withdrawn: 0 }],
        unassigned_expenses: 0, unassigned_purchases: 0, unassigned_payouts: 0,
      });
  });
  it("coerces partner contributed/withdrawn", () => {
    const r = parseBalances({ accounts: [{ account_id: "p1", balance: 265, money_in: 100, money_out: 365, paid_from: "-40", contributed: "325", withdrawn: "abc" }] });
    expect(r.accounts[0]).toMatchObject({ paid_from: -40, contributed: 325, withdrawn: 0 });
  });
  it("returns an empty result for null", () => {
    expect(parseBalances(null).accounts).toEqual([]);
  });
});

describe("rememberPaidFrom", () => {
  const g = globalThis as { window?: unknown };
  let saved: unknown;
  beforeEach(() => {
    saved = g.window;
    const store = new Map<string, string>();
    g.window = {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => void store.set(k, v),
        removeItem: (k: string) => void store.delete(k),
      },
    };
  });
  afterEach(() => {
    if (saved === undefined) delete g.window;
    else g.window = saved;
  });

  it("stores the id and clears it when set back to Unassigned", () => {
    rememberPaidFrom("expenses", "acc-1");
    expect(readLastPaidFrom("expenses")).toBe("acc-1");
    rememberPaidFrom("expenses", "");
    expect(readLastPaidFrom("expenses")).toBeNull();
  });
});

describe("takesPaidInto", () => {
  it("is false for eBay and Amazon, whose money reaches a bank via payouts", () => {
    expect(takesPaidInto("ebay")).toBe(false);
    expect(takesPaidInto("amazon")).toBe(false);
  });
  it("is true for direct and other platforms", () => {
    expect(takesPaidInto("other")).toBe(true);
    expect(takesPaidInto("etsy")).toBe(true);
  });
});

describe("paidIntoOptions", () => {
  const banks = [
    acct("b1", "Sparkasse", "bank"),
    { ...acct("n26", "N26", "bank"), opening_date: "2026-05-20" },
    acct("old", "Old bank", "bank", true),
    acct("c1", "Visa", "credit_card"),
  ];
  it("lists only active banks, by name", () => {
    expect(paidIntoOptions(banks, { date: "" }).map((o) => o.value)).toEqual(["n26", "b1"]);
  });
  it("drops banks whose opening date is after the sale date", () => {
    expect(paidIntoOptions(banks, { date: "2026-05-19" }).map((o) => o.value)).toEqual(["b1"]);
    expect(paidIntoOptions(banks, { date: "2026-05-20" }).map((o) => o.value)).toEqual(["n26", "b1"]);
  });
  it("keeps the sale's current bank even if archived since", () => {
    expect(paidIntoOptions(banks, { date: "2026-06-01", currentId: "old" }).map((o) => o.value)).toContain("old");
  });
});

describe("shippingPaidFromOptions", () => {
  const accounts = [
    ...ACCOUNTS,
    { ...acct("n26", "N26", "bank"), opening_date: "2026-05-20" },
  ];
  it("lists active banks, cards and partners — never a platform (empty already means the platform)", () => {
    expect(shippingPaidFromOptions(accounts, { date: "" }).map((o) => o.value)).toEqual(["n26", "b1", "c1", "p1"]);
  });
  it("labels each with its kind", () => {
    expect(shippingPaidFromOptions(accounts, { date: "" }).find((o) => o.value === "c1")?.label).toBe("Visa · Credit card");
  });
  it("drops accounts whose opening date is after the order date", () => {
    expect(shippingPaidFromOptions(accounts, { date: "2026-05-19" }).map((o) => o.value)).not.toContain("n26");
    expect(shippingPaidFromOptions(accounts, { date: "2026-05-20" }).map((o) => o.value)).toContain("n26");
  });
  it("keeps the order's current account even if archived since", () => {
    expect(shippingPaidFromOptions(accounts, { date: "2026-06-01", currentId: "old" }).map((o) => o.value)).toContain("old");
    expect(shippingPaidFromOptions(accounts, { date: "2026-06-01" }).map((o) => o.value)).not.toContain("old");
  });
});

describe("keepPaidInto", () => {
  it("keeps the bank when switching between direct platforms", () => {
    expect(keepPaidInto("b1", "etsy")).toBe("b1");
    expect(keepPaidInto("b1", "other")).toBe("b1");
  });
  it("clears it when switching to eBay or Amazon", () => {
    expect(keepPaidInto("b1", "ebay")).toBe("");
    expect(keepPaidInto("b1", "amazon")).toBe("");
  });
  it("leaves an empty value empty", () => {
    expect(keepPaidInto("", "etsy")).toBe("");
  });
});
