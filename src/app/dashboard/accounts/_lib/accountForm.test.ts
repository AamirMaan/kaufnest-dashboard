import type { MoneyAccount } from "@/types";
import { accountInsertPayload, accountUpdatePayload, accountUpdatePayloadFor, emptyAccountForm, formFromAccount, isAccountFormValid } from "./accountForm";

describe("accountForm", () => {
  it("empty form is invalid until named", () => {
    const f = emptyAccountForm("2026-11-26");
    expect(f).toEqual({ name: "", kind: "bank", openingBalance: "0", openingDate: "2026-11-26" });
    expect(isAccountFormValid(f)).toBe(false);
    expect(isAccountFormValid({ ...f, name: "Sparkasse" })).toBe(true);
  });
  it("allows a negative opening balance (overdraft) but not a non-number", () => {
    const f = { ...emptyAccountForm("2026-11-26"), name: "x" };
    expect(isAccountFormValid({ ...f, openingBalance: "-20.5" })).toBe(true);
    expect(isAccountFormValid({ ...f, openingBalance: "abc" })).toBe(false);
  });
  it("requires an opening date except for platform accounts", () => {
    const f = { ...emptyAccountForm(""), name: "x" };
    expect(isAccountFormValid(f)).toBe(false);
    expect(isAccountFormValid({ ...f, kind: "platform" })).toBe(true);
  });
  it("builds insert and update payloads", () => {
    const f = { name: " Visa ", kind: "credit_card" as const, openingBalance: "310.20", openingDate: "2026-11-01" };
    expect(accountInsertPayload(f, "u1")).toEqual({
      name: "Visa", kind: "credit_card", opening_balance: 310.2, opening_date: "2026-11-01", created_by: "u1",
    });
    expect(accountUpdatePayload(f)).toEqual({ name: "Visa", opening_balance: 310.2, opening_date: "2026-11-01" });
  });
  it("round-trips an account, platform opening date null → blank", () => {
    const acc: MoneyAccount = {
      id: "e", name: "eBay", kind: "platform", platform: "ebay", opening_balance: 0, opening_date: null,
      archived: false, created_by: null, created_at: "",
    };
    expect(formFromAccount(acc)).toEqual({ name: "eBay", kind: "platform", openingBalance: "0", openingDate: "" });
    expect(accountUpdatePayload(formFromAccount(acc)).opening_date).toBeNull();
  });
});

describe("accountUpdatePayloadFor", () => {
  const f = { name: " eBay ", kind: "platform" as const, openingBalance: "5", openingDate: "2026-01-01" };
  it("sends only the name for platform accounts", () => {
    expect(accountUpdatePayloadFor("platform", f)).toEqual({ name: "eBay" });
  });
  it("sends the full payload for other kinds", () => {
    expect(accountUpdatePayloadFor("bank", { ...f, kind: "bank" })).toEqual({ name: "eBay", opening_balance: 5, opening_date: "2026-01-01" });
  });
});
