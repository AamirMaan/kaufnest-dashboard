# Accounts — agent playbook

## Minimal file sets

- **Add a movement type:** migration (`money_direction_ok` + the `type` CHECK) → `_lib/movementRules.ts` (types, labels, allowed kinds) → extend `movementRules.test.ts`.
- **Change a balance rule:** `money_account_entries` in the 060 installer (write a NEW migration, run via `run_on_all_tenant_schemas`) + the design spec; update `balanceDisplay.ts` if captions/warnings change.
- **Add a field to an account:** `accountForm.ts` (+ test) → `AccountFormModal.tsx` → migration → `MoneyAccount` type.

## Gotchas

- Balance RPCs are SECURITY DEFINER and guarded by the `accounts` section; a user without access gets an error, not zeros.
- Credit card balance = amount owed; partner balance = net contributed (not money held).
- Entries dated before an account's `opening_date` are ignored (platform: empty date counts all history).
- Payouts are not movements: they carry a bank id and are assigned in bulk via `assign_payout_bank`.
- Movements have no UPDATE; correct a mistake by deleting and re-recording.
- `assign_payout_bank` needs migration 060 applied live.

## Account profile page (`[id]/page.tsx`)

- Client page reads the id with `useParams<{ id: string }>()` (documented Client Component hook in this Next version).
- Ledger state is per-account in `accountLedger`; use `state.accountLedger.accountId === id` before trusting `ledger` (stale-account guard).
- Archive toggle and movement delete toast on failure; archive errors go through `accountErrorMessage`, never raw Postgres text.
- Only `movement` ledger rows are deletable (needs `accounts` level 3); payout/expense/purchase rows are managed on their own pages.
- Context action per kind: bank -> card_payment from, credit_card -> card_payment to, partner -> withdrawal/contribution, platform -> `RecordTransferModal`.
