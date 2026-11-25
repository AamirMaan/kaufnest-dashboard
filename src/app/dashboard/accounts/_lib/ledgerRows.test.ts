import { ledgerDescription, parseLedger } from "./ledgerRows";

describe("parseLedger", () => {
  it("coerces numbers and builds stable keys", () => {
    const l = parseLedger({
      opening: "100", closing: 70, money_in: 0, money_out: "30", total: 2,
      rows: [
        { date: "2026-11-02", source: "expense", source_id: "e1", label: "DHL", counterparty: "DHL",
          amount_in: 0, amount_out: "30", running_balance: "70", notes: null, created_by: "u1" },
        { date: "2026-11-01", source: "sales", source_id: null, label: "Sales earned", counterparty: "3 orders",
          amount_in: 12, amount_out: 0, running_balance: 100, notes: null, created_by: null },
      ],
    });
    expect(l.opening).toBe(100);
    expect(l.rows[0]).toMatchObject({ key: "expense:e1", amount_out: 30, running_balance: 70 });
    expect(l.rows[1].key).toBe("sales:2026-11-01");
  });
  it("throws on null (no access / missing account)", () => {
    expect(() => parseLedger(null)).toThrow();
  });
});

describe("ledgerDescription", () => {
  const base = { key: "k", date: "2026-11-01", source_id: "m", counterparty: null, amount_in: 0, amount_out: 0, running_balance: 0, notes: null, created_by: null };
  it("names movement types and passes other labels through", () => {
    expect(ledgerDescription({ ...base, source: "movement", label: "card_payment" })).toBe("Card payment");
    expect(ledgerDescription({ ...base, source: "expense", label: "DHL label" })).toBe("DHL label");
  });
});
