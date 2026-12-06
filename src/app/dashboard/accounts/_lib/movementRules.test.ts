import type { MoneyAccount } from "@/types";
import { accountsFor, isMovementFormValid, isValidDirection, movementInsertPayload, type MovementForm } from "./movementRules";

const a = (id: string, kind: MoneyAccount["kind"], archived = false): MoneyAccount => ({
  id, name: id, kind, archived, platform: kind === "platform" ? "ebay" : null,
  opening_balance: 0, opening_date: null, created_by: null, created_at: "",
});
const ACCTS = [a("bank", "bank"), a("bank2", "bank"), a("card", "credit_card"), a("p1", "partner"), a("ebay", "platform"), a("gone", "bank", true)];
const form = (over: Partial<MovementForm>): MovementForm =>
  ({ type: "card_payment", fromId: "bank", toId: "card", amount: "50", date: "2026-11-20", notes: "", ...over });

describe("isValidDirection", () => {
  it.each([
    ["card_payment", "bank", "credit_card", true],
    ["card_payment", "partner", "credit_card", false],
    ["contribution", "partner", "bank", true],
    ["contribution", "partner", "credit_card", true],
    ["contribution", "bank", "partner", false],
    ["withdrawal", "bank", "partner", true],
    ["transfer", "bank", "bank", true],
    ["transfer", "platform", "bank", false],
  ] as const)("%s %s→%s = %s", (type, from, to, ok) => {
    expect(isValidDirection(type, from, to)).toBe(ok);
  });
});

describe("accountsFor", () => {
  it("lists only active accounts of an allowed kind", () => {
    expect(accountsFor("from", "transfer", ACCTS).map((x) => x.id)).toEqual(["bank", "bank2"]);
    expect(accountsFor("to", "contribution", ACCTS).map((x) => x.id)).toEqual(["bank", "bank2", "card"]);
  });
});

describe("isMovementFormValid", () => {
  it("accepts a valid card payment", () => expect(isMovementFormValid(form({}), ACCTS)).toBe(true));
  it("rejects same from/to, wrong direction, archived, bad amount, missing date", () => {
    expect(isMovementFormValid(form({ type: "transfer", toId: "bank" }), ACCTS)).toBe(false);
    expect(isMovementFormValid(form({ fromId: "card", toId: "bank" }), ACCTS)).toBe(false);
    expect(isMovementFormValid(form({ type: "transfer", fromId: "gone", toId: "bank" }), ACCTS)).toBe(false);
    expect(isMovementFormValid(form({ amount: "0" }), ACCTS)).toBe(false);
    expect(isMovementFormValid(form({ amount: "abc" }), ACCTS)).toBe(false);
    expect(isMovementFormValid(form({ date: "" }), ACCTS)).toBe(false);
  });
});

describe("movementInsertPayload", () => {
  it("builds the row", () => {
    expect(movementInsertPayload(form({ notes: "  Nov  " }), ACCTS, "u1")).toEqual({
      type: "card_payment", from_account_id: "bank", to_account_id: "card", amount: 50,
      date: "2026-11-20", notes: "Nov", created_by: "u1",
    });
  });
  it("throws on an invalid form", () => {
    expect(() => movementInsertPayload(form({ amount: "" }), ACCTS, "u1")).toThrow();
  });
});
