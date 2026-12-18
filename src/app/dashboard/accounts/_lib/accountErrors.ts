export const LEDGER_LOAD_ERROR = "Could not load this account's history.";

const CODES: [string, string][] = [
  ["MONEY_DIRECTION_INVALID", "That combination of accounts isn't allowed for this type of movement."],
  ["MONEY_ACCOUNT_ARCHIVED", "One of these accounts is archived. Unarchive it first."],
  ["MONEY_PAYOUT_NOT_BANK", "Payouts can only go to a bank account."],
  ["MONEY_ACCOUNT_KIND_LOCKED", "An account's type can't be changed after it's created."],
  ["MONEY_PLATFORM_OPENING_LOCKED", "eBay and Amazon balances come from your sales and payouts, so their opening balance can't be changed."],
  ["MONEY_PLATFORM_ARCHIVE_LOCKED", "eBay and Amazon accounts can't be archived."],
  ["MONEY_ACCOUNTS_ACCESS", "You need Accounts edit access to choose which account money comes from or goes into."],
  ["MONEY_PAYOUT_BEFORE_OPENING", "That bank's opening date is after this payout's date, so it wouldn't show in the bank's balance. Pick another bank or leave it empty."],
  ["MONEY_PURCHASE_FROM_PLATFORM", "Purchases can't be paid from an eBay or Amazon balance."],
  ["MONEY_SALE_NOT_BANK", "A sale can only be paid into a bank account."],
  ["MONEY_SALE_PLATFORM_PAID", "eBay and Amazon sales reach your bank through payouts, so they can't be paid into a bank directly."],
  ["MONEY_SALE_BEFORE_OPENING", "That bank's opening date is after this sale's date, so it wouldn't show in the bank's balance. Pick another bank or leave it empty."],
  ["MONEY_SHIPPING_FROM_PLATFORM", "Leave Shipping paid from empty when the label was paid through eBay or Amazon."],
  ["MONEY_SHIPPING_BEFORE_OPENING", "That account's opening date is after this order's date, so the shipping wouldn't show in its balance. Pick another account or leave it empty."],
];

/** Our own trigger codes (060–062) become copy; anything else becomes `fallback` — never the raw Postgres text. */
export function accountErrorMessage(err: { message?: string } | null | undefined, fallback: string): string {
  const msg = err?.message ?? "";
  return CODES.find(([code]) => msg.includes(code))?.[1] ?? fallback;
}
