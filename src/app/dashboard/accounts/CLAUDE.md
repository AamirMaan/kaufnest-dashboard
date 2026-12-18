# Accounts (`/dashboard/accounts`)

Money accounts: banks, credit cards, eBay/Amazon platform accounts and partners, with
computed balances, movements between accounts, and a per-account ledger.
Gated by section `accounts` (view ≥ 1, record/add ≥ 2). Migration 060 owns the schema (061 adds direct sales paid into a bank, 062 order shipping paid from an account),
balance functions and `assign_payout_bank(p_account_id, p_currency) → int`.

## File map

- `page.tsx` — overview: grouped `AccountCard`s, add-account / record-movement, payout-bank banner, archived toggle
- `_components/AccountCard.tsx` — card linking to `[id]`, balance in danger colour when `isBalanceWarning`
- `_components/AccountFormModal.tsx` — add/edit account (kind locked on edit)
- `_components/RecordMovementModal.tsx` — insert into `money_movements`; `initial` pre-fills
- `_components/AssignPayoutBankBanner.tsx` — one-shot RPC assigning bank-less payouts (shown with accounts ≥ 2 and payouts ≥ 2; writes an audit row)
- `_lib/movementRules.ts` — movement types, allowed from/to kinds, form validation + insert payload
- `_lib/accountForm.ts` — account form state, validation, insert/update payloads
- `_lib/balanceDisplay.ts` — group labels, captions, warning rule, `groupAccounts`
- `_lib/ledgerRows.ts`, `_lib/ledgerFilters.ts` — ledger parsing and filters
- `_lib/accountErrors.ts` — client-safe error copy for RPC/DB errors
- `_store/accountLedgerSlice.ts` — per-account ledger (ignores stale responses)
- `[id]/page.tsx`, `_components/PartnerSplit.tsx` — account profile: balance header, Edit/Archive, per-kind actions, period filter, paged ledger with movement delete; `PartnerSplit` = paid in (`contributed`) / paid personally (`paid_from`) / taken out (`withdrawn`) + all partners' net (reads `[id]` via `useParams`)

## Data flow

Shared `src/store/slices/moneyAccountsSlice.ts` (`fetchMoneyAccounts`, `fetchAccountBalances(currency)`,
`accountSaved`; state items/balances/unassigned) feeds this page and the "Paid from" selects on
Expenses/Purchases/Payouts. Balances come from SECURITY DEFINER RPCs guarded by `accounts` access.
Mutations write via `createTenantClient()` (RLS) and an audit log (`money_account` / `money_movement`).

## Shared deps

`src/lib/utils/moneyAccounts.ts` (incl. `paidIntoOptions`/`takesPaidInto`, 061), `src/components/accounts/useMoneyAccounts.ts`,
`src/components/accounts/PaidIntoField.tsx` (Add/Edit Order "Paid into" bank, 061),
`src/components/accounts/ShippingPaidFromField.tsx` (Add/Edit Order "Shipping paid from", 062; `shippingPaidFromOptions`),
`src/app/dashboard/_lib/recordTransfer.ts` (`localDateISO`), `useAccess`.

## Tests

`npx jest dashboard/accounts`
