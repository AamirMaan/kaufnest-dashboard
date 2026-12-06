import { isTransferFormValid, localDateISO, transferInsertPayload, type TransferForm } from "./recordTransfer";

const form = (over: Partial<TransferForm> = {}): TransferForm => ({
  platform: "ebay", currency: "EUR", amount: "100.00", date: "2026-10-08", notes: "", toAccountId: "", ...over,
});

describe("isTransferFormValid", () => {
  it("accepts a complete form", () => {
    expect(isTransferFormValid(form())).toBe(true);
  });
  it("requires a platform", () => {
    expect(isTransferFormValid(form({ platform: "" }))).toBe(false);
  });
  it("requires a positive amount", () => {
    expect(isTransferFormValid(form({ amount: "" }))).toBe(false);
    expect(isTransferFormValid(form({ amount: "0" }))).toBe(false);
    expect(isTransferFormValid(form({ amount: "-5" }))).toBe(false);
    expect(isTransferFormValid(form({ amount: "abc" }))).toBe(false);
  });
  it("requires a date", () => {
    expect(isTransferFormValid(form({ date: "" }))).toBe(false);
  });
});

describe("transferInsertPayload", () => {
  it("parses the amount, trims notes and stamps the user", () => {
    expect(transferInsertPayload(form({ amount: "12.5", notes: "  ref 42 " }), "u1")).toEqual({
      platform: "ebay", amount: 12.5, currency: "EUR", date: "2026-10-08", notes: "ref 42", created_by: "u1", to_account_id: null,
    });
  });
  it("stores blank notes as null", () => {
    expect(transferInsertPayload(form({ notes: "   " }), "u1").notes).toBeNull();
  });
  it("writes the chosen bank, or null when none", () => {
    expect(transferInsertPayload(form({ toAccountId: "b1" }), "u1").to_account_id).toBe("b1");
    expect(transferInsertPayload(form({ toAccountId: "" }), "u1").to_account_id).toBeNull();
  });
  it("throws on an invalid form rather than inserting garbage", () => {
    expect(() => transferInsertPayload(form({ platform: "" }), "u1")).toThrow();
  });
});

describe("localDateISO", () => {
  it("formats the local calendar date, zero-padded", () => {
    expect(localDateISO(new Date(2026, 0, 5, 23, 59))).toBe("2026-01-05");
    expect(localDateISO(new Date(2026, 9, 8, 0, 1))).toBe("2026-10-08");
  });
});
