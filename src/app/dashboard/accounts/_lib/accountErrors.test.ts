import { accountErrorMessage } from "./accountErrors";

describe("accountErrorMessage", () => {
  it("maps trigger codes to copy", () => {
    expect(accountErrorMessage({ message: "MONEY_DIRECTION_INVALID" }, "x")).toMatch(/isn't allowed/);
    expect(accountErrorMessage({ message: "MONEY_ACCOUNT_ARCHIVED" }, "x")).toMatch(/archived/);
    expect(accountErrorMessage({ message: "MONEY_PAYOUT_NOT_BANK" }, "x")).toMatch(/bank account/);
    expect(accountErrorMessage({ message: "MONEY_PAYOUT_BEFORE_OPENING" }, "x")).toMatch(/opening date/);
    expect(accountErrorMessage({ message: "MONEY_ACCOUNT_KIND_LOCKED" }, "x")).toMatch(/type can't be changed/);
    expect(accountErrorMessage({ message: "MONEY_PURCHASE_FROM_PLATFORM" }, "x")).toMatch(/Purchases can't be paid/);
    expect(accountErrorMessage({ message: "MONEY_PLATFORM_OPENING_LOCKED" }, "x")).toMatch(/opening balance can't be changed/);
    expect(accountErrorMessage({ message: "MONEY_PLATFORM_ARCHIVE_LOCKED" }, "x")).toMatch(/can't be archived/);
    expect(accountErrorMessage({ message: "MONEY_ACCOUNTS_ACCESS" }, "x")).toMatch(/Accounts edit access/);
    expect(accountErrorMessage({ message: "MONEY_SALE_NOT_BANK" }, "x")).toMatch(/paid into a bank account/);
    expect(accountErrorMessage({ message: "MONEY_SALE_PLATFORM_PAID" }, "x")).toMatch(/through payouts/);
    expect(accountErrorMessage({ message: "MONEY_SALE_BEFORE_OPENING" }, "x")).toMatch(/this sale's date/);
    expect(accountErrorMessage({ message: "MONEY_SHIPPING_FROM_PLATFORM" }, "x")).toMatch(/Leave Shipping paid from empty/);
    expect(accountErrorMessage({ message: "MONEY_SHIPPING_BEFORE_OPENING" }, "x")).toMatch(/this order's date/);
  });
  it("never leaks other Postgres messages", () => {
    expect(accountErrorMessage({ message: 'relation "x" does not exist' }, "Fallback")).toBe("Fallback");
    expect(accountErrorMessage(null, "Fallback")).toBe("Fallback");
  });
});
