# Money accounts & partner capital — design

Date: 2026-11-26 · Status: approved in brainstorming, pending spec review
Sub-project 1 of the bookkeeping feature (later: reconciliation, reports).

## Problem

Boughtopia records what was sold, spent and bought, but not **which account
the money moved through**. There is no way to see what should be in the bank,
what is owed on the credit card, what eBay/Amazon still hold, or how much each
partner has put in and taken out.

Typical money flow for the business (all EUR):

```
Partner A ─┐
Partner B ─┴─ contribution ─▶ Bank / Card     (or a partner pays a cost personally)
eBay/Amazon ── payout ──▶ Bank ── card payment ──▶ Credit card ◀── purchases/expenses
Bank ── withdrawal ──▶ Partner
```

## Scope

In: money accounts (bank, credit card, platform, partner), movements between
them, "Paid from" on expenses/purchases, destination bank on payouts, balances,
an overview page and a profile page per account.

Out (v1): suppliers, statement import/reconciliation, P&L/cash-flow reports,
multi-currency (everything is EUR), per-connected-eBay-account platform
accounts (one account per platform), sales that are not eBay/Amazon (not
credited to any account), editing a movement (delete + re-enter).

## Data model — migration `060_money_accounts.sql`

All tenant DDL via `public.run_on_all_tenant_schemas`, mirrored in
`provision_tenant_schema()` (`005_tenant_provisioning.sql`) — the 2-places rule.

### `money_accounts`

| column | type | notes |
|---|---|---|
| id | uuid pk | |
| name | text not null | |
| kind | text not null | `bank` \| `credit_card` \| `platform` \| `partner` |
| platform | text null | `ebay` \| `amazon`; required iff `kind = 'platform'`, unique among platform accounts |
| opening_balance | numeric(12,2) not null default 0 | for `credit_card`: amount owed at `opening_date` |
| opening_date | date null | balance is `opening_balance` as of this date; entries dated earlier are ignored. NULL = count all history (the seeded platform accounts) |
| archived | boolean not null default false | hidden from pickers, kept in history |
| created_at, created_by | | |

The migration seeds one `platform` account each for eBay and Amazon in every
existing tenant, and `provision_tenant_schema()` does the same for new tenants.
An account cannot be deleted while anything references it (FK `ON DELETE
RESTRICT`); the UI offers Archive instead.

### `money_movements`

| column | type | notes |
|---|---|---|
| id | uuid pk | |
| date | date not null | |
| amount | numeric(12,2) not null, `> 0` | |
| type | text not null | `card_payment` \| `contribution` \| `withdrawal` \| `transfer` |
| from_account_id | uuid not null → money_accounts | |
| to_account_id | uuid not null → money_accounts | `<> from_account_id` |
| notes | text null | |
| created_at, created_by | | |

Direction rules (enforced by a trigger, mirrored by a pure client helper):

| type | from | to |
|---|---|---|
| card_payment | bank | credit_card |
| contribution | partner | bank or credit_card |
| withdrawal | bank | partner |
| transfer | bank | bank |

Payouts are **not** movements — they stay in `platform_payouts` (so platform → bank is never a `transfer`). A partner paying the card from their own money is a `contribution` partner → credit_card, which lowers the amount owed and raises their net contributed.

### Changes to existing tables

- `expenses.paid_from_account_id uuid null → money_accounts` (RESTRICT)
- `purchases.paid_from_account_id uuid null → money_accounts` (RESTRICT)
- `platform_payouts.to_account_id uuid null → money_accounts` (RESTRICT) —
  must reference a `bank` account when set.

Existing rows stay null ("Unassigned"). Platform-imported eBay charges (058,
`external_ref LIKE 'ebay:%'`) get `paid_from_account_id` = the eBay platform
account — backfilled by the migration, and set going forward by a `BEFORE
INSERT` trigger on `expenses` (so `ebay/chargeSync.ts` needs no change).

## Balances

Signed so that a positive number is the natural reading for the account kind.

| kind | balance |
|---|---|
| bank | opening + payouts in (`to_account_id`) + movements in − movements out − expenses/purchases paid from it |
| credit_card | **owed**: opening + expenses/purchases paid from it − movements in (payments) |
| platform | opening + the existing running platform balance (earned − platform expenses − transferred) − movements out |
| partner | **net contributed**: movements out (contributions) + expenses/purchases paid from it − movements in (withdrawals) |

Purchase amount = `total_amount` (gross paid). Expense amount = `amount`.

**Platform expense rule (avoids double counting):** an expense counts against a
platform balance if `paid_from_account_id` = that platform account, **or** if
`paid_from_account_id` is null and the existing vendor/title match (045's
`get_expenses_overview`) names the platform. An expense paid from any other
account never counts against a platform. The Home platform cards adopt the
same rule so the two figures agree.

## Database functions

- `get_account_balances()` → `{ account_id, balance, money_in, money_out }[]`
  for all accounts as of today. Reuses the running-platform-balance SQL for
  platform accounts.
- `get_account_ledger(p_account_id, p_from, p_to, p_offset, p_limit)` →
  `{ opening, rows: [{ date, source, source_id, label, counterparty, amount_in,
  amount_out, running_balance }], total }`. `source` ∈ `movement` \| `payout`
  \| `expense` \| `purchase` \| `sales` (platform accounts: one aggregated
  "Sales earned" row per day, not per order). Running balance computed in SQL
  so it is correct across pages; ordered newest first, ties by `created_at`.

Both take `p_currency` (the company base currency, as every overview RPC
does; all EUR today) and are `SECURITY DEFINER` plpgsql guarded by
`current_user_access('accounts') >= 1` (NULL otherwise). Definer, because a
balance built under the caller's RLS would silently drop the rows of any
section they can't read and show a wrong number. Every row and amount stays,
but `get_account_ledger` masks a row's details when the caller lacks View on
its source section (expense → expenses, purchase → purchases, payout →
payouts, sales → orders): label becomes the generic 'Expense'/'Purchase'/
'Payout'/'Sales earned', counterparty and notes are NULL. Movement rows are
never masked. With no `p_to`, the ledger's `closing` is as of today, matching
the header balance; the row list still shows future-dated entries.

## Access

New section `accounts` in `src/lib/permissions/sections.ts` (levels 0–3,
route `/dashboard/accounts`), role defaults matching `payouts`, and RLS from
055's `install_section_permissions` pattern: view ≥ 1, create movement/account
≥ 2, edit account / archive / delete movement ≥ 3. No UPDATE policy on
`money_movements`. Setting "Paid from" on an expense/purchase follows that
feature's own section permission.

## UI

New feature folder `src/app/dashboard/accounts/` (with `CLAUDE.md`, `SKILL.md`,
`_components/`, `_store/accountsSlice.ts`, `_lib/`), sidebar entry "Accounts".

### `/dashboard/accounts` — overview

Cards grouped Banks / Cards / Platforms / Partners: name, balance (card →
"Owed", partner → "Net contributed"). Click → profile. Primary "+ Add account",
secondary "Record movement". Banner when payouts have no destination bank:
"N payouts have no bank — choose the bank they went to" → one Select, sets
`to_account_id` on all null payouts. Archived accounts behind a toggle.

### `/dashboard/accounts/[id]` — profile

- `<ChevronLeft/> Accounts` back-link, name, kind badge, large balance, Edit
  (name, opening balance/date) and Archive.
- `FilterBar` date period; tiles: Money in, Money out, Balance start → end.
- `DataTable` from `get_account_ledger`: Date, Description (with a source
  badge: Expense / Purchase / Payout / Movement / Sales), Counterparty, In,
  Out, Balance (no deep links in v1 — Expenses/Purchases have no per-record
  route); detail columns
  (notes, recorded by) in the expandable panel; `emptyMessage`; `Pagination`.
- Context action: bank → "Transfer / Pay card"; card → "Record payment";
  partner → "Record contribution" / "Record withdrawal"; platform → existing
  `RecordTransferModal`.
- Partner profile: in-figure split ("Money paid in" = `contributed`, movements
  out of the partner; "Costs paid personally" = `paid_from`, which a credit
  note can make negative; "Taken out" = `withdrawn`, movements in) and a
  side-by-side net for all partners.

### Payouts

`RecordTransferModal` (Home, Payouts, platform profile) gains an "Into bank"
Select (bank accounts; preselected when there is exactly one), written to
`platform_payouts.to_account_id`. Old payouts are assigned in bulk by the
SECURITY DEFINER RPC `assign_payout_bank(p_account_id)` (accounts ≥ 2 and
payouts ≥ 2; the banner shows only with both, and writes one audit row) —
`platform_payouts` keeps having no UPDATE policy.

### `RecordMovementModal`

Type select → from/to Selects filtered by the direction table (pre-filled from
the profile's context), amount, date, notes. Follows the form conventions
(`<form id>`, `required` on controls, `disabled={saving || !isFormValid}`,
busy label, toast on success/failure, audit `create`/`money_movement`).
Delete via `DeleteConfirmModal`.

### Expenses & Purchases

- Add/Edit modals get a "Paid from" Select (active accounts, excluding
  platform accounts for purchases), defaulting to the last-used account
  (localStorage per feature).
- "Paid from" as a detail column in both lists ("Unassigned" when null).
- Deferred to a follow-up: a "Paid from" list filter. The list filters share
  their params with `get_expenses_summary`/`get_purchases_summary` (050), so a
  filter means changing those RPCs too. v1 instead shows the unassigned count
  on the Accounts overview.
- Import paths leave it null.

## Errors

Fixed load-error strings (`ACCOUNTS_LOAD_ERROR`, `LEDGER_LOAD_ERROR`) with
Retry; never raw Postgres messages. Trigger rejections (bad direction, archived
account) map to friendly copy in `_lib/accountErrors.ts`. Every mutation toasts.

## Testing

- `_lib/movementRules.ts` — allowed from/to kinds per type, `isValidMovement`.
- `_lib/balanceDisplay.ts` — label + sign per kind (owed / net contributed).
- `_lib/ledgerRows.ts` — row label/counterparty/link mapping per source.
- `_store/accountsSlice.test.ts` — fetch thunks, error mapping.
- Platform expense rule — test of whatever helper/SQL contract the Home card
  path consumes (`platformBalance.ts`).
- Manual: create bank, card, two partners; record a payout to bank, card
  payment, contribution, withdrawal, card-paid purchase; check every balance
  and the payout-backfill banner.

## Rollout

1. Apply 060 to Project B (all tenant schemas); update `supabase/SKILL.md`.
2. Ship the UI; user opens Accounts, adds bank/card/partners with opening
   balances, assigns the bank for old payouts.
3. Old expenses/purchases stay Unassigned until backfilled via the filter.
