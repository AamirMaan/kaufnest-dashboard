import type { MoneyAccount } from "@/types";
import { balanceCaption, groupAccounts, isBalanceWarning } from "./balanceDisplay";

const a = (id: string, kind: MoneyAccount["kind"], archived = false): MoneyAccount => ({
  id, name: id, kind, archived, platform: null, opening_balance: 0, opening_date: null, created_by: null, created_at: "",
});

describe("balanceDisplay", () => {
  it("captions per kind", () => {
    expect(balanceCaption("bank")).toBe("Balance");
    expect(balanceCaption("platform")).toBe("Still on platform");
    expect(balanceCaption("credit_card")).toBe("Owed");
    expect(balanceCaption("partner")).toBe("Net contributed");
  });
  it("warns only for a negative bank/platform balance", () => {
    expect(isBalanceWarning("bank", -1)).toBe(true);
    expect(isBalanceWarning("platform", -1)).toBe(true);
    expect(isBalanceWarning("credit_card", 500)).toBe(false);
    expect(isBalanceWarning("partner", -10)).toBe(false);
  });
  it("groups in kind order, drops empty groups, hides archived unless asked", () => {
    const list = [a("zed", "partner"), a("visa", "credit_card"), a("old", "bank", true)];
    expect(groupAccounts(list, { includeArchived: false }).map((g) => [g.label, g.accounts.map((x) => x.id)]))
      .toEqual([["Cards", ["visa"]], ["Partners", ["zed"]]]);
    expect(groupAccounts(list, { includeArchived: true })[0].label).toBe("Banks");
  });
});
