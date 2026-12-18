# Accounts — agent playbook

## Minimal file sets

- **Add a movement type:** migration (`money_direction_ok` + the `type` CHECK) → `_lib/movementRules.ts` (types, labels, allowed kinds) → extend `movementRules.test.ts`.
- **Change a balance rule:** `money_account_entries` in the 060 installer (write a NEW migration, run via `run_on_all_tenant_schemas`) + the design spec; update `balanceDisplay.ts` if captions/warnings change.
- **Add a field to an account:** `accountForm.ts` (+ test) → `AccountFormModal.tsx` → migration → `MoneyAccount` type.

## Gotchas

- Balance RPCs are SECURITY DEFINER and guarded by the `accounts` section; a user without access gets an error, not zeros.
- The ledger masks rows from sections the viewer can't see (generic label, no counterparty/notes/creator) — amounts and balances are unaffected. Don't link a masked row to its source page.
- Partner split uses `contributed`/`withdrawn` (movements only) and `paid_from`; never derive "money paid in" from `money_out − paid_from` — a credit note paid personally would land in `money_in`.
- Ledger period end is `coalesce(p_to, current_date)` for closing, rows, totals and running balance alike; future-dated entries appear only when the user picks a future end date.
- `moneyAccounts.error` is the accounts fetch only (it gates `useMoneyAccounts`' auto-fetch); balance failures go to `balancesError`. The page banner shows `error ?? balancesError`. `fetchMoneyAccounts` is skipped while one is in flight (`condition`).
- Credit card balance = amount owed; partner balance = net contributed (not money held).
- Entries dated before an account's `opening_date` are ignored (platform: empty date counts all history).
- Payouts are not movements: they carry a bank id and are assigned in bulk via `assign_payout_bank`.
- Direct sales (061): a sale on a platform other than eBay/Amazon can carry `paid_into_account_id` (a bank). It shows in that bank's ledger as a `sales` row with its own `source_id` (product name, buyer as counterparty, description as notes) and adds `total_amount + shipping_charged` unless returned/cancelled. Masking reuses the existing `sales`→Orders branch (masked label "Sales earned"). Set from Add/Edit Order via the shared `PaidIntoField` (`src/components/accounts/`), options from `paidIntoOptions`/`takesPaidInto` (`lib/utils/moneyAccounts.ts`). `money_account_entries` now lives in 062's installer — see `supabase/SKILL.md`.
- Order shipping (062): `sales.shipping_paid_from_account_id` (bank/card/partner) moves an order's `shipping_cost` off the platform's "Sales earned" net onto that account as a `shipping` ledger row (source_id = the sale, product name, carrier or buyer as counterparty; out, any status). Masked by Orders access (label "Shipping"), counted in `paid_from` by `get_account_balances`. Set from Add/Edit Order via `ShippingPaidFromField`, options `shippingPaidFromOptions`.
- Movements have no UPDATE; correct a mistake by deleting and re-recording.
- `assign_payout_bank(p_account_id, p_currency)` only assigns company-currency payouts dated on/after the bank's `opening_date` (earlier ones are inside its opening balance) — the banner passes `currency`; `unassigned_payouts` in `get_account_balances` counts only `p_currency`, so pre-opening payouts stay counted after an assign (the banner copy says so). It needs migration 060 applied live, and accounts ≥ 2 + payouts ≥ 2 (the banner is hidden otherwise); it writes one best-effort `money_account` audit row (`entityId` = bank id, `metadata { action: "assign_payout_bank", count }`).
- Payouts to an archived bank raise `MONEY_ACCOUNT_ARCHIVED` (as well as `MONEY_PAYOUT_NOT_BANK`).
- Platform accounts' opening balance/date are locked: the edit modal shows only Name and sends `{ name }` (`accountUpdatePayloadFor`); the `money_accounts_lock_kind` trigger raises `MONEY_PLATFORM_OPENING_LOCKED` otherwise. Archiving a platform account raises `MONEY_PLATFORM_ARCHIVE_LOCKED` (trigger fires `BEFORE UPDATE OF ... archived`); the UI hides Archive for platform accounts.

## Account profile page (`[id]/page.tsx`)

- Client page reads the id with `useParams<{ id: string }>()` (documented Client Component hook in this Next version).
- Ledger state is per-account in `accountLedger`; use `state.accountLedger.accountId === id` before trusting `ledger` (stale-account guard).
- Archive toggle and movement delete toast on failure; archive errors go through `accountErrorMessage`, never raw Postgres text. The archive toggle writes a best-effort `money_account` audit row (`metadata { before: { archived }, after: { archived } }`).
- Only `movement` ledger rows are deletable (needs `accounts` level 3); payout/expense/purchase rows are managed on their own pages.
- Context action per kind: bank -> card_payment from, credit_card -> card_payment to, partner -> withdrawal/contribution, platform -> `RecordTransferModal`.
- Paid-from is validated in the DB (060 `validate_paid_from_account`, triggers `expenses_validate_paid_from`/`purchases_validate_paid_from`, checked only when the value changes): archived account -> `MONEY_ACCOUNT_ARCHIVED`; purchase from a platform account -> `MONEY_PURCHASE_FROM_PLATFORM`. Expense/Purchase modals map `MONEY_*` errors via `accountErrorMessage`. The expenses trigger name must sort after `expenses_default_paid_from`. Setting or clearing Paid from needs Accounts ≥ 2 (`MONEY_ACCOUNTS_ACCESS`, insufficient_privilege), skipped when `auth.uid()` is NULL (service role, e.g. eBay `chargeSync`) and for the eBay-balance default on an `ebay:` charge, so a user-run eBay import works without Accounts edit. `external_ref` is read via `to_jsonb(NEW)` because `purchases` has no such column. UI: `PaidFromField` is disabled with Accounts: View; the Add modals only apply/remember the default with `can("accounts", 2)`. `rememberPaidFrom(feature, "")` removes the key. Expense modals show "Could not save the expense." for non-`MONEY_*` errors.

- **Payout "Into bank" rules (060 `platform_payouts_validate_bank`).** Choosing a
  bank on a payout needs Accounts ≥ 2 (`MONEY_ACCOUNTS_ACCESS`, server callers
  with no `auth.uid()` exempt) and the payout date must be on/after the bank's
  `opening_date` (`MONEY_PAYOUT_BEFORE_OPENING`) — otherwise the money would
  leave the platform balance without reaching the bank's. `RecordTransferModal`
  mirrors both: the select shows only with `can("accounts", 2)` and lists only
  banks whose opening date allows the chosen date. `unassigned_payouts` counts
  only payouts some active bank could take, so the Assign banner clears.
