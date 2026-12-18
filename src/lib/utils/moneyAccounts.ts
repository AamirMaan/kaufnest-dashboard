/**
 * Shared, client-safe helpers for money accounts (060) — used by the
 * Accounts feature and the "Paid from" field in Expenses/Purchases.
 */
import type { AccountBalance, AccountBalancesResult, MoneyAccount, MoneyAccountKind } from "@/types";

export const KIND_LABELS: Record<MoneyAccountKind, string> = {
  bank: "Bank",
  credit_card: "Credit card",
  platform: "Platform",
  partner: "Partner",
};

export const KIND_ORDER: MoneyAccountKind[] = ["bank", "credit_card", "platform", "partner"];

export function sortAccounts(accounts: MoneyAccount[]): MoneyAccount[] {
  return [...accounts].sort(
    (a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || a.name.localeCompare(b.name),
  );
}

interface OptionOpts {
  excludePlatform?: boolean;
  currentId?: string | null;
}

function selectable(accounts: MoneyAccount[], opts: OptionOpts): MoneyAccount[] {
  return accounts.filter(
    (a) => (!a.archived || a.id === opts.currentId) && !(opts.excludePlatform && a.kind === "platform"),
  );
}

export function paidFromOptions(accounts: MoneyAccount[], opts: OptionOpts): { value: string; label: string }[] {
  return sortAccounts(selectable(accounts, opts)).map((a) => ({
    value: a.id,
    label: `${a.name} · ${KIND_LABELS[a.kind]}`,
  }));
}

export function pickDefaultPaidFrom(
  lastUsed: string | null,
  accounts: MoneyAccount[],
  opts: { excludePlatform?: boolean },
): string {
  if (!lastUsed) return "";
  return selectable(accounts, { excludePlatform: opts.excludePlatform }).some((a) => a.id === lastUsed) ? lastUsed : "";
}

/**
 * Whether a sale on this platform can name the bank it was paid into (061).
 * eBay/Amazon money reaches a bank through payouts, so it can't (the DB raises MONEY_SALE_PLATFORM_PAID).
 */
export function takesPaidInto(platform: string): boolean {
  return platform !== "ebay" && platform !== "amazon";
}

/**
 * "Paid into" after a platform switch: kept between direct platforms, cleared only when
 * switching to eBay/Amazon. Clearing it on every switch sent `null` on save, and for a user
 * without Accounts edit the 061 trigger then raised MONEY_ACCOUNTS_ACCESS for a field they never touched.
 */
export function keepPaidInto(current: string, nextPlatform: string): string {
  return takesPaidInto(nextPlatform) ? current : "";
}

/**
 * "Paid into" banks for a direct sale: active banks whose opening date allows `date`
 * (061 raises MONEY_SALE_BEFORE_OPENING otherwise), plus the sale's current bank.
 */
export function paidIntoOptions(
  accounts: MoneyAccount[],
  opts: { date: string; currentId?: string | null },
): { value: string; label: string }[] {
  return accounts
    .filter(
      (a) =>
        a.kind === "bank" &&
        (a.id === opts.currentId || (!a.archived && (!a.opening_date || !opts.date || opts.date >= a.opening_date))),
    )
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((a) => ({ value: a.id, label: a.name }));
}

/**
 * "Shipping paid from" accounts for an order (062): active banks, cards and partners whose
 * opening date allows `date` (else MONEY_SHIPPING_BEFORE_OPENING), plus the order's current one.
 * No platforms — leaving the field empty already means "paid through eBay/Amazon".
 */
export function shippingPaidFromOptions(
  accounts: MoneyAccount[],
  opts: { date: string; currentId?: string | null },
): { value: string; label: string }[] {
  return sortAccounts(
    accounts.filter(
      (a) =>
        a.kind !== "platform" &&
        (a.id === opts.currentId || (!a.archived && (!a.opening_date || !opts.date || opts.date >= a.opening_date))),
    ),
  ).map((a) => ({ value: a.id, label: `${a.name} · ${KIND_LABELS[a.kind]}` }));
}

const storageKey = (feature: "expenses" | "purchases") => `boughtopia.paidFrom.${feature}`;

export function readLastPaidFrom(feature: "expenses" | "purchases"): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(storageKey(feature));
  } catch {
    return null;
  }
}

export function rememberPaidFrom(feature: "expenses" | "purchases", id: string): void {
  if (typeof window === "undefined") return;
  try {
    // "Unassigned" clears the remembered default rather than leaving a stale one.
    if (id) window.localStorage.setItem(storageKey(feature), id);
    else window.localStorage.removeItem(storageKey(feature));
  } catch {
    // storage full or disabled — the default is a convenience only
  }
}

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

export function parseBalances(raw: unknown): AccountBalancesResult {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const list = Array.isArray(obj.accounts) ? (obj.accounts as Record<string, unknown>[]) : [];
  return {
    accounts: list.map(
      (r): AccountBalance => ({
        account_id: String(r.account_id),
        balance: num(r.balance),
        money_in: num(r.money_in),
        money_out: num(r.money_out),
        paid_from: num(r.paid_from),
        contributed: num(r.contributed),
        withdrawn: num(r.withdrawn),
      }),
    ),
    unassigned_expenses: num(obj.unassigned_expenses),
    unassigned_purchases: num(obj.unassigned_purchases),
    unassigned_payouts: num(obj.unassigned_payouts),
  };
}
