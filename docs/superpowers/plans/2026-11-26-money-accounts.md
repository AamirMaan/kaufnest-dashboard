# Money Accounts & Partner Capital Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Track where money sits and moves — bank, credit card, eBay/Amazon, and each partner — with a balance and a profile page per account.

**Architecture:** Two new tenant tables (`money_accounts`, `money_movements`) plus a nullable account FK on `expenses`, `purchases` and `platform_payouts`. Balances and per-account history are computed in Postgres (`get_account_balances`, `get_account_ledger`, SECURITY DEFINER, guarded by a new `accounts` permission section). A shared `moneyAccountsSlice` feeds the new `/dashboard/accounts` feature and the "Paid from" field in Expenses/Purchases.

**Tech Stack:** Next.js App Router (this repo's version — read `node_modules/next/dist/docs/` before using an unfamiliar API), Supabase/PostgREST, Redux Toolkit, Jest, Tailwind tokens, lucide-react.

**Spec:** `docs/superpowers/specs/2026-11-26-money-accounts-design.md`

## Global Constraints

- Branch `feat/money-accounts` (already created from `main`). Never commit to `main`.
- All amounts in the company base currency; RPCs take `p_currency` = `companyProfile.profile?.currency ?? "EUR"` like every overview RPC.
- Tenant DDL only via `public.run_on_all_tenant_schemas` / an installer function; never a hardcoded `tenant_*` name. New tenants get it through `provision_tenant_schema()` (`005`).
- Never query `public.*`; client uses `createTenantClient()`; never return a raw Postgres error to the UI — fixed strings or `accountErrorMessage()`.
- Section `accounts`: levels 0–3; view ≥ 1, create account/movement ≥ 2, edit/archive account and delete movement ≥ 3. Accountant default 1.
- Movement directions: `card_payment` bank→credit_card · `contribution` partner→bank|credit_card · `withdrawal` bank→partner · `transfer` bank→bank.
- Balance sign: bank/platform = cash held; credit_card = **owed**; partner = **net contributed**.
- Forms: real `<form id>`, `required` on controls, submit `type="submit" form=…`, `disabled={saving || !isFormValid}`, busy label, toast on success and failure, Escape/backdrop close via `Modal`.
- Destructive actions through `DeleteConfirmModal`. Every `DataTable` has `emptyMessage`. Icon-only buttons have `aria-label`.
- Tests: `npx jest <path>` for what you changed (never the whole suite mid-task). Don't run `tsc`/`lint` by hand — the pre-commit hook does. Don't start the dev server.
- Docs: each task updates the affected `CLAUDE.md`/`SKILL.md` in the same commit.
- Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## File Structure

| File | Responsibility |
|---|---|
| `supabase/migrations/055_section_permissions.sql` (modify) | add `accounts` section + RLS for the two new tables |
| `supabase/migrations/060_money_accounts.sql` (create) | `public.install_money_accounts(schema)`: tables, columns, triggers, RPCs, platform-expense rule |
| `supabase/migrations/005_tenant_provisioning.sql` (modify) | call `install_money_accounts` for new tenants |
| `src/app/dashboard/accounts/moneyAccounts.integration.test.ts` | live check of 060 (`npm run test:integration`) |
| `src/lib/permissions/sections.ts` (+test) | `accounts` section mirror |
| `src/types/index.ts` | `MoneyAccount`, `MoneyMovement`, balance/ledger types, new FK fields |
| `src/lib/utils/moneyAccounts.ts` (+test) | shared, client-safe: kind labels/order, Paid-from options, last-used storage |
| `src/store/slices/moneyAccountsSlice.ts` (+test) | shared: account list + balances |
| `src/components/accounts/useMoneyAccounts.ts`, `PaidFromField.tsx` | shared hook + "Paid from" Select (Accounts, Expenses, Purchases) |
| `src/app/dashboard/accounts/_lib/movementRules.ts` (+test) | direction rules, movement form validation/payload |
| `src/app/dashboard/accounts/_lib/accountForm.ts` (+test) | add/edit account form |
| `src/app/dashboard/accounts/_lib/balanceDisplay.ts` (+test) | captions, grouping |
| `src/app/dashboard/accounts/_lib/ledgerRows.ts` (+test) | parse ledger JSON, descriptions |
| `src/app/dashboard/accounts/_lib/ledgerFilters.ts` (+test) | period filter → RPC params |
| `src/app/dashboard/accounts/_lib/accountErrors.ts` (+test) | trigger error codes → copy |
| `src/app/dashboard/accounts/_store/accountLedgerSlice.ts` (+test) | profile page ledger |
| `src/app/dashboard/accounts/_components/*` | AccountCard, AccountFormModal, RecordMovementModal, AssignPayoutBankBanner, PartnerSplit |
| `src/app/dashboard/accounts/page.tsx`, `[id]/page.tsx` | overview, profile |
| `src/app/dashboard/accounts/{CLAUDE,SKILL}.md` | feature docs |

---

### Task 1: Database — migration 060 + `accounts` section in 055 + provisioning hook

**Files:**
- Create: `supabase/migrations/060_money_accounts.sql`
- Modify: `supabase/migrations/055_section_permissions.sql` (lines ~57-63, 73-107, 152-157, 242-245, 264-274, after the standard-tables loop)
- Modify: `supabase/migrations/005_tenant_provisioning.sql:1460` (before the `install_section_permissions` call)
- Modify: `supabase/SKILL.md` (file-map row for 060, 055 row note)
- Create: `src/app/dashboard/accounts/moneyAccounts.integration.test.ts`

**Interfaces:**
- Produces (SQL, per tenant schema):
  - tables `money_accounts(id, name, kind, platform, opening_balance, opening_date, archived, created_by, created_at)`, `money_movements(id, date, amount, type, from_account_id, to_account_id, notes, created_by, created_at)`
  - columns `expenses.paid_from_account_id`, `purchases.paid_from_account_id`, `platform_payouts.to_account_id` (uuid, nullable)
  - `get_account_balances(p_currency text) → jsonb` = `{ accounts: [{account_id, balance, money_in, money_out, paid_from}], unassigned_expenses, unassigned_purchases, unassigned_payouts }` or NULL without access
  - `get_account_ledger(p_account_id uuid, p_currency text, p_from date, p_to date, p_offset int, p_limit int) → jsonb` = `{ opening, closing, money_in, money_out, total, rows: [{date, source, source_id, label, counterparty, amount_in, amount_out, running_balance, notes, created_by}] }`
  - `assign_payout_bank(p_account_id uuid) → int`
  - trigger error messages `MONEY_DIRECTION_INVALID`, `MONEY_ACCOUNT_ARCHIVED`, `MONEY_PAYOUT_NOT_BANK`

- [ ] **Step 1: Confirm the live constraint name for `user_section_access.section`**

Run via the `supabase-data` MCP `execute_sql` (read-only):
```sql
SELECT conrelid::regclass, conname FROM pg_constraint
WHERE conname LIKE 'user_section_access%check' ORDER BY 1;
```
Expected: `user_section_access_section_check` and `user_section_access_level_check` per tenant. If the section one has a different name, use that name in Step 2.

- [ ] **Step 2: Edit 055 — add the `accounts` section everywhere sections are listed**

In `install_section_permissions`:

1. CREATE TABLE `user_section_access` CHECK list (line ~59): add `'accounts'` after `'payouts'`. Immediately after the `CREATE TABLE` `EXECUTE`, add (existing tenants keep the old CHECK otherwise):
```sql
  EXECUTE format('ALTER TABLE %1$I.user_section_access DROP CONSTRAINT IF EXISTS user_section_access_section_check', s);
  EXECUTE format($q$ALTER TABLE %1$I.user_section_access ADD CONSTRAINT user_section_access_section_check
    CHECK (section IN ('overview','analytics','orders','expenses','purchases','inventory','payouts','accounts',
                       'integrations','listings','messages','audit_logs','settings'))$q$, s);
```
2. `section_level_allowed` and `section_max_level`: change both `('orders','expenses','purchases','inventory','payouts')` lists to `('orders','expenses','purchases','inventory','payouts','accounts')`.
3. `role_section_default`, accountant branch: `WHEN 'payouts' THEN 1 WHEN 'accounts' THEN 1 WHEN 'settings' THEN 1`.
4. `get_my_access` array: add `'accounts'` after `'payouts'`.
5. The policy drop list (line ~242): append `'money_accounts','money_movements'`.
6. The standard 4-command `VALUES` list: add `('money_accounts', 'accounts', 1, 2, 3, 3),`.
7. Right after that loop's `END LOOP;`, add:
```sql
  -- money_movements: no UPDATE policy — a wrong movement is deleted and re-entered (060).
  IF to_regclass(format('%I.money_movements', s)) IS NOT NULL THEN
    EXECUTE format($q$CREATE POLICY money_movements_select ON %1$I.money_movements FOR SELECT
      USING (%1$I.is_tenant_member() AND (SELECT %1$I.current_user_access('accounts')) >= 1)$q$, s);
    EXECUTE format($q$CREATE POLICY money_movements_insert ON %1$I.money_movements FOR INSERT
      WITH CHECK (%1$I.is_tenant_member() AND (SELECT %1$I.current_user_access('accounts')) >= 2)$q$, s);
    EXECUTE format($q$CREATE POLICY money_movements_delete ON %1$I.money_movements FOR DELETE
      USING (%1$I.is_tenant_member() AND (SELECT %1$I.current_user_access('accounts')) >= 3)$q$, s);
  END IF;
```
Add a header comment line to 055: `-- 2026-11-26: + 'accounts' section and money_accounts/money_movements policies (060). Re-apply before 060.`

- [ ] **Step 3: Write `060_money_accounts.sql`**

```sql
-- supabase/migrations/060_money_accounts.sql
-- ============================================================
-- 060 — money accounts, movements, partner capital
-- Design: docs/superpowers/specs/2026-11-26-money-accounts-design.md
--
-- public.install_money_accounts(schema) does everything for ONE tenant
-- schema; run on every tenant below and called by provision_tenant_schema()
-- (005) just before install_section_permissions.
--
-- APPLY ORDER: re-apply 055 (adds the 'accounts' section + policies for the
-- tables created here) → this file → re-apply 005.
--
-- No literal percent signs inside format() strings (they would need %%):
-- prefix tests use left()/strpos(), as 054 does.
-- ============================================================

CREATE OR REPLACE FUNCTION public.install_money_accounts(schema_name text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $inst$
DECLARE
  s text := schema_name;
BEGIN
  -- ── 1. tables ───────────────────────────────────────────────────────
  EXECUTE format($q$
    CREATE TABLE IF NOT EXISTS %1$I.money_accounts (
      id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      name            text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
      kind            text NOT NULL CHECK (kind IN ('bank','credit_card','platform','partner')),
      platform        text CHECK (platform IN ('ebay','amazon')),
      opening_balance numeric(12,2) NOT NULL DEFAULT 0,
      opening_date    date,
      archived        boolean NOT NULL DEFAULT false,
      created_by      uuid REFERENCES %1$I.profiles(id) ON DELETE SET NULL,
      created_at      timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT money_accounts_platform_kind CHECK ((kind = 'platform') = (platform IS NOT NULL))
    )$q$, s);
  EXECUTE format('CREATE UNIQUE INDEX IF NOT EXISTS idx_money_accounts_platform ON %1$I.money_accounts (platform) WHERE platform IS NOT NULL', s);

  EXECUTE format($q$
    CREATE TABLE IF NOT EXISTS %1$I.money_movements (
      id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      date            date NOT NULL,
      amount          numeric(12,2) NOT NULL CHECK (amount > 0),
      type            text NOT NULL CHECK (type IN ('card_payment','contribution','withdrawal','transfer')),
      from_account_id uuid NOT NULL REFERENCES %1$I.money_accounts(id) ON DELETE RESTRICT,
      to_account_id   uuid NOT NULL REFERENCES %1$I.money_accounts(id) ON DELETE RESTRICT,
      notes           text CHECK (notes IS NULL OR length(notes) <= 500),
      created_by      uuid REFERENCES %1$I.profiles(id) ON DELETE SET NULL,
      created_at      timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT money_movements_distinct CHECK (from_account_id <> to_account_id)
    )$q$, s);
  EXECUTE format('CREATE INDEX IF NOT EXISTS idx_money_movements_from ON %1$I.money_movements (from_account_id, date)', s);
  EXECUTE format('CREATE INDEX IF NOT EXISTS idx_money_movements_to ON %1$I.money_movements (to_account_id, date)', s);

  EXECUTE format('ALTER TABLE %1$I.money_accounts ENABLE ROW LEVEL SECURITY', s);
  EXECUTE format('ALTER TABLE %1$I.money_movements ENABLE ROW LEVEL SECURITY', s);
  EXECUTE format('GRANT SELECT, INSERT, UPDATE ON %1$I.money_accounts TO authenticated', s);
  EXECUTE format('GRANT SELECT, INSERT, DELETE ON %1$I.money_movements TO authenticated', s);
  EXECUTE format('REVOKE ALL ON %1$I.money_accounts FROM anon', s);
  EXECUTE format('REVOKE ALL ON %1$I.money_movements FROM anon', s);

  -- Seed one platform account per platform (idempotent).
  EXECUTE format($q$
    INSERT INTO %1$I.money_accounts (name, kind, platform)
    SELECT v.name, 'platform', v.platform
    FROM (VALUES ('eBay', 'ebay'), ('Amazon', 'amazon')) AS v(name, platform)
    WHERE NOT EXISTS (SELECT 1 FROM %1$I.money_accounts m WHERE m.platform = v.platform)$q$, s);

  -- ── 2. FK columns on existing tables ────────────────────────────────
  EXECUTE format('ALTER TABLE %1$I.expenses ADD COLUMN IF NOT EXISTS paid_from_account_id uuid REFERENCES %1$I.money_accounts(id) ON DELETE RESTRICT', s);
  EXECUTE format('ALTER TABLE %1$I.purchases ADD COLUMN IF NOT EXISTS paid_from_account_id uuid REFERENCES %1$I.money_accounts(id) ON DELETE RESTRICT', s);
  EXECUTE format('ALTER TABLE %1$I.platform_payouts ADD COLUMN IF NOT EXISTS to_account_id uuid REFERENCES %1$I.money_accounts(id) ON DELETE RESTRICT', s);
  EXECUTE format('CREATE INDEX IF NOT EXISTS idx_expenses_paid_from ON %1$I.expenses (paid_from_account_id)', s);
  EXECUTE format('CREATE INDEX IF NOT EXISTS idx_purchases_paid_from ON %1$I.purchases (paid_from_account_id)', s);
  EXECUTE format('CREATE INDEX IF NOT EXISTS idx_platform_payouts_to_account ON %1$I.platform_payouts (to_account_id)', s);

  -- ── 3. triggers ─────────────────────────────────────────────────────
  EXECUTE format($q$
    CREATE OR REPLACE FUNCTION %1$I.money_direction_ok(p_type text, p_from text, p_to text)
    RETURNS boolean LANGUAGE sql IMMUTABLE AS $f$
      SELECT CASE p_type
        WHEN 'card_payment' THEN p_from = 'bank' AND p_to = 'credit_card'
        WHEN 'contribution' THEN p_from = 'partner' AND p_to IN ('bank', 'credit_card')
        WHEN 'withdrawal'   THEN p_from = 'bank' AND p_to = 'partner'
        WHEN 'transfer'     THEN p_from = 'bank' AND p_to = 'bank'
        ELSE false
      END
    $f$$q$, s);

  EXECUTE format($q$
    CREATE OR REPLACE FUNCTION %1$I.money_movements_validate()
    RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = %1$I AS $f$
    DECLARE f money_accounts; t money_accounts;
    BEGIN
      SELECT * INTO f FROM money_accounts WHERE id = NEW.from_account_id;
      SELECT * INTO t FROM money_accounts WHERE id = NEW.to_account_id;
      IF f.archived OR t.archived THEN
        RAISE EXCEPTION 'MONEY_ACCOUNT_ARCHIVED' USING ERRCODE = 'check_violation';
      END IF;
      IF NOT money_direction_ok(NEW.type, f.kind, t.kind) THEN
        RAISE EXCEPTION 'MONEY_DIRECTION_INVALID' USING ERRCODE = 'check_violation';
      END IF;
      RETURN NEW;
    END
    $f$$q$, s);
  EXECUTE format('DROP TRIGGER IF EXISTS money_movements_validate ON %1$I.money_movements', s);
  EXECUTE format('CREATE TRIGGER money_movements_validate BEFORE INSERT ON %1$I.money_movements FOR EACH ROW EXECUTE FUNCTION %1$I.money_movements_validate()', s);

  EXECUTE format($q$
    CREATE OR REPLACE FUNCTION %1$I.platform_payouts_validate_bank()
    RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = %1$I AS $f$
    BEGIN
      IF NEW.to_account_id IS NOT NULL
         AND (SELECT kind FROM money_accounts WHERE id = NEW.to_account_id) IS DISTINCT FROM 'bank' THEN
        RAISE EXCEPTION 'MONEY_PAYOUT_NOT_BANK' USING ERRCODE = 'check_violation';
      END IF;
      RETURN NEW;
    END
    $f$$q$, s);
  EXECUTE format('DROP TRIGGER IF EXISTS platform_payouts_validate_bank ON %1$I.platform_payouts', s);
  EXECUTE format('CREATE TRIGGER platform_payouts_validate_bank BEFORE INSERT OR UPDATE OF to_account_id ON %1$I.platform_payouts FOR EACH ROW EXECUTE FUNCTION %1$I.platform_payouts_validate_bank()', s);

  -- eBay Finances charges (058, external_ref 'ebay:<id>') are paid from the eBay balance.
  EXECUTE format($q$
    CREATE OR REPLACE FUNCTION %1$I.expenses_default_paid_from()
    RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = %1$I AS $f$
    BEGIN
      IF NEW.paid_from_account_id IS NULL AND left(coalesce(NEW.external_ref, ''), 5) = 'ebay:' THEN
        NEW.paid_from_account_id := (SELECT id FROM money_accounts WHERE platform = 'ebay');
      END IF;
      RETURN NEW;
    END
    $f$$q$, s);
  EXECUTE format('DROP TRIGGER IF EXISTS expenses_default_paid_from ON %1$I.expenses', s);
  EXECUTE format('CREATE TRIGGER expenses_default_paid_from BEFORE INSERT ON %1$I.expenses FOR EACH ROW EXECUTE FUNCTION %1$I.expenses_default_paid_from()', s);

  EXECUTE format($q$
    UPDATE %1$I.expenses SET paid_from_account_id = (SELECT id FROM %1$I.money_accounts WHERE platform = 'ebay')
    WHERE paid_from_account_id IS NULL AND left(coalesce(external_ref, ''), 5) = 'ebay:'$q$, s);

  -- ── 4. platform-expense rule on the Home card RPCs ──────────────────
  -- An expense counts against a platform if it is paid from that platform's
  -- account, or has no Paid-from and names the platform (the old 045/054 rule).
  EXECUTE format($q$
    CREATE OR REPLACE FUNCTION %1$I.get_platform_running_balance(p_to date, p_currency text)
    RETURNS TABLE (platform text, earned numeric, expenses numeric, transferred numeric)
    LANGUAGE sql STABLE SET search_path = %1$I AS $f$
      SELECT
        pl.platform,
        coalesce((SELECT sum(s.total_amount + coalesce(s.shipping_charged, 0) - coalesce(s.advertising_fee, 0)
                             - coalesce(s.shipping_cost, 0) - coalesce(s.platform_fee, 0))
                  FROM sales s
                  WHERE s.platform = pl.platform AND s.currency = p_currency
                    AND s.status NOT IN ('returned', 'cancelled')
                    AND (p_to IS NULL OR s.date <= p_to)), 0),
        coalesce((SELECT sum(e.amount)
                  FROM expenses e
                  WHERE e.currency = p_currency
                    AND (p_to IS NULL OR e.date <= p_to)
                    AND (e.paid_from_account_id = (SELECT m.id FROM money_accounts m WHERE m.platform = pl.platform)
                         OR (e.paid_from_account_id IS NULL
                             AND (strpos(lower(coalesce(e.vendor, '')), pl.platform) > 0
                                  OR strpos(lower(coalesce(e.title, '')), pl.platform) > 0)))), 0),
        coalesce((SELECT sum(pp.amount)
                  FROM platform_payouts pp
                  WHERE pp.platform = pl.platform AND pp.currency = p_currency
                    AND (p_to IS NULL OR pp.date <= p_to)), 0)
      FROM (VALUES ('ebay'), ('amazon')) AS pl(platform)
      WHERE EXISTS (SELECT 1 FROM sales s WHERE s.platform = pl.platform AND s.currency = p_currency);
    $f$$q$, s);
  EXECUTE format('GRANT EXECUTE ON FUNCTION %1$I.get_platform_running_balance(date, text) TO authenticated', s);

  EXECUTE format($q$
    CREATE OR REPLACE FUNCTION %1$I.get_expenses_overview(p_from date, p_to date, p_currency text)
    RETURNS jsonb LANGUAGE sql STABLE SET search_path = %1$I AS $f$
      WITH filtered AS (
        SELECT * FROM expenses
        WHERE currency = p_currency
          AND (p_from IS NULL OR date >= p_from)
          AND (p_to IS NULL OR date <= p_to)
      ),
      by_category AS (SELECT category, sum(amount) AS amount FROM filtered GROUP BY category),
      monthly AS (SELECT to_char(date, 'YYYY-MM') AS month, sum(amount) AS amount FROM filtered GROUP BY 1),
      platform_sub AS (
        SELECT pl.platform, coalesce(sum(f.amount), 0) AS amount
        FROM (VALUES ('ebay'), ('amazon')) AS pl(platform)
        LEFT JOIN filtered f
          ON f.paid_from_account_id = (SELECT m.id FROM money_accounts m WHERE m.platform = pl.platform)
          OR (f.paid_from_account_id IS NULL
              AND (strpos(lower(coalesce(f.vendor, '')), pl.platform) > 0
                   OR strpos(lower(coalesce(f.title, '')), pl.platform) > 0))
        GROUP BY pl.platform
      )
      SELECT jsonb_build_object(
        'total', (SELECT coalesce(sum(amount), 0) FROM filtered),
        'vatPaid', (SELECT coalesce(sum(vat_amount), 0) FROM filtered),
        'byCategory', (SELECT coalesce(jsonb_agg(jsonb_build_object('category', category, 'amount', amount) ORDER BY amount DESC), '[]'::jsonb) FROM by_category),
        'monthlyExpenses', (SELECT coalesce(jsonb_agg(jsonb_build_object('month', month, 'amount', amount) ORDER BY month), '[]'::jsonb) FROM monthly),
        'platformSubtotal', (SELECT coalesce(jsonb_agg(jsonb_build_object('platform', platform, 'amount', amount)), '[]'::jsonb) FROM platform_sub)
      );
    $f$$q$, s);
  EXECUTE format('GRANT EXECUTE ON FUNCTION %1$I.get_expenses_overview(date, date, text) TO authenticated', s);

  -- ── 5. ledger + balances ────────────────────────────────────────────
  -- Every entry touching one account, raw direction (amount_in / amount_out).
  -- Internal: only the definer RPCs below call it.
  EXECUTE format($q$
    CREATE OR REPLACE FUNCTION %1$I.money_account_entries(p_account_id uuid, p_currency text)
    RETURNS TABLE (entry_date date, created_at timestamptz, source text, source_id uuid, label text,
                   counterparty text, amount_in numeric, amount_out numeric, notes text, created_by uuid)
    LANGUAGE sql STABLE SET search_path = %1$I AS $f$
      WITH a AS (SELECT * FROM money_accounts WHERE id = p_account_id),
      raw (entry_date, created_at, source, source_id, label, counterparty, amount_in, amount_out, notes, created_by) AS (
        SELECT m.date, m.created_at, 'movement', m.id, m.type, o.name, m.amount, 0::numeric, m.notes, m.created_by
        FROM a JOIN money_movements m ON m.to_account_id = a.id JOIN money_accounts o ON o.id = m.from_account_id
        UNION ALL
        SELECT m.date, m.created_at, 'movement', m.id, m.type, o.name, 0, m.amount, m.notes, m.created_by
        FROM a JOIN money_movements m ON m.from_account_id = a.id JOIN money_accounts o ON o.id = m.to_account_id
        UNION ALL
        SELECT pp.date, pp.created_at, 'payout', pp.id, 'Payout',
               CASE pp.platform WHEN 'ebay' THEN 'eBay' ELSE 'Amazon' END, pp.amount, 0, pp.notes, pp.created_by
        FROM a JOIN platform_payouts pp ON pp.to_account_id = a.id
        WHERE pp.currency = p_currency
        UNION ALL
        SELECT pp.date, pp.created_at, 'payout', pp.id, 'Payout', b.name, 0, pp.amount, pp.notes, pp.created_by
        FROM a JOIN platform_payouts pp ON a.kind = 'platform' AND pp.platform = a.platform
        LEFT JOIN money_accounts b ON b.id = pp.to_account_id
        WHERE pp.currency = p_currency
        UNION ALL
        SELECT e.date, e.created_at, 'expense', e.id, e.title, e.vendor,
               greatest(-e.amount, 0), greatest(e.amount, 0), NULL, e.created_by
        FROM a JOIN expenses e
          ON e.paid_from_account_id = a.id
          OR (a.kind = 'platform' AND e.paid_from_account_id IS NULL
              AND (strpos(lower(coalesce(e.vendor, '')), a.platform) > 0
                   OR strpos(lower(coalesce(e.title, '')), a.platform) > 0))
        WHERE e.currency = p_currency
        UNION ALL
        SELECT p.date, p.created_at, 'purchase', p.id, p.product_name, p.vendor, 0, p.total_amount, NULL, p.created_by
        FROM a JOIN purchases p ON p.paid_from_account_id = a.id
        WHERE p.currency = p_currency
        UNION ALL
        SELECT s.date, max(s.created_at), 'sales', NULL::uuid, 'Sales earned',
               count(*) || CASE WHEN count(*) = 1 THEN ' order' ELSE ' orders' END,
               greatest(sum(n.net), 0), greatest(-sum(n.net), 0), NULL::text, NULL::uuid
        FROM a JOIN sales s ON a.kind = 'platform' AND s.platform = a.platform
        CROSS JOIN LATERAL (SELECT s.total_amount + coalesce(s.shipping_charged, 0) - coalesce(s.advertising_fee, 0)
                                   - coalesce(s.shipping_cost, 0) - coalesce(s.platform_fee, 0) AS net) n
        WHERE s.currency = p_currency AND s.status NOT IN ('returned', 'cancelled')
        GROUP BY s.date
      )
      SELECT r.* FROM raw r, a
      WHERE a.opening_date IS NULL OR r.entry_date >= a.opening_date
    $f$$q$, s);
  EXECUTE format('REVOKE ALL ON FUNCTION %1$I.money_account_entries(uuid, text) FROM PUBLIC, anon, authenticated', s);

  -- Balance sign: bank/platform +in −out; credit_card (owed) and partner (net contributed) −in +out.
  EXECUTE format($q$
    CREATE OR REPLACE FUNCTION %1$I.get_account_ledger(p_account_id uuid, p_currency text, p_from date, p_to date,
                                                       p_offset int, p_limit int)
    RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = %1$I AS $f$
    DECLARE acct money_accounts; v_sign int; result jsonb;
    BEGIN
      IF current_user_access('accounts') < 1 THEN RETURN NULL; END IF;
      SELECT * INTO acct FROM money_accounts WHERE id = p_account_id;
      IF NOT FOUND THEN RETURN NULL; END IF;
      v_sign := CASE WHEN acct.kind IN ('bank', 'platform') THEN 1 ELSE -1 END;

      WITH e AS (
        SELECT x.*, (x.amount_in - x.amount_out) * v_sign AS delta
        FROM money_account_entries(p_account_id, p_currency) x
      ),
      run AS (
        SELECT e.*, acct.opening_balance + sum(e.delta) OVER (
                 ORDER BY e.entry_date, e.created_at, e.source_id ROWS UNBOUNDED PRECEDING) AS running_balance
        FROM e
      ),
      period AS (
        SELECT * FROM run
        WHERE (p_from IS NULL OR entry_date >= p_from) AND (p_to IS NULL OR entry_date <= p_to)
      ),
      pg AS (
        SELECT * FROM period
        ORDER BY entry_date DESC, created_at DESC, source_id DESC
        OFFSET greatest(coalesce(p_offset, 0), 0) LIMIT least(greatest(coalesce(p_limit, 50), 1), 200)
      )
      SELECT jsonb_build_object(
        'opening', acct.opening_balance + coalesce((SELECT sum(delta) FROM e WHERE p_from IS NOT NULL AND entry_date < p_from), 0),
        'closing', acct.opening_balance + coalesce((SELECT sum(delta) FROM e WHERE p_to IS NULL OR entry_date <= p_to), 0),
        'money_in', coalesce((SELECT sum(amount_in) FROM period), 0),
        'money_out', coalesce((SELECT sum(amount_out) FROM period), 0),
        'total', (SELECT count(*) FROM period),
        'rows', coalesce((SELECT jsonb_agg(jsonb_build_object(
                   'date', entry_date, 'source', source, 'source_id', source_id, 'label', label,
                   'counterparty', counterparty, 'amount_in', amount_in, 'amount_out', amount_out,
                   'running_balance', running_balance, 'notes', notes, 'created_by', created_by)
                   ORDER BY entry_date DESC, created_at DESC, source_id DESC) FROM pg), '[]'::jsonb)
      ) INTO result;
      RETURN result;
    END
    $f$$q$, s);

  EXECUTE format($q$
    CREATE OR REPLACE FUNCTION %1$I.get_account_balances(p_currency text)
    RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = %1$I AS $f$
    BEGIN
      IF current_user_access('accounts') < 1 THEN RETURN NULL; END IF;
      RETURN jsonb_build_object(
        'accounts', coalesce((
          SELECT jsonb_agg(jsonb_build_object(
                   'account_id', a.id,
                   'balance', a.opening_balance + coalesce(t.delta, 0),
                   'money_in', coalesce(t.mi, 0),
                   'money_out', coalesce(t.mo, 0),
                   'paid_from', coalesce(t.pf, 0)))
          FROM money_accounts a
          LEFT JOIN LATERAL (
            SELECT sum((x.amount_in - x.amount_out) * CASE WHEN a.kind IN ('bank', 'platform') THEN 1 ELSE -1 END) AS delta,
                   sum(x.amount_in) AS mi,
                   sum(x.amount_out) AS mo,
                   sum(x.amount_out - x.amount_in) FILTER (WHERE x.source IN ('expense', 'purchase')) AS pf
            FROM money_account_entries(a.id, p_currency) x
          ) t ON true), '[]'::jsonb),
        'unassigned_expenses', (SELECT count(*) FROM expenses WHERE paid_from_account_id IS NULL),
        'unassigned_purchases', (SELECT count(*) FROM purchases WHERE paid_from_account_id IS NULL),
        'unassigned_payouts', (SELECT count(*) FROM platform_payouts WHERE to_account_id IS NULL)
      );
    END
    $f$$q$, s);

  EXECUTE format($q$
    CREATE OR REPLACE FUNCTION %1$I.assign_payout_bank(p_account_id uuid)
    RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path = %1$I AS $f$
    DECLARE n int;
    BEGIN
      IF current_user_access('accounts') < 2 THEN
        RAISE EXCEPTION 'insufficient_privilege' USING ERRCODE = 'insufficient_privilege';
      END IF;
      IF (SELECT kind FROM money_accounts WHERE id = p_account_id AND NOT archived) IS DISTINCT FROM 'bank' THEN
        RAISE EXCEPTION 'MONEY_PAYOUT_NOT_BANK' USING ERRCODE = 'check_violation';
      END IF;
      UPDATE platform_payouts SET to_account_id = p_account_id WHERE to_account_id IS NULL;
      GET DIAGNOSTICS n = ROW_COUNT;
      RETURN n;
    END
    $f$$q$, s);

  EXECUTE format('REVOKE ALL ON FUNCTION %1$I.get_account_ledger(uuid, text, date, date, int, int) FROM PUBLIC, anon', s);
  EXECUTE format('GRANT EXECUTE ON FUNCTION %1$I.get_account_ledger(uuid, text, date, date, int, int) TO authenticated, service_role', s);
  EXECUTE format('REVOKE ALL ON FUNCTION %1$I.get_account_balances(text) FROM PUBLIC, anon', s);
  EXECUTE format('GRANT EXECUTE ON FUNCTION %1$I.get_account_balances(text) TO authenticated, service_role', s);
  EXECUTE format('REVOKE ALL ON FUNCTION %1$I.assign_payout_bank(uuid) FROM PUBLIC, anon', s);
  EXECUTE format('GRANT EXECUTE ON FUNCTION %1$I.assign_payout_bank(uuid) TO authenticated, service_role', s);

  -- ── 6. Re-apply section permissions (policies for the new tables, and
  --       re-wraps the two overview RPCs replaced in step 4) ──
  IF to_regprocedure('public.install_section_permissions(text)') IS NOT NULL THEN
    PERFORM public.install_section_permissions(schema_name);
  END IF;
END
$inst$;

COMMENT ON FUNCTION public.install_money_accounts(text) IS
  'Money accounts / movements / partner capital (060). Idempotent; called by 060 and provision_tenant_schema().';
REVOKE ALL ON FUNCTION public.install_money_accounts(text) FROM PUBLIC, anon, authenticated;

SELECT public.run_on_all_tenant_schemas($$
  SELECT public.install_money_accounts('{{schema}}');
$$);
```

Why step 6 works for the replaced RPCs: 055's wrapper loop skips a function whose body already contains `<name>__impl`. `CREATE OR REPLACE` above replaced the guarded wrapper with a plain body, so the loop drops the stale `__impl`, renames the new body to `__impl` and re-wraps it.

- [ ] **Step 4: Hook 060 into provisioning**

In `005_tenant_provisioning.sql`, directly above the existing block at line ~1460 (`-- Must run after every table/function above exists…` / `install_section_permissions`), insert:
```sql
  -- Money accounts (060). Before install_section_permissions, which writes
  -- the RLS for its tables and re-wraps the overview RPCs it replaces.
  IF to_regprocedure('public.install_money_accounts(text)') IS NOT NULL THEN
    PERFORM public.install_money_accounts(schema_name);
  END IF;
```

- [ ] **Step 5: Write the integration test (runs after apply, in Task 2)**

`src/app/dashboard/accounts/moneyAccounts.integration.test.ts` — copy the env-loading header (lines 1-28) verbatim from `src/lib/permissions/sectionPermissions.integration.test.ts`, then:
```ts
const SCHEMA = "tenant_boughtopia";

describe("060 money accounts (live)", () => {
  const client = createServiceClientForTenant(SCHEMA);
  const created: { table: string; id: string }[] = [];

  afterAll(async () => {
    for (const { table, id } of created.reverse()) await client.from(table).delete().eq("id", id);
  });

  async function account(name: string, kind: string) {
    const { data, error } = await client.from("money_accounts").insert({ name, kind, opening_balance: 0 }).select().single();
    expect(error).toBeNull();
    created.push({ table: "money_accounts", id: data!.id });
    return data!;
  }

  it("seeds exactly one eBay and one Amazon platform account", async () => {
    const { data } = await client.from("money_accounts").select("platform").eq("kind", "platform");
    expect((data ?? []).map((r) => r.platform).sort()).toEqual(["amazon", "ebay"]);
  });

  it("accepts a valid card payment and rejects a wrong direction", async () => {
    const bank = await account("ITEST bank", "bank");
    const card = await account("ITEST card", "credit_card");
    const ok = await client.from("money_movements")
      .insert({ date: "2026-11-01", amount: 10, type: "card_payment", from_account_id: bank.id, to_account_id: card.id })
      .select().single();
    expect(ok.error).toBeNull();
    created.push({ table: "money_movements", id: ok.data!.id });

    const bad = await client.from("money_movements")
      .insert({ date: "2026-11-01", amount: 10, type: "card_payment", from_account_id: card.id, to_account_id: bank.id });
    expect(bad.error?.message).toContain("MONEY_DIRECTION_INVALID");
  });

  it("the guarded RPCs return NULL to the service role (no auth.uid → access 0)", async () => {
    const { data, error } = await client.rpc("get_account_balances", { p_currency: "EUR" });
    expect(error).toBeNull();
    expect(data).toBeNull();
  });
});
```

- [ ] **Step 6: Update `supabase/SKILL.md`**

Add a file-map row: `060_money_accounts.sql` — `install_money_accounts(schema)`: `money_accounts`/`money_movements`, `paid_from_account_id` (expenses, purchases), `platform_payouts.to_account_id`, eBay-charge default trigger, platform-expense rule in `get_platform_running_balance`/`get_expenses_overview`, `get_account_balances`/`get_account_ledger`/`assign_payout_bank`. Apply order: 055 → 060 → 005. Status ⏳ not applied. Add a Gotcha: "`get_platform_running_balance` and `get_expenses_overview` are now owned by 060's installer — a future change to either goes in a new installer step, not in 045/054."

- [ ] **Step 7: Commit**
```bash
git add supabase/migrations/055_section_permissions.sql supabase/migrations/060_money_accounts.sql supabase/migrations/005_tenant_provisioning.sql supabase/SKILL.md src/app/dashboard/accounts/moneyAccounts.integration.test.ts
git commit -m "feat(accounts): migration 060 money accounts + accounts section

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 2: Apply to the live database (user-confirmed)

**Files:** `supabase/SKILL.md` (status), none else.

- [ ] **Step 1: Ask the user before writing to the live database.** Applying migrations is outward-facing. State: "Apply 055 (re-apply), 060, 005 (re-apply) to Project B — all tenant schemas?" Wait for yes.
- [ ] **Step 2: Apply in order** with the `supabase-data` MCP `execute_sql`, passing each whole file: `055_section_permissions.sql`, then `060_money_accounts.sql`, then `005_tenant_provisioning.sql`.
- [ ] **Step 3: Verify**
```sql
SELECT n.nspname, count(*) FILTER (WHERE c.relname = 'money_accounts') AS acc,
       count(*) FILTER (WHERE c.relname = 'money_movements') AS mov
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname LIKE 'tenant_%' AND c.relname IN ('money_accounts','money_movements') GROUP BY 1;
SELECT schemaname, tablename, policyname FROM pg_policies WHERE tablename IN ('money_accounts','money_movements') ORDER BY 1,2,3;
```
Expected: every tenant has both tables; each has `money_accounts_{select,insert,update,delete}` and `money_movements_{select,insert,delete}`.
- [ ] **Step 4: Run** `npm run test:integration -- moneyAccounts` → PASS. Also re-run `npm run test:integration -- sectionPermissions` → PASS after Task 3 (it compares against `ROLE_DEFAULTS`; note it here and re-run after Task 3).
- [ ] **Step 5:** Mark 060 ✅ (date) in `supabase/SKILL.md`; commit `docs(supabase): 060 applied live`.

---

### Task 3: Types + `accounts` permission section

**Files:**
- Modify: `src/types/index.ts`
- Modify: `src/lib/permissions/sections.ts`, `src/lib/permissions/sections.test.ts`
- Modify: `src/components/layout/Sidebar.tsx`
- Modify: wherever `AuditEntity` labels are mapped (`grep -rn "AuditEntity" src` — tsc will flag any `Record<AuditEntity, …>`)

**Interfaces:**
- Produces: types below; `Section` includes `"accounts"`; `AuditEntity` includes `"money_account" | "money_movement"`.

- [ ] **Step 1: Update the sections test first**

In `sections.test.ts`: the grid-order test becomes 13 sections with `"accounts"` after `"payouts"` (rename the test "has the 13 sections in grid order"); add `expect(levels.accounts).toEqual([0, 1, 2, 3]);`; the accountant expectation gains `accounts: 1`; add `expect(sectionForPath("/dashboard/accounts/abc")).toBe("accounts");`.

- [ ] **Step 2: Run** `npx jest src/lib/permissions/sections.test.ts` → FAIL (accounts missing).

- [ ] **Step 3: Implement**

`sections.ts`: add `| "accounts"` to `Section` (after `"payouts"`); add to `SECTIONS` right after the payouts entry:
```ts
  { key: "accounts", label: "Accounts", levels: [0, 1, 2, 3], routes: ["/dashboard/accounts"], description: "Bank, card, platform and partner balances" },
```
accountant default: `payouts: 1, accounts: 1,`.

`src/types/index.ts` — append after `PlatformPayout`:
```ts
export type MoneyAccountKind = "bank" | "credit_card" | "platform" | "partner";
export type MoneyMovementType = "card_payment" | "contribution" | "withdrawal" | "transfer";

export interface MoneyAccount {
  id: string;
  name: string;
  kind: MoneyAccountKind;
  platform: "ebay" | "amazon" | null;
  opening_balance: number;
  /** Balance is `opening_balance` as of this date; null = all history (platform accounts). */
  opening_date: string | null;
  archived: boolean;
  created_by: string | null;
  created_at: string;
}

export interface MoneyMovement {
  id: string;
  date: string;
  amount: number;
  type: MoneyMovementType;
  from_account_id: string;
  to_account_id: string;
  notes: string | null;
  created_by: string | null;
  created_at: string;
}

/** One account in get_account_balances (060). card = owed, partner = net contributed. */
export interface AccountBalance {
  account_id: string;
  balance: number;
  money_in: number;
  money_out: number;
  /** Expenses + purchases paid from this account (partner: "paid personally"). */
  paid_from: number;
}

export interface AccountBalancesResult {
  accounts: AccountBalance[];
  unassigned_expenses: number;
  unassigned_purchases: number;
  unassigned_payouts: number;
}

export type LedgerSource = "movement" | "payout" | "expense" | "purchase" | "sales";

export interface LedgerRow {
  key: string;
  date: string;
  source: LedgerSource;
  source_id: string | null;
  label: string;
  counterparty: string | null;
  amount_in: number;
  amount_out: number;
  running_balance: number;
  notes: string | null;
  created_by: string | null;
}

export interface AccountLedger {
  opening: number;
  closing: number;
  money_in: number;
  money_out: number;
  total: number;
  rows: LedgerRow[];
}
```
Add `to_account_id?: string | null; // 060` to `PlatformPayout`, and `paid_from_account_id?: string | null; // 060 money_accounts.id` to `Expense` and `Purchase` (optional so existing test fixtures stay valid; the DB always returns it).

`AuditEntity`: append `| "money_account" | "money_movement"`; add labels "Account"/"Account movement" wherever tsc reports a `Record<AuditEntity, …>`.

`Sidebar.tsx`: import `Landmark` from `lucide-react`; add after the Payouts item:
```tsx
  {
    label: "Accounts",
    href: "/dashboard/accounts",
    Icon: Landmark,
    section: "accounts",
  },
```

- [ ] **Step 4: Run** `npx jest src/lib/permissions` → PASS.

- [ ] **Step 5: Commit** (`feat(accounts): accounts section, money types, sidebar entry`). Then re-run `npm run test:integration -- sectionPermissions` if Task 2 is done.

---

### Task 4: Shared money-accounts utils, slice and hook

**Files:**
- Create: `src/lib/utils/moneyAccounts.ts`, `src/lib/utils/moneyAccounts.test.ts`
- Create: `src/store/slices/moneyAccountsSlice.ts`, `src/store/slices/moneyAccountsSlice.test.ts`
- Modify: `src/store/store.ts` (register `moneyAccounts`)
- Create: `src/components/accounts/useMoneyAccounts.ts`

**Interfaces:**
- Consumes: types from Task 3.
- Produces:
  - `KIND_LABELS: Record<MoneyAccountKind,string>`, `KIND_ORDER: MoneyAccountKind[]`
  - `paidFromOptions(accounts, { excludePlatform?: boolean; currentId?: string | null }): { value: string; label: string }[]`
  - `pickDefaultPaidFrom(lastUsed: string | null, accounts: MoneyAccount[], opts: { excludePlatform?: boolean }): string`
  - `readLastPaidFrom(feature: "expenses" | "purchases"): string | null`, `rememberPaidFrom(feature, id: string): void`
  - `parseBalances(raw: unknown): AccountBalancesResult`
  - slice `state.moneyAccounts = { items, balances: Record<string, AccountBalance>, unassigned: { expenses, purchases, payouts }, loaded, balancesLoaded, isFetching, error }`; thunks `fetchMoneyAccounts()`, `fetchAccountBalances(currency: string)`; action `accountSaved(MoneyAccount)`; constants `MONEY_ACCOUNTS_LOAD_ERROR`, `BALANCES_LOAD_ERROR`
  - `useMoneyAccounts(): { accounts: MoneyAccount[]; loaded: boolean; canSee: boolean; nameOf: (id: string | null | undefined) => string }`

- [ ] **Step 1: Write the failing util test** `src/lib/utils/moneyAccounts.test.ts`:
```ts
import type { MoneyAccount } from "@/types";
import { paidFromOptions, pickDefaultPaidFrom, parseBalances } from "./moneyAccounts";

const acct = (id: string, name: string, kind: MoneyAccount["kind"], archived = false): MoneyAccount => ({
  id, name, kind, archived, platform: kind === "platform" ? "ebay" : null,
  opening_balance: 0, opening_date: null, created_by: null, created_at: "2026-11-01T00:00:00Z",
});
const ACCOUNTS = [
  acct("p1", "Aamir", "partner"), acct("c1", "Visa", "credit_card"), acct("b1", "Sparkasse", "bank"),
  acct("e1", "eBay", "platform"), acct("old", "Old bank", "bank", true),
];

describe("paidFromOptions", () => {
  it("orders by kind then name and hides archived accounts", () => {
    expect(paidFromOptions(ACCOUNTS, {}).map((o) => o.value)).toEqual(["b1", "c1", "e1", "p1"]);
  });
  it("labels with the kind", () => {
    expect(paidFromOptions(ACCOUNTS, {})[1].label).toBe("Visa · Credit card");
  });
  it("can exclude platform accounts", () => {
    expect(paidFromOptions(ACCOUNTS, { excludePlatform: true }).map((o) => o.value)).toEqual(["b1", "c1", "p1"]);
  });
  it("keeps the current archived account so an edit still shows it", () => {
    expect(paidFromOptions(ACCOUNTS, { currentId: "old" }).map((o) => o.value)).toContain("old");
  });
});

describe("pickDefaultPaidFrom", () => {
  it("uses the last-used account when it is still selectable", () => {
    expect(pickDefaultPaidFrom("c1", ACCOUNTS, {})).toBe("c1");
  });
  it("falls back to unassigned for an archived, unknown or excluded last-used id", () => {
    expect(pickDefaultPaidFrom("old", ACCOUNTS, {})).toBe("");
    expect(pickDefaultPaidFrom("nope", ACCOUNTS, {})).toBe("");
    expect(pickDefaultPaidFrom("e1", ACCOUNTS, { excludePlatform: true })).toBe("");
    expect(pickDefaultPaidFrom(null, ACCOUNTS, {})).toBe("");
  });
});

describe("parseBalances", () => {
  it("coerces numeric strings and defaults missing counts", () => {
    expect(parseBalances({ accounts: [{ account_id: "b1", balance: "12.50", money_in: 20, money_out: "7.5", paid_from: null }] }))
      .toEqual({
        accounts: [{ account_id: "b1", balance: 12.5, money_in: 20, money_out: 7.5, paid_from: 0 }],
        unassigned_expenses: 0, unassigned_purchases: 0, unassigned_payouts: 0,
      });
  });
  it("returns an empty result for null", () => {
    expect(parseBalances(null).accounts).toEqual([]);
  });
});
```

- [ ] **Step 2: Run** `npx jest src/lib/utils/moneyAccounts.test.ts` → FAIL (module not found).

- [ ] **Step 3: Implement `src/lib/utils/moneyAccounts.ts`**
```ts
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
  if (typeof window === "undefined" || !id) return;
  try {
    window.localStorage.setItem(storageKey(feature), id);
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
      }),
    ),
    unassigned_expenses: num(obj.unassigned_expenses),
    unassigned_purchases: num(obj.unassigned_purchases),
    unassigned_payouts: num(obj.unassigned_payouts),
  };
}
```

- [ ] **Step 4: Run** the util test → PASS.

- [ ] **Step 5: Write the failing slice test** `src/store/slices/moneyAccountsSlice.test.ts`:
```ts
import type { MoneyAccount } from "@/types";
import {
  moneyAccountsSlice, fetchMoneyAccounts, fetchAccountBalances, accountSaved,
  MONEY_ACCOUNTS_LOAD_ERROR, BALANCES_LOAD_ERROR,
} from "./moneyAccountsSlice";

const { reducer } = moneyAccountsSlice;
const init = () => reducer(undefined, { type: "@@INIT" });
const bank: MoneyAccount = {
  id: "b1", name: "Sparkasse", kind: "bank", platform: null, opening_balance: 100, opening_date: "2026-11-01",
  archived: false, created_by: null, created_at: "2026-11-01T00:00:00Z",
};

describe("moneyAccountsSlice", () => {
  it("starts empty", () => {
    expect(init()).toEqual({
      items: [], balances: {}, unassigned: { expenses: 0, purchases: 0, payouts: 0 },
      loaded: false, balancesLoaded: false, isFetching: false, error: null,
    });
  });

  it("stores fetched accounts", () => {
    const s = reducer(init(), { type: fetchMoneyAccounts.fulfilled.type, payload: [bank] });
    expect(s.items).toEqual([bank]);
    expect(s.loaded).toBe(true);
  });

  it("indexes balances by account and stores unassigned counts", () => {
    const s = reducer(init(), {
      type: fetchAccountBalances.fulfilled.type,
      payload: {
        accounts: [{ account_id: "b1", balance: 50, money_in: 0, money_out: 50, paid_from: 50 }],
        unassigned_expenses: 3, unassigned_purchases: 1, unassigned_payouts: 2,
      },
    });
    expect(s.balances.b1.balance).toBe(50);
    expect(s.unassigned).toEqual({ expenses: 3, purchases: 1, payouts: 2 });
    expect(s.balancesLoaded).toBe(true);
  });

  it("shows fixed messages on failure", () => {
    expect(reducer(init(), { type: fetchMoneyAccounts.rejected.type, error: { message: "pg boom" } }).error)
      .toBe(MONEY_ACCOUNTS_LOAD_ERROR);
    expect(reducer(init(), { type: fetchAccountBalances.rejected.type, error: { message: "pg boom" } }).error)
      .toBe(BALANCES_LOAD_ERROR);
  });

  it("accountSaved inserts or replaces by id", () => {
    const one = reducer(init(), accountSaved(bank));
    const two = reducer(one, accountSaved({ ...bank, name: "Sparkasse Giro" }));
    expect(two.items).toHaveLength(1);
    expect(two.items[0].name).toBe("Sparkasse Giro");
  });
});
```

- [ ] **Step 6: Run** → FAIL.

- [ ] **Step 7: Implement `src/store/slices/moneyAccountsSlice.ts`**
```ts
import { createAsyncThunk, createSlice, type PayloadAction } from "@reduxjs/toolkit";
import { createTenantClient } from "@/lib/supabase/client";
import { fetchAllRowsOrThrow } from "@/lib/utils/fetchAllRows";
import { parseBalances } from "@/lib/utils/moneyAccounts";
import type { AccountBalance, AccountBalancesResult, MoneyAccount } from "@/types";

export const MONEY_ACCOUNTS_LOAD_ERROR = "Could not load accounts.";
export const BALANCES_LOAD_ERROR = "Could not load account balances.";
/** Safety cap for fetchAllRowsOrThrow — accounts are user-created, a handful per tenant. */
export const MONEY_ACCOUNTS_CAP = 500;

interface MoneyAccountsState {
  items: MoneyAccount[];
  balances: Record<string, AccountBalance>;
  unassigned: { expenses: number; purchases: number; payouts: number };
  loaded: boolean;
  balancesLoaded: boolean;
  isFetching: boolean;
  error: string | null;
}

const initialState: MoneyAccountsState = {
  items: [],
  balances: {},
  unassigned: { expenses: 0, purchases: 0, payouts: 0 },
  loaded: false,
  balancesLoaded: false,
  isFetching: false,
  error: null,
};

export const fetchMoneyAccounts = createAsyncThunk("moneyAccounts/fetch", async () => {
  const supabase = await createTenantClient();
  try {
    return await fetchAllRowsOrThrow<MoneyAccount>(async (from, to) => {
      const { data, error, count } = await supabase
        .from("money_accounts")
        .select("*", { count: "exact" })
        .order("name")
        .range(from, to);
      return { data: data as MoneyAccount[] | null, error, count };
    }, MONEY_ACCOUNTS_CAP);
  } catch {
    throw new Error(MONEY_ACCOUNTS_LOAD_ERROR);
  }
});

export const fetchAccountBalances = createAsyncThunk(
  "moneyAccounts/fetchBalances",
  async (currency: string): Promise<AccountBalancesResult> => {
    const supabase = await createTenantClient();
    const { data, error } = await supabase.rpc("get_account_balances", { p_currency: currency });
    // NULL = no 'accounts' access; never forward the raw Postgres error.
    if (error || data === null) throw new Error(BALANCES_LOAD_ERROR);
    return parseBalances(data);
  },
);

export const moneyAccountsSlice = createSlice({
  name: "moneyAccounts",
  initialState,
  reducers: {
    accountSaved(state, action: PayloadAction<MoneyAccount>) {
      const i = state.items.findIndex((a) => a.id === action.payload.id);
      if (i >= 0) state.items[i] = action.payload;
      else state.items.push(action.payload);
    },
  },
  extraReducers: (builder) => {
    builder
      .addCase(fetchMoneyAccounts.pending, (state) => {
        state.isFetching = true;
        state.error = null;
      })
      .addCase(fetchMoneyAccounts.fulfilled, (state, action) => {
        state.items = action.payload;
        state.loaded = true;
        state.isFetching = false;
      })
      .addCase(fetchMoneyAccounts.rejected, (state) => {
        state.isFetching = false;
        state.error = MONEY_ACCOUNTS_LOAD_ERROR;
      })
      .addCase(fetchAccountBalances.fulfilled, (state, action) => {
        state.balances = Object.fromEntries(action.payload.accounts.map((b) => [b.account_id, b]));
        state.unassigned = {
          expenses: action.payload.unassigned_expenses,
          purchases: action.payload.unassigned_purchases,
          payouts: action.payload.unassigned_payouts,
        };
        state.balancesLoaded = true;
      })
      .addCase(fetchAccountBalances.rejected, (state) => {
        state.error = BALANCES_LOAD_ERROR;
      });
  },
});

export const { accountSaved } = moneyAccountsSlice.actions;
```
Check `fetchAllRowsOrThrow`'s exact signature in `src/lib/utils/fetchAllRows.ts:38` before using it; it matches `fetchAllRows` (page callback + cap) per that file.

Register in `src/store/store.ts`: `import { moneyAccountsSlice } from "./slices/moneyAccountsSlice";` and `moneyAccounts: moneyAccountsSlice.reducer,` next to `payouts`.

- [ ] **Step 8: Implement `src/components/accounts/useMoneyAccounts.ts`**
```ts
"use client";

import { useCallback, useEffect } from "react";
import { useAppDispatch, useAppSelector } from "@/store/hooks";
import { useAccess } from "@/store/useAccess";
import { fetchMoneyAccounts } from "@/store/slices/moneyAccountsSlice";

/** Loads the tenant's money accounts once (if the user may see them). */
export function useMoneyAccounts() {
  const dispatch = useAppDispatch();
  const { can } = useAccess();
  const canSee = can("accounts", 1);
  const { items, loaded, isFetching, error } = useAppSelector((s) => s.moneyAccounts);

  useEffect(() => {
    if (canSee && !loaded && !isFetching && !error) dispatch(fetchMoneyAccounts());
  }, [canSee, loaded, isFetching, error, dispatch]);

  const nameOf = useCallback(
    (id: string | null | undefined) => (id ? items.find((a) => a.id === id)?.name ?? "—" : "Unassigned"),
    [items],
  );

  return { accounts: items, loaded, canSee, nameOf };
}
```

- [ ] **Step 9: Run** `npx jest src/lib/utils/moneyAccounts.test.ts src/store/slices/moneyAccountsSlice.test.ts` → PASS.

- [ ] **Step 10: Commit** — also add `moneyAccounts` and `src/components/accounts/` to the shared-locations list in `AGENTS.md` (one line each). `feat(accounts): shared money-accounts slice, utils and hook`.

---

### Task 5: Accounts feature pure libs

**Files:**
- Create in `src/app/dashboard/accounts/_lib/`: `movementRules.ts`, `accountForm.ts`, `balanceDisplay.ts`, `ledgerRows.ts`, `ledgerFilters.ts`, `accountErrors.ts`, each with a `.test.ts`

**Interfaces:**
- Consumes: Task 3 types, `KIND_LABELS`/`KIND_ORDER`/`sortAccounts` (Task 4).
- Produces:
  - `MOVEMENT_RULES`, `MOVEMENT_LABELS: Record<MoneyMovementType,string>`, `MOVEMENT_TYPES`, `isValidDirection(type, fromKind, toKind)`, `accountsFor(side: "from" | "to", type, accounts)`, `MovementForm { type; fromId; toId; amount; date; notes }`, `isMovementFormValid(form, accounts)`, `movementInsertPayload(form, accounts, userId)`
  - `AccountForm { name; kind; openingBalance; openingDate }`, `ACCOUNT_KINDS_CREATABLE`, `emptyAccountForm()`, `formFromAccount(a)`, `isAccountFormValid(f)`, `accountInsertPayload(f, userId)`, `accountUpdatePayload(f)`
  - `GROUP_LABELS`, `balanceCaption(kind)`, `isBalanceWarning(kind, balance)`, `groupAccounts(accounts, { includeArchived })`
  - `parseLedger(raw): AccountLedger`, `ledgerDescription(row)`, `SOURCE_LABELS`
  - `LedgerFilters`, `DEFAULT_LEDGER_FILTERS`, `ledgerFilterParams(f) → { from, to }`, `isDefaultLedgerFilters(f)`
  - `LEDGER_LOAD_ERROR`, `accountErrorMessage(err, fallback)`

- [ ] **Step 1: Write the failing tests**

`movementRules.test.ts`:
```ts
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
```

`accountForm.test.ts`:
```ts
import type { MoneyAccount } from "@/types";
import { accountInsertPayload, accountUpdatePayload, emptyAccountForm, formFromAccount, isAccountFormValid } from "./accountForm";

describe("accountForm", () => {
  it("empty form is invalid until named", () => {
    const f = emptyAccountForm("2026-11-26");
    expect(f).toEqual({ name: "", kind: "bank", openingBalance: "0", openingDate: "2026-11-26" });
    expect(isAccountFormValid(f)).toBe(false);
    expect(isAccountFormValid({ ...f, name: "Sparkasse" })).toBe(true);
  });
  it("allows a negative opening balance (overdraft) but not a non-number", () => {
    const f = { ...emptyAccountForm("2026-11-26"), name: "x" };
    expect(isAccountFormValid({ ...f, openingBalance: "-20.5" })).toBe(true);
    expect(isAccountFormValid({ ...f, openingBalance: "abc" })).toBe(false);
  });
  it("requires an opening date except for platform accounts", () => {
    const f = { ...emptyAccountForm(""), name: "x" };
    expect(isAccountFormValid(f)).toBe(false);
    expect(isAccountFormValid({ ...f, kind: "platform" })).toBe(true);
  });
  it("builds insert and update payloads", () => {
    const f = { name: " Visa ", kind: "credit_card" as const, openingBalance: "310.20", openingDate: "2026-11-01" };
    expect(accountInsertPayload(f, "u1")).toEqual({
      name: "Visa", kind: "credit_card", opening_balance: 310.2, opening_date: "2026-11-01", created_by: "u1",
    });
    expect(accountUpdatePayload(f)).toEqual({ name: "Visa", opening_balance: 310.2, opening_date: "2026-11-01" });
  });
  it("round-trips an account, platform opening date null → blank", () => {
    const acc: MoneyAccount = {
      id: "e", name: "eBay", kind: "platform", platform: "ebay", opening_balance: 0, opening_date: null,
      archived: false, created_by: null, created_at: "",
    };
    expect(formFromAccount(acc)).toEqual({ name: "eBay", kind: "platform", openingBalance: "0", openingDate: "" });
    expect(accountUpdatePayload(formFromAccount(acc)).opening_date).toBeNull();
  });
});
```

`balanceDisplay.test.ts`:
```ts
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
```

`ledgerRows.test.ts`:
```ts
import { ledgerDescription, parseLedger } from "./ledgerRows";

describe("parseLedger", () => {
  it("coerces numbers and builds stable keys", () => {
    const l = parseLedger({
      opening: "100", closing: 70, money_in: 0, money_out: "30", total: 2,
      rows: [
        { date: "2026-11-02", source: "expense", source_id: "e1", label: "DHL", counterparty: "DHL",
          amount_in: 0, amount_out: "30", running_balance: "70", notes: null, created_by: "u1" },
        { date: "2026-11-01", source: "sales", source_id: null, label: "Sales earned", counterparty: "3 orders",
          amount_in: 12, amount_out: 0, running_balance: 100, notes: null, created_by: null },
      ],
    });
    expect(l.opening).toBe(100);
    expect(l.rows[0]).toMatchObject({ key: "expense:e1", amount_out: 30, running_balance: 70 });
    expect(l.rows[1].key).toBe("sales:2026-11-01");
  });
  it("throws on null (no access / missing account)", () => {
    expect(() => parseLedger(null)).toThrow();
  });
});

describe("ledgerDescription", () => {
  const base = { key: "k", date: "2026-11-01", source_id: "m", counterparty: null, amount_in: 0, amount_out: 0, running_balance: 0, notes: null, created_by: null };
  it("names movement types and passes other labels through", () => {
    expect(ledgerDescription({ ...base, source: "movement", label: "card_payment" })).toBe("Card payment");
    expect(ledgerDescription({ ...base, source: "expense", label: "DHL label" })).toBe("DHL label");
  });
});
```

`ledgerFilters.test.ts`:
```ts
import { DEFAULT_LEDGER_FILTERS, isDefaultLedgerFilters, ledgerFilterParams } from "./ledgerFilters";

describe("ledgerFilters", () => {
  it("all time → open bounds", () => {
    expect(ledgerFilterParams(DEFAULT_LEDGER_FILTERS)).toEqual({ from: null, to: null });
    expect(isDefaultLedgerFilters(DEFAULT_LEDGER_FILTERS)).toBe(true);
  });
  it("custom range passes through", () => {
    const f = { preset: "custom" as const, dateFrom: "2026-11-01", dateTo: "2026-11-30" };
    expect(ledgerFilterParams(f)).toEqual({ from: "2026-11-01", to: "2026-11-30" });
    expect(isDefaultLedgerFilters(f)).toBe(false);
  });
});
```

`accountErrors.test.ts`:
```ts
import { accountErrorMessage } from "./accountErrors";

describe("accountErrorMessage", () => {
  it("maps trigger codes to copy", () => {
    expect(accountErrorMessage({ message: "MONEY_DIRECTION_INVALID" }, "x")).toMatch(/isn't allowed/);
    expect(accountErrorMessage({ message: "MONEY_ACCOUNT_ARCHIVED" }, "x")).toMatch(/archived/);
    expect(accountErrorMessage({ message: "MONEY_PAYOUT_NOT_BANK" }, "x")).toMatch(/bank account/);
  });
  it("never leaks other Postgres messages", () => {
    expect(accountErrorMessage({ message: 'relation "x" does not exist' }, "Fallback")).toBe("Fallback");
    expect(accountErrorMessage(null, "Fallback")).toBe("Fallback");
  });
});
```

- [ ] **Step 2: Run** `npx jest dashboard/accounts/_lib` → FAIL (modules missing).

- [ ] **Step 3: Implement**

`movementRules.ts`:
```ts
import type { MoneyAccount, MoneyAccountKind, MoneyMovementType } from "@/types";
import { sortAccounts } from "@/lib/utils/moneyAccounts";

/** Mirrors money_direction_ok() in 060 — the trigger is the enforcement. */
export const MOVEMENT_RULES: Record<MoneyMovementType, { from: MoneyAccountKind[]; to: MoneyAccountKind[] }> = {
  card_payment: { from: ["bank"], to: ["credit_card"] },
  contribution: { from: ["partner"], to: ["bank", "credit_card"] },
  withdrawal: { from: ["bank"], to: ["partner"] },
  transfer: { from: ["bank"], to: ["bank"] },
};

export const MOVEMENT_LABELS: Record<MoneyMovementType, string> = {
  card_payment: "Card payment",
  contribution: "Partner contribution",
  withdrawal: "Partner withdrawal",
  transfer: "Bank transfer",
};

export const MOVEMENT_TYPES = Object.keys(MOVEMENT_RULES) as MoneyMovementType[];

export function isValidDirection(type: MoneyMovementType, from: MoneyAccountKind, to: MoneyAccountKind): boolean {
  const r = MOVEMENT_RULES[type];
  return r.from.includes(from) && r.to.includes(to);
}

export function accountsFor(side: "from" | "to", type: MoneyMovementType, accounts: MoneyAccount[]): MoneyAccount[] {
  const kinds = MOVEMENT_RULES[type][side];
  return sortAccounts(accounts.filter((a) => !a.archived && kinds.includes(a.kind)));
}

export interface MovementForm {
  type: MoneyMovementType;
  fromId: string;
  toId: string;
  amount: string;
  date: string;
  notes: string;
}

const parsed = (s: string) => (s.trim() === "" ? NaN : Number(s));

export function isMovementFormValid(f: MovementForm, accounts: MoneyAccount[]): boolean {
  const from = accounts.find((a) => a.id === f.fromId);
  const to = accounts.find((a) => a.id === f.toId);
  const amount = parsed(f.amount);
  return (
    !!from && !!to && from.id !== to.id && !from.archived && !to.archived &&
    isValidDirection(f.type, from.kind, to.kind) &&
    Number.isFinite(amount) && amount > 0 && f.date !== ""
  );
}

export function movementInsertPayload(f: MovementForm, accounts: MoneyAccount[], userId: string) {
  if (!isMovementFormValid(f, accounts)) throw new Error("Invalid movement form");
  return {
    type: f.type,
    from_account_id: f.fromId,
    to_account_id: f.toId,
    amount: Number(f.amount),
    date: f.date,
    notes: f.notes.trim() || null,
    created_by: userId,
  };
}
```

`accountForm.ts`:
```ts
import type { MoneyAccount, MoneyAccountKind } from "@/types";

export interface AccountForm {
  name: string;
  kind: MoneyAccountKind;
  openingBalance: string;
  openingDate: string;
}

/** Platform accounts are seeded by 060, never created from the UI. */
export const ACCOUNT_KINDS_CREATABLE: MoneyAccountKind[] = ["bank", "credit_card", "partner"];

export function emptyAccountForm(today: string): AccountForm {
  return { name: "", kind: "bank", openingBalance: "0", openingDate: today };
}

export function formFromAccount(a: MoneyAccount): AccountForm {
  return { name: a.name, kind: a.kind, openingBalance: String(a.opening_balance), openingDate: a.opening_date ?? "" };
}

export function isAccountFormValid(f: AccountForm): boolean {
  const name = f.name.trim();
  const bal = f.openingBalance.trim() === "" ? NaN : Number(f.openingBalance);
  return name.length >= 1 && name.length <= 80 && Number.isFinite(bal) && (f.kind === "platform" || f.openingDate !== "");
}

export function accountUpdatePayload(f: AccountForm) {
  return { name: f.name.trim(), opening_balance: Number(f.openingBalance), opening_date: f.openingDate || null };
}

export function accountInsertPayload(f: AccountForm, userId: string) {
  return { ...accountUpdatePayload(f), kind: f.kind, created_by: userId };
}
```
(Key order in the test's `toEqual` doesn't matter.)

`balanceDisplay.ts`:
```ts
import type { MoneyAccount, MoneyAccountKind } from "@/types";
import { KIND_ORDER, sortAccounts } from "@/lib/utils/moneyAccounts";

export const GROUP_LABELS: Record<MoneyAccountKind, string> = {
  bank: "Banks", credit_card: "Cards", platform: "Platforms", partner: "Partners",
};

const CAPTIONS: Record<MoneyAccountKind, string> = {
  bank: "Balance", platform: "Still on platform", credit_card: "Owed", partner: "Net contributed",
};

export const balanceCaption = (kind: MoneyAccountKind) => CAPTIONS[kind];

export function isBalanceWarning(kind: MoneyAccountKind, balance: number): boolean {
  return (kind === "bank" || kind === "platform") && balance < 0;
}

export function groupAccounts(accounts: MoneyAccount[], opts: { includeArchived: boolean }) {
  const visible = sortAccounts(accounts.filter((a) => opts.includeArchived || !a.archived));
  return KIND_ORDER.map((kind) => ({ kind, label: GROUP_LABELS[kind], accounts: visible.filter((a) => a.kind === kind) }))
    .filter((g) => g.accounts.length > 0);
}
```

`ledgerRows.ts`:
```ts
import type { AccountLedger, LedgerRow, LedgerSource, MoneyMovementType } from "@/types";
import { MOVEMENT_LABELS } from "./movementRules";

export const SOURCE_LABELS: Record<LedgerSource, string> = {
  movement: "Movement", payout: "Payout", expense: "Expense", purchase: "Purchase", sales: "Sales",
};

const num = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const strOrNull = (v: unknown) => (v === null || v === undefined ? null : String(v));

/** get_account_ledger (060) JSON → typed rows. NULL means no access or no such account. */
export function parseLedger(raw: unknown): AccountLedger {
  if (!raw || typeof raw !== "object") throw new Error("Empty ledger");
  const o = raw as Record<string, unknown>;
  const rows = (Array.isArray(o.rows) ? o.rows : []) as Record<string, unknown>[];
  return {
    opening: num(o.opening),
    closing: num(o.closing),
    money_in: num(o.money_in),
    money_out: num(o.money_out),
    total: num(o.total),
    rows: rows.map((r): LedgerRow => {
      const source = String(r.source) as LedgerSource;
      const sourceId = strOrNull(r.source_id);
      const date = String(r.date);
      return {
        key: `${source}:${sourceId ?? date}`,
        date,
        source,
        source_id: sourceId,
        label: String(r.label ?? ""),
        counterparty: strOrNull(r.counterparty),
        amount_in: num(r.amount_in),
        amount_out: num(r.amount_out),
        running_balance: num(r.running_balance),
        notes: strOrNull(r.notes),
        created_by: strOrNull(r.created_by),
      };
    }),
  };
}

export function ledgerDescription(row: LedgerRow): string {
  if (row.source === "movement") return MOVEMENT_LABELS[row.label as MoneyMovementType] ?? row.label;
  return row.label;
}
```

`ledgerFilters.ts`:
```ts
import { resolveDateBounds, type DatePreset } from "@/lib/utils/filters";

export interface LedgerFilters {
  preset: DatePreset;
  dateFrom: string;
  dateTo: string;
}

export const DEFAULT_LEDGER_FILTERS: LedgerFilters = { preset: "all", dateFrom: "", dateTo: "" };

export function ledgerFilterParams(f: LedgerFilters): { from: string | null; to: string | null } {
  const { from, to } = resolveDateBounds(f);
  return { from, to };
}

export const isDefaultLedgerFilters = (f: LedgerFilters) => f.preset === "all";
```
(Check `resolveDateBounds`'s return shape at `src/lib/utils/filters.ts:246` — it returns `{ from, to }` of `string | null`; adjust if it differs.)

`accountErrors.ts`:
```ts
export const LEDGER_LOAD_ERROR = "Could not load this account's history.";

const CODES: [string, string][] = [
  ["MONEY_DIRECTION_INVALID", "That combination of accounts isn't allowed for this type of movement."],
  ["MONEY_ACCOUNT_ARCHIVED", "One of these accounts is archived. Unarchive it first."],
  ["MONEY_PAYOUT_NOT_BANK", "Payouts can only go to a bank account."],
];

/** Our own trigger codes (060) become copy; anything else becomes `fallback` — never the raw Postgres text. */
export function accountErrorMessage(err: { message?: string } | null | undefined, fallback: string): string {
  const msg = err?.message ?? "";
  return CODES.find(([code]) => msg.includes(code))?.[1] ?? fallback;
}
```

- [ ] **Step 4: Run** `npx jest dashboard/accounts/_lib` → PASS.

- [ ] **Step 5: Commit** — `feat(accounts): pure rules, forms, ledger parsing`.

---

### Task 6: Ledger slice

**Files:**
- Create: `src/app/dashboard/accounts/_store/accountLedgerSlice.ts`, `accountLedgerSlice.test.ts`
- Modify: `src/store/store.ts` (register `accountLedger`)

**Interfaces:**
- Consumes: `parseLedger`, `ledgerFilterParams`, `LEDGER_LOAD_ERROR`, `DEFAULT_LEDGER_FILTERS` (Task 5).
- Produces: `state.accountLedger = { accountId, ledger, page, pageSize, filters, loaded, isFetching, error }`; `fetchAccountLedger({ accountId, currency, page, pageSize, filters })`.

- [ ] **Step 1: Failing test**
```ts
import { DEFAULT_LEDGER_FILTERS } from "../_lib/ledgerFilters";
import { LEDGER_LOAD_ERROR } from "../_lib/accountErrors";
import { accountLedgerSlice, fetchAccountLedger } from "./accountLedgerSlice";

const { reducer } = accountLedgerSlice;
const init = () => reducer(undefined, { type: "@@INIT" });
const LEDGER = { opening: 0, closing: 10, money_in: 10, money_out: 0, total: 1, rows: [] };
const arg = (accountId: string) => ({ accountId, currency: "EUR", page: 1, pageSize: 50, filters: DEFAULT_LEDGER_FILTERS });

describe("accountLedgerSlice", () => {
  it("clears the previous account's ledger when a different account starts loading", () => {
    const loaded = reducer(init(), { type: fetchAccountLedger.fulfilled.type, payload: LEDGER, meta: { arg: arg("a1") } });
    const s = reducer(loaded, { type: fetchAccountLedger.pending.type, meta: { arg: arg("a2") } });
    expect(s.ledger).toBeNull();
    expect(s.accountId).toBe("a2");
    expect(s.isFetching).toBe(true);
  });
  it("keeps the ledger while paging the same account", () => {
    const loaded = reducer(init(), { type: fetchAccountLedger.fulfilled.type, payload: LEDGER, meta: { arg: arg("a1") } });
    const s = reducer(loaded, { type: fetchAccountLedger.pending.type, meta: { arg: { ...arg("a1"), page: 2 } } });
    expect(s.ledger).toEqual(LEDGER);
  });
  it("stores page, filters and ledger on success; fixed message on failure", () => {
    const ok = reducer(init(), { type: fetchAccountLedger.fulfilled.type, payload: LEDGER, meta: { arg: { ...arg("a1"), page: 3 } } });
    expect(ok).toMatchObject({ accountId: "a1", ledger: LEDGER, page: 3, loaded: true, isFetching: false });
    const bad = reducer(ok, { type: fetchAccountLedger.rejected.type, error: { message: "pg" }, meta: { arg: arg("a1") } });
    expect(bad.error).toBe(LEDGER_LOAD_ERROR);
  });
});
```

- [ ] **Step 2: Run** `npx jest dashboard/accounts/_store` → FAIL.

- [ ] **Step 3: Implement**
```ts
import { createAsyncThunk, createSlice } from "@reduxjs/toolkit";
import { createTenantClient } from "@/lib/supabase/client";
import { DEFAULT_PAGE_SIZE } from "@/lib/utils/pagedQuery";
import type { AccountLedger } from "@/types";
import { LEDGER_LOAD_ERROR } from "../_lib/accountErrors";
import { DEFAULT_LEDGER_FILTERS, ledgerFilterParams, type LedgerFilters } from "../_lib/ledgerFilters";
import { parseLedger } from "../_lib/ledgerRows";

interface Arg {
  accountId: string;
  currency: string;
  page: number;
  pageSize: number;
  filters: LedgerFilters;
}

interface AccountLedgerState {
  accountId: string | null;
  ledger: AccountLedger | null;
  page: number;
  pageSize: number;
  filters: LedgerFilters;
  loaded: boolean;
  isFetching: boolean;
  error: string | null;
}

const initialState: AccountLedgerState = {
  accountId: null, ledger: null, page: 1, pageSize: DEFAULT_PAGE_SIZE,
  filters: DEFAULT_LEDGER_FILTERS, loaded: false, isFetching: false, error: null,
};

/** One page of get_account_ledger (060); running balance is computed server-side so it is right on every page. */
export const fetchAccountLedger = createAsyncThunk("accountLedger/fetch", async (arg: Arg) => {
  const supabase = await createTenantClient();
  const { from, to } = ledgerFilterParams(arg.filters);
  const { data, error } = await supabase.rpc("get_account_ledger", {
    p_account_id: arg.accountId,
    p_currency: arg.currency,
    p_from: from,
    p_to: to,
    p_offset: (arg.page - 1) * arg.pageSize,
    p_limit: arg.pageSize,
  });
  if (error) throw new Error(LEDGER_LOAD_ERROR);
  try {
    return parseLedger(data);
  } catch {
    throw new Error(LEDGER_LOAD_ERROR);
  }
});

export const accountLedgerSlice = createSlice({
  name: "accountLedger",
  initialState,
  reducers: {},
  extraReducers: (builder) => {
    builder
      .addCase(fetchAccountLedger.pending, (state, action) => {
        if (state.accountId !== action.meta.arg.accountId) {
          state.ledger = null;
          state.loaded = false;
        }
        state.accountId = action.meta.arg.accountId;
        state.isFetching = true;
        state.error = null;
      })
      .addCase(fetchAccountLedger.fulfilled, (state, action) => {
        state.accountId = action.meta.arg.accountId;
        state.ledger = action.payload;
        state.page = action.meta.arg.page;
        state.pageSize = action.meta.arg.pageSize;
        state.filters = action.meta.arg.filters;
        state.loaded = true;
        state.isFetching = false;
      })
      .addCase(fetchAccountLedger.rejected, (state) => {
        state.isFetching = false;
        state.error = LEDGER_LOAD_ERROR;
      });
  },
});
```
Register `accountLedger: accountLedgerSlice.reducer` in `store.ts`.

- [ ] **Step 4: Run** → PASS. **Step 5: Commit** — `feat(accounts): ledger slice`.

---

### Task 7: "Paid from" in Expenses and Purchases

**Files:**
- Create: `src/components/accounts/PaidFromField.tsx`
- Modify: `src/app/dashboard/expenses/_components/AddExpenseModal.tsx`, `EditExpenseModal.tsx`
- Modify: `src/app/dashboard/purchases/_components/AddPurchaseModal.tsx`, `EditPurchaseModal.tsx`
- Modify: `src/app/dashboard/expenses/page.tsx`, `src/app/dashboard/purchases/page.tsx` (detail column)
- Modify: `src/app/dashboard/expenses/{CLAUDE,SKILL}.md`, `src/app/dashboard/purchases/{CLAUDE,SKILL}.md`

**Interfaces:**
- Consumes: `useMoneyAccounts`, `paidFromOptions`, `pickDefaultPaidFrom`, `readLastPaidFrom`, `rememberPaidFrom` (Task 4).
- Produces: `<PaidFromField value onChange excludePlatform? currentId? />` (renders nothing without `accounts` view access).

The pure logic is already tested in Task 4; these are wiring changes.

- [ ] **Step 1: Create `PaidFromField.tsx`**
```tsx
"use client";

import { Field, Select } from "@/components/ui/FormFields";
import { paidFromOptions } from "@/lib/utils/moneyAccounts";
import { useMoneyAccounts } from "./useMoneyAccounts";

interface Props {
  value: string;
  onChange: (id: string) => void;
  /** Purchases: stock is never bought with a platform balance. */
  excludePlatform?: boolean;
  /** The record's saved account — kept in the list even if archived since. */
  currentId?: string | null;
}

/** "Paid from" Select. Hidden for users without Accounts: View — they can't read money_accounts. */
export function PaidFromField({ value, onChange, excludePlatform, currentId }: Props) {
  const { accounts, canSee } = useMoneyAccounts();
  if (!canSee) return null;
  const options = paidFromOptions(accounts, { excludePlatform, currentId });
  return (
    <Field label="Paid from">
      <Select value={value} onChange={(e) => onChange(e.target.value)} aria-label="Paid from">
        <option value="">Unassigned</option>
        {options.map((o) => (
          <option key={o.value} value={o.value}>{o.label}</option>
        ))}
      </Select>
    </Field>
  );
}
```

- [ ] **Step 2: AddExpenseModal**
1. Imports: `import { PaidFromField } from "@/components/accounts/PaidFromField";`, `import { useMoneyAccounts } from "@/components/accounts/useMoneyAccounts";`, `import { pickDefaultPaidFrom, readLastPaidFrom, rememberPaidFrom } from "@/lib/utils/moneyAccounts";`
2. `FormState`: add `paid_from_account_id: string;` · `makeDefaults`: add `paid_from_account_id: "",`.
3. Below the existing `wasOpen` block, apply the remembered default once per open (same render-time state-adjust pattern the file already uses — no effect):
```tsx
  const { accounts, loaded: accountsLoaded } = useMoneyAccounts();
  const [paidFromDefaulted, setPaidFromDefaulted] = useState(false);
  if (!open && paidFromDefaulted) setPaidFromDefaulted(false);
  if (open && accountsLoaded && !paidFromDefaulted) {
    setPaidFromDefaulted(true);
    const def = pickDefaultPaidFrom(readLastPaidFrom("expenses"), accounts, {});
    if (def) setForm((f) => (f.paid_from_account_id ? f : { ...f, paid_from_account_id: def }));
  }
```
4. `buildRow()`: add `paid_from_account_id: form.paid_from_account_id || null,`.
5. After the successful insert (where the modal calls `dispatch(addExpense(...))`), add `rememberPaidFrom("expenses", form.paid_from_account_id);`.
6. Render right after the Vendor `<Field>`:
```tsx
        <PaidFromField value={form.paid_from_account_id} onChange={(id) => set("paid_from_account_id", id)} />
```

- [ ] **Step 3: EditExpenseModal** — add `paid_from_account_id: string` to its `FormState`; where the form is built from the expense (the object passed to `useState<FormState>(…)` / `setInitialForm`), add `paid_from_account_id: expense.paid_from_account_id ?? "",`; add `paid_from_account_id: form.paid_from_account_id || null,` to the `.update({ … })` payload (line ~138); render after Vendor:
```tsx
        <PaidFromField
          value={form.paid_from_account_id}
          onChange={(id) => set("paid_from_account_id", id)}
          currentId={expense?.paid_from_account_id ?? null}
        />
```
(Use the modal's existing setter name and expense variable — read the file first; `set`/`expense` are what AddExpenseModal uses.)

- [ ] **Step 4: AddPurchaseModal / EditPurchaseModal** — the same edits as Steps 2–3 with `"purchases"` as the storage feature, `excludePlatform` on `PaidFromField` and in `pickDefaultPaidFrom(…, { excludePlatform: true })`, and the field added to the `.insert({ … })` (line ~148) / `.update({ … })` (line ~133) payloads. Place the field after the Vendor field (line ~278 / ~247).

- [ ] **Step 5: List detail column** — in `expenses/page.tsx` and `purchases/page.tsx`: `const { nameOf, canSee: canSeeAccounts } = useMoneyAccounts();` and append to the `columns` array:
```tsx
    ...(canSeeAccounts
      ? [{ header: "Paid from", detail: true, render: (e: Expense) => <span className="text-sm text-(--color-text-base)">{nameOf(e.paid_from_account_id)}</span> }]
      : []),
```
(`Purchase` in the purchases page.)

- [ ] **Step 6: Run** `npx jest dashboard/expenses dashboard/purchases` → PASS (no regressions).

- [ ] **Step 7: Docs** — expenses and purchases `CLAUDE.md` shared deps: `components/accounts/{PaidFromField,useMoneyAccounts}`, `lib/utils/moneyAccounts`. `SKILL.md` Gotcha: "Paid from is optional (null = Unassigned); the remembered default is applied during render on open, not in an effect (`react-hooks/set-state-in-effect`). eBay Finances charges get the eBay account from a DB trigger (060), not from code." Purchases also: "platform accounts are excluded".

- [ ] **Step 8: Commit** — `feat(accounts): Paid from on expenses and purchases`.

---

### Task 8: Payout destination bank

**Files:**
- Modify: `src/app/dashboard/_lib/recordTransfer.ts`, `src/app/dashboard/_lib/recordTransfer.test.ts`
- Modify: `src/app/dashboard/_components/RecordTransferModal.tsx`
- Modify: `src/app/dashboard/payouts/{CLAUDE,SKILL}.md`, `src/app/dashboard/SKILL.md`

**Interfaces:**
- Produces: `TransferForm.toAccountId: string`; `transferInsertPayload` emits `to_account_id: string | null`.

- [ ] **Step 1: Extend the test** (add to `recordTransfer.test.ts`; update existing `TransferForm` fixtures with `toAccountId: ""`):
```ts
  it("writes the chosen bank, or null when none", () => {
    const base = { platform: "ebay" as const, currency: "EUR" as const, amount: "10", date: "2026-11-20", notes: "" };
    expect(transferInsertPayload({ ...base, toAccountId: "b1" }, "u1").to_account_id).toBe("b1");
    expect(transferInsertPayload({ ...base, toAccountId: "" }, "u1").to_account_id).toBeNull();
  });
```
- [ ] **Step 2: Run** `npx jest src/app/dashboard/_lib/recordTransfer.test.ts` → FAIL.
- [ ] **Step 3: Implement** — `TransferForm` gains `toAccountId: string;` (bank account id or ""); `transferInsertPayload` returns `to_account_id: f.toAccountId || null` too. Bank is optional (users without Accounts access can still record payouts).

`RecordTransferModal.tsx`:
```tsx
import { useMoneyAccounts } from "@/components/accounts/useMoneyAccounts";
import { accountErrorMessage } from "@/app/dashboard/accounts/_lib/accountErrors";
// inside the component:
  const { accounts, canSee: canSeeAccounts } = useMoneyAccounts();
  const banks = accounts.filter((a) => a.kind === "bank" && !a.archived);
```
Initial form: `toAccountId: ""`. Preselect the only bank during render (no effect):
```tsx
  if (form.toAccountId === "" && banks.length === 1 && !bankTouched) set("toAccountId", banks[0].id);
```
with `const [bankTouched, setBankTouched] = useState(false);` and `setBankTouched(true)` in the Select's `onChange`. Render after the Amount/Date row, only when `canSeeAccounts && banks.length > 0`:
```tsx
        <Field label="Into bank">
          <Select value={form.toAccountId} onChange={(e) => { setBankTouched(true); set("toAccountId", e.target.value); }} aria-label="Into bank">
            <option value="">Not specified</option>
            {banks.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </Select>
        </Field>
```
In the insert error branch use `toastError("Failed to record transfer", accountErrorMessage(dbError, "Please try again."));`.

- [ ] **Step 4: Run** → PASS. **Step 5: Docs** — payouts `CLAUDE.md`: payouts carry `to_account_id`; dashboard `SKILL.md` Gotcha: "`get_platform_running_balance`/`get_expenses_overview` platform rule changed in 060: Paid-from first, name match only when unassigned." **Step 6: Commit** — `feat(accounts): payouts record their destination bank`.

---

### Task 9: Accounts overview page

**Files:**
- Create: `src/app/dashboard/accounts/page.tsx`
- Create: `src/app/dashboard/accounts/_components/AccountCard.tsx`, `AccountFormModal.tsx`, `RecordMovementModal.tsx`, `AssignPayoutBankBanner.tsx`
- Create: `src/app/dashboard/accounts/CLAUDE.md`, `SKILL.md`
- Modify: `AGENTS.md` (feature-folders table row), `src/app/dashboard/CLAUDE.md` (feature table)

**Interfaces:**
- Consumes: everything from Tasks 4–5; `useAccess().can("accounts", n)`.
- Produces: `RecordMovementModal({ initial?: Partial<MovementForm>; onClose; onSaved: () => void })`, `AccountFormModal({ account?: MoneyAccount; onClose; onSaved: (a: MoneyAccount) => void })`, `AccountCard({ account, balance? })`, `AssignPayoutBankBanner({ count, onAssigned })`.

- [ ] **Step 1: `AccountCard.tsx`**
```tsx
import Link from "next/link";
import { Badge } from "@/components/ui/Badge";
import { formatCurrency } from "@/lib/utils/currency";
import { KIND_LABELS } from "@/lib/utils/moneyAccounts";
import type { AccountBalance, Currency, MoneyAccount } from "@/types";
import { balanceCaption, isBalanceWarning } from "../_lib/balanceDisplay";

export function AccountCard({ account, balance, currency }: { account: MoneyAccount; balance?: AccountBalance; currency: Currency }) {
  const value = balance?.balance;
  return (
    <Link
      href={`/dashboard/accounts/${account.id}`}
      className="block rounded-[var(--radius-card)] border border-[var(--color-border)] bg-[var(--color-surface)] p-4 shadow-[var(--shadow-card)] transition-colors hover:border-[var(--color-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]"
    >
      <div className="flex items-start justify-between gap-2">
        <p className="text-base font-semibold text-(--color-text-strong)">{account.name}</p>
        <Badge label={account.archived ? "Archived" : KIND_LABELS[account.kind]} variant={account.archived ? "warning" : "default"} />
      </div>
      <p className="mt-3 text-xs text-(--color-text-faint)">{balanceCaption(account.kind)}</p>
      <p className={`text-2xl font-bold tabular-nums ${value !== undefined && isBalanceWarning(account.kind, value) ? "text-[var(--color-danger)]" : "text-(--color-text-strong)"}`}>
        {value === undefined ? "—" : formatCurrency(value, currency)}
      </p>
    </Link>
  );
}
```
(If `--shadow-card`/`--color-danger` are not the token names in `globals.css`, use the names `StatCard.tsx` uses.)

- [ ] **Step 2: `AccountFormModal.tsx`** — add (no `account`) or edit (with `account`):
```tsx
"use client";

import { useState } from "react";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { Field, Input, Row, Select } from "@/components/ui/FormFields";
import { useToast } from "@/components/ui/Toast";
import { useAppDispatch } from "@/store/hooks";
import { addAuditLog } from "@/store/slices/auditLogsSlice";
import { createTenantClient } from "@/lib/supabase/client";
import { writeAuditLog } from "@/lib/utils/audit";
import { KIND_LABELS } from "@/lib/utils/moneyAccounts";
import { localDateISO } from "@/app/dashboard/_lib/recordTransfer";
import type { MoneyAccount } from "@/types";
import {
  ACCOUNT_KINDS_CREATABLE, accountInsertPayload, accountUpdatePayload, emptyAccountForm, formFromAccount,
  isAccountFormValid, type AccountForm,
} from "../_lib/accountForm";

interface Props {
  account?: MoneyAccount;
  onClose: () => void;
  onSaved: (a: MoneyAccount) => void;
}

export function AccountFormModal({ account, onClose, onSaved }: Props) {
  const dispatch = useAppDispatch();
  const { success, error: toastError } = useToast();
  const [form, setForm] = useState<AccountForm>(() => (account ? formFromAccount(account) : emptyAccountForm(localDateISO(new Date()))));
  const [saving, setSaving] = useState(false);
  const isFormValid = isAccountFormValid(form);
  const set = <K extends keyof AccountForm>(k: K, v: AccountForm[K]) => setForm((f) => ({ ...f, [k]: v }));
  const isPlatform = form.kind === "platform";

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!isFormValid) return;
    setSaving(true);
    try {
      const supabase = await createTenantClient();
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) {
        toastError("Session expired", "Please refresh and try again.");
        return;
      }
      const query = account
        ? supabase.from("money_accounts").update(accountUpdatePayload(form)).eq("id", account.id)
        : supabase.from("money_accounts").insert(accountInsertPayload(form, user.id));
      const { data, error } = await query.select().single<MoneyAccount>();
      if (error || !data) {
        toastError(account ? "Failed to save account" : "Failed to add account", "Please try again.");
        return;
      }
      try {
        const log = await writeAuditLog(supabase, {
          userId: user.id, userEmail: user.email ?? "", action: account ? "update" : "create",
          entityType: "money_account", entityId: data.id, metadata: account ? { before: account, after: data } : { after: data },
        });
        if (log) dispatch(addAuditLog(log));
      } catch {
        // audit trail is secondary
      }
      success(account ? "Account saved" : "Account added", data.name);
      onSaved(data);
    } catch {
      toastError("Failed to save account", "Please check your connection and try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      title={account ? `Edit ${account.name}` : "Add Account"}
      open
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" type="button" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button type="submit" form="account-form" disabled={saving || !isFormValid}>
            {saving ? "Saving…" : account ? "Save Account" : "Add Account"}
          </Button>
        </>
      }
    >
      <form id="account-form" onSubmit={handleSubmit} className="space-y-4">
        <Row>
          <Field label="Name" required>
            <Input value={form.name} onChange={(e) => set("name", e.target.value)} maxLength={80} placeholder="e.g. Sparkasse, Visa, Aamir" required />
          </Field>
          <Field label="Type" required>
            <Select value={form.kind} onChange={(e) => set("kind", e.target.value as AccountForm["kind"])} disabled={!!account} required>
              {(account ? [account.kind] : ACCOUNT_KINDS_CREATABLE).map((k) => (
                <option key={k} value={k}>{KIND_LABELS[k]}</option>
              ))}
            </Select>
          </Field>
        </Row>
        <Row>
          <Field label={form.kind === "credit_card" ? "Amount owed on opening date" : form.kind === "partner" ? "Already contributed (net)" : "Opening balance"} required>
            <Input type="number" step="0.01" value={form.openingBalance} onChange={(e) => set("openingBalance", e.target.value)} required />
          </Field>
          <Field label="Opening date" required={!isPlatform}>
            <Input type="date" value={form.openingDate} onChange={(e) => set("openingDate", e.target.value)} required={!isPlatform} />
          </Field>
        </Row>
        <p className="text-xs text-(--color-text-faint)">
          {isPlatform
            ? "Leave the date empty to count all history, like the Home balance card."
            : "Entries dated before the opening date are not counted in this account's balance."}
        </p>
      </form>
    </Modal>
  );
}
```

- [ ] **Step 3: `RecordMovementModal.tsx`**
```tsx
"use client";

import { useState } from "react";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { Field, Input, Row, Select, Textarea } from "@/components/ui/FormFields";
import { useToast } from "@/components/ui/Toast";
import { useAppDispatch } from "@/store/hooks";
import { addAuditLog } from "@/store/slices/auditLogsSlice";
import { createTenantClient } from "@/lib/supabase/client";
import { writeAuditLog } from "@/lib/utils/audit";
import { formatCurrency } from "@/lib/utils/currency";
import { localDateISO } from "@/app/dashboard/_lib/recordTransfer";
import { useMoneyAccounts } from "@/components/accounts/useMoneyAccounts";
import type { Currency, MoneyMovement, MoneyMovementType } from "@/types";
import { accountErrorMessage } from "../_lib/accountErrors";
import {
  MOVEMENT_LABELS, MOVEMENT_TYPES, accountsFor, isMovementFormValid, movementInsertPayload, type MovementForm,
} from "../_lib/movementRules";

interface Props {
  initial?: Partial<MovementForm>;
  currency: Currency;
  onClose: () => void;
  onSaved: () => void;
}

export function RecordMovementModal({ initial, currency, onClose, onSaved }: Props) {
  const dispatch = useAppDispatch();
  const { success, error: toastError } = useToast();
  const { accounts } = useMoneyAccounts();
  const [form, setForm] = useState<MovementForm>({
    type: "card_payment", fromId: "", toId: "", amount: "", date: localDateISO(new Date()), notes: "", ...initial,
  });
  const [saving, setSaving] = useState(false);
  const fromOptions = accountsFor("from", form.type, accounts);
  const toOptions = accountsFor("to", form.type, accounts).filter((a) => a.id !== form.fromId);
  const isFormValid = isMovementFormValid(form, accounts);
  const set = <K extends keyof MovementForm>(k: K, v: MovementForm[K]) => setForm((f) => ({ ...f, [k]: v }));

  function setType(type: MoneyMovementType) {
    // Keep a side only if it is still allowed for the new type.
    setForm((f) => ({
      ...f,
      type,
      fromId: accountsFor("from", type, accounts).some((a) => a.id === f.fromId) ? f.fromId : "",
      toId: accountsFor("to", type, accounts).some((a) => a.id === f.toId) ? f.toId : "",
    }));
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!isFormValid) return;
    setSaving(true);
    try {
      const supabase = await createTenantClient();
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) {
        toastError("Session expired", "Please refresh and try again.");
        return;
      }
      const { data, error } = await supabase
        .from("money_movements")
        .insert(movementInsertPayload(form, accounts, user.id))
        .select()
        .single<MoneyMovement>();
      if (error || !data) {
        toastError("Failed to record movement", accountErrorMessage(error, "Please try again."));
        return; // keep the form so the user can fix and retry
      }
      try {
        const log = await writeAuditLog(supabase, {
          userId: user.id, userEmail: user.email ?? "", action: "create",
          entityType: "money_movement", entityId: data.id, metadata: { after: data },
        });
        if (log) dispatch(addAuditLog(log));
      } catch {
        // audit trail is secondary
      }
      success(`${MOVEMENT_LABELS[data.type]} recorded`, formatCurrency(data.amount, currency));
      onSaved();
    } catch {
      toastError("Failed to record movement", "Please check your connection and try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      title="Record Movement"
      open
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" type="button" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button type="submit" form="movement-form" disabled={saving || !isFormValid}>
            {saving ? "Saving…" : "Record Movement"}
          </Button>
        </>
      }
    >
      <form id="movement-form" onSubmit={handleSubmit} className="space-y-4">
        <Field label="Type" required>
          <Select value={form.type} onChange={(e) => setType(e.target.value as MoneyMovementType)} required>
            {MOVEMENT_TYPES.map((t) => <option key={t} value={t}>{MOVEMENT_LABELS[t]}</option>)}
          </Select>
        </Field>
        <Row>
          <Field label="From" required>
            <Select value={form.fromId} onChange={(e) => set("fromId", e.target.value)} required>
              <option value="">Select account…</option>
              {fromOptions.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </Select>
          </Field>
          <Field label="To" required>
            <Select value={form.toId} onChange={(e) => set("toId", e.target.value)} required>
              <option value="">Select account…</option>
              {toOptions.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </Select>
          </Field>
        </Row>
        {fromOptions.length === 0 || toOptions.length === 0 ? (
          <p className="text-xs text-amber-600">Add the accounts this movement needs first (e.g. a bank and a card for a card payment).</p>
        ) : null}
        <Row>
          <Field label="Amount" required>
            <Input type="number" min="0.01" step="0.01" value={form.amount} onChange={(e) => set("amount", e.target.value)} placeholder="0.00" required />
          </Field>
          <Field label="Date" required>
            <Input type="date" value={form.date} onChange={(e) => set("date", e.target.value)} required />
          </Field>
        </Row>
        <Field label="Notes">
          <Textarea value={form.notes} onChange={(e) => set("notes", e.target.value)} maxLength={500} placeholder="Optional reference…" />
        </Field>
      </form>
    </Modal>
  );
}
```

- [ ] **Step 4: `AssignPayoutBankBanner.tsx`**
```tsx
"use client";

import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Select } from "@/components/ui/FormFields";
import { useToast } from "@/components/ui/Toast";
import { createTenantClient } from "@/lib/supabase/client";
import type { MoneyAccount } from "@/types";
import { accountErrorMessage } from "../_lib/accountErrors";

export function AssignPayoutBankBanner({ count, banks, onAssigned }: { count: number; banks: MoneyAccount[]; onAssigned: () => void }) {
  const { success, error: toastError } = useToast();
  const [bankId, setBankId] = useState("");
  const [saving, setSaving] = useState(false);

  async function assign() {
    if (!bankId) return;
    setSaving(true);
    try {
      const supabase = await createTenantClient();
      const { data, error } = await supabase.rpc("assign_payout_bank", { p_account_id: bankId });
      if (error) {
        toastError("Couldn't assign the bank", accountErrorMessage(error, "Please try again."));
        return;
      }
      success("Payouts assigned", `${data ?? count} payouts now go to ${banks.find((b) => b.id === bankId)?.name}.`);
      onAssigned();
    } catch {
      toastError("Couldn't assign the bank", "Please check your connection and try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-3 rounded-[var(--radius-card)] border border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-4">
      <p className="text-sm text-(--color-text-base) flex-1 min-w-[16rem]">
        {count} recorded {count === 1 ? "payout has" : "payouts have"} no bank. Choose the bank they went to so your bank balance includes them.
      </p>
      {banks.length === 0 ? (
        <p className="text-sm text-(--color-text-faint)">Add a bank account first.</p>
      ) : (
        <>
          <Select value={bankId} onChange={(e) => setBankId(e.target.value)} aria-label="Bank for old payouts">
            <option value="">Select bank…</option>
            {banks.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </Select>
          <Button variant="secondary" onClick={assign} disabled={!bankId || saving}>
            {saving ? "Assigning…" : "Assign"}
          </Button>
        </>
      )}
    </div>
  );
}
```

- [ ] **Step 5: `page.tsx`**
```tsx
"use client";

import { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { useAppDispatch, useAppSelector } from "@/store/hooks";
import { useAccess } from "@/store/useAccess";
import { accountSaved, fetchAccountBalances, fetchMoneyAccounts } from "@/store/slices/moneyAccountsSlice";
import { PageHeader } from "@/components/layout/PageHeader";
import { Button } from "@/components/ui/Button";
import { AccountCard } from "./_components/AccountCard";
import { AccountFormModal } from "./_components/AccountFormModal";
import { RecordMovementModal } from "./_components/RecordMovementModal";
import { AssignPayoutBankBanner } from "./_components/AssignPayoutBankBanner";
import { groupAccounts } from "./_lib/balanceDisplay";

export default function AccountsPage() {
  const dispatch = useAppDispatch();
  const { items, balances, unassigned, loaded, error } = useAppSelector((s) => s.moneyAccounts);
  const currency = useAppSelector((s) => s.companyProfile.profile?.currency) ?? "EUR";
  const { can } = useAccess();
  const canCreate = can("accounts", 2);
  const [showArchived, setShowArchived] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [movementOpen, setMovementOpen] = useState(false);

  function refresh() {
    dispatch(fetchMoneyAccounts());
    dispatch(fetchAccountBalances(currency));
  }

  useEffect(() => {
    dispatch(fetchMoneyAccounts());
    dispatch(fetchAccountBalances(currency));
  }, [dispatch, currency]);

  const groups = groupAccounts(items, { includeArchived: showArchived });
  const banks = items.filter((a) => a.kind === "bank" && !a.archived);
  const hasArchived = items.some((a) => a.archived);
  const onlyPlatforms = loaded && items.every((a) => a.kind === "platform");

  return (
    <div className="space-y-6">
      <PageHeader
        title="Accounts"
        description="Where your money is: banks, cards, eBay/Amazon and partners"
        action={
          canCreate ? (
            <div className="flex gap-2">
              <Button variant="secondary" onClick={() => setMovementOpen(true)}>Record movement</Button>
              <Button onClick={() => setAddOpen(true)}>+ Add account</Button>
            </div>
          ) : undefined
        }
      />

      {error && (
        <div className="flex items-center justify-between gap-3 rounded-(--radius-card) border border-(--color-border) bg-(--color-surface) p-4">
          <p className="text-sm text-(--color-text-muted)">{error}</p>
          <Button variant="secondary" onClick={refresh}><RefreshCw size={15} aria-hidden /> Retry</Button>
        </div>
      )}

      {canCreate && unassigned.payouts > 0 && (
        <AssignPayoutBankBanner count={unassigned.payouts} banks={banks} onAssigned={refresh} />
      )}

      {(unassigned.expenses > 0 || unassigned.purchases > 0) && (
        <p className="text-sm text-(--color-text-muted)">
          {unassigned.expenses} expenses and {unassigned.purchases} purchases have no “Paid from” account yet and aren’t in
          any balance. Set it when you edit them.
        </p>
      )}

      {!loaded && !error ? (
        <p className="text-sm text-(--color-text-muted)">Loading accounts…</p>
      ) : (
        groups.map((g) => (
          <section key={g.kind} className="space-y-3">
            <h2 className="text-base font-semibold text-(--color-text-strong)">{g.label}</h2>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {g.accounts.map((a) => <AccountCard key={a.id} account={a} balance={balances[a.id]} currency={currency} />)}
            </div>
          </section>
        ))
      )}

      {onlyPlatforms && (
        <p className="text-sm text-(--color-text-muted)">
          Add your bank, credit card and each partner to start tracking where your money goes.
        </p>
      )}

      {hasArchived && (
        <Button variant="ghost" onClick={() => setShowArchived((v) => !v)}>
          {showArchived ? "Hide archived accounts" : "Show archived accounts"}
        </Button>
      )}

      {addOpen && (
        <AccountFormModal
          onClose={() => setAddOpen(false)}
          onSaved={(a) => { dispatch(accountSaved(a)); setAddOpen(false); dispatch(fetchAccountBalances(currency)); }}
        />
      )}
      {movementOpen && (
        <RecordMovementModal
          currency={currency}
          onClose={() => setMovementOpen(false)}
          onSaved={() => { setMovementOpen(false); dispatch(fetchAccountBalances(currency)); }}
        />
      )}
    </div>
  );
}
```

- [ ] **Step 6: Feature docs** — `accounts/CLAUDE.md` (route, file map for every file in this feature incl. `[id]` from Task 10, data flow: shared `moneyAccountsSlice` + feature `accountLedgerSlice`, RPCs, access levels, shared deps, test command `npx jest dashboard/accounts`) and `accounts/SKILL.md` (minimal file sets: "add a movement type" → 060 `money_direction_ok` + CHECK + `movementRules.ts` + test; "change a balance rule" → `money_account_entries` in 060 installer (new migration) + spec; Gotchas: balances are SECURITY DEFINER guarded by `accounts`; card = owed, partner = net contributed; entries before `opening_date` are ignored; payouts aren't movements; no UPDATE on movements). Add the row to `AGENTS.md`'s feature-folders table and `dashboard/CLAUDE.md`.

- [ ] **Step 7: Run** `npx jest dashboard/accounts` → PASS. **Step 8: Commit** — `feat(accounts): accounts overview page`.

---

### Task 10: Account profile page

**Files:**
- Create: `src/app/dashboard/accounts/[id]/page.tsx`
- Create: `src/app/dashboard/accounts/_components/PartnerSplit.tsx`
- Modify: `src/app/dashboard/accounts/{CLAUDE,SKILL}.md` (if not already covering `[id]`)

**Interfaces:**
- Consumes: `fetchAccountLedger`, `state.accountLedger`, `state.moneyAccounts`, `RecordMovementModal`, `AccountFormModal`, `RecordTransferModal`, `ledgerDescription`, `SOURCE_LABELS`, `balanceCaption`.

Read `node_modules/next/dist/docs/` for how a Client Component page reads a dynamic `[id]` param in this Next version (`useParams()` from `next/navigation` in a `"use client"` page) before writing Step 2.

- [ ] **Step 1: `PartnerSplit.tsx`**
```tsx
import { formatCurrency } from "@/lib/utils/currency";
import type { AccountBalance, Currency, MoneyAccount } from "@/types";

/** Direct contributions vs. costs paid personally, plus every partner's net side by side. */
export function PartnerSplit({ account, partners, balances, currency }: {
  account: MoneyAccount; partners: MoneyAccount[]; balances: Record<string, AccountBalance>; currency: Currency;
}) {
  const b = balances[account.id];
  const paidPersonally = b?.paid_from ?? 0;
  // money_out on a partner = contributions; withdrawals are money_in.
  const direct = (b?.money_out ?? 0) - paidPersonally;
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <div className="rounded-[var(--radius-card)] border border-[var(--color-border)] bg-[var(--color-surface)] p-4 space-y-1">
        <h3 className="text-base font-semibold text-(--color-text-strong)">What {account.name} put in</h3>
        <p className="text-sm text-(--color-text-base)">Money paid in: <span className="tabular-nums font-semibold">{formatCurrency(direct, currency)}</span></p>
        <p className="text-sm text-(--color-text-base)">Costs paid personally: <span className="tabular-nums font-semibold">{formatCurrency(paidPersonally, currency)}</span></p>
        <p className="text-sm text-(--color-text-base)">Taken out: <span className="tabular-nums font-semibold">{formatCurrency(b?.money_in ?? 0, currency)}</span></p>
      </div>
      <div className="rounded-[var(--radius-card)] border border-[var(--color-border)] bg-[var(--color-surface)] p-4 space-y-1">
        <h3 className="text-base font-semibold text-(--color-text-strong)">All partners (net contributed)</h3>
        {partners.map((p) => (
          <p key={p.id} className="flex justify-between text-sm text-(--color-text-base)">
            <span>{p.name}</span>
            <span className="tabular-nums font-semibold">{formatCurrency(balances[p.id]?.balance ?? 0, currency)}</span>
          </p>
        ))}
      </div>
    </div>
  );
}
```

- [ ] **Step 2: `[id]/page.tsx`**
```tsx
"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ChevronLeft, RefreshCw, Trash2 } from "lucide-react";
import { useAppDispatch, useAppSelector } from "@/store/hooks";
import { useAccess } from "@/store/useAccess";
import { addAuditLog } from "@/store/slices/auditLogsSlice";
import { accountSaved, fetchAccountBalances, fetchMoneyAccounts } from "@/store/slices/moneyAccountsSlice";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { DataTable } from "@/components/ui/DataTable";
import { FilterBar } from "@/components/ui/FilterBar";
import { Pagination } from "@/components/ui/Pagination";
import { StatCard } from "@/components/ui/StatCard";
import { useToast } from "@/components/ui/Toast";
import { DeleteConfirmModal } from "@/components/modals/DeleteConfirmModal";
import { RecordTransferModal } from "@/app/dashboard/_components/RecordTransferModal";
import { createTenantClient } from "@/lib/supabase/client";
import { writeAuditLog } from "@/lib/utils/audit";
import { formatCurrency } from "@/lib/utils/currency";
import { formatDate } from "@/lib/utils/date";
import { KIND_LABELS } from "@/lib/utils/moneyAccounts";
import type { DatePreset } from "@/lib/utils/filters";
import type { LedgerRow } from "@/types";
import { AccountFormModal } from "../_components/AccountFormModal";
import { RecordMovementModal } from "../_components/RecordMovementModal";
import { PartnerSplit } from "../_components/PartnerSplit";
import { fetchAccountLedger } from "../_store/accountLedgerSlice";
import { balanceCaption } from "../_lib/balanceDisplay";
import { ledgerDescription, SOURCE_LABELS } from "../_lib/ledgerRows";
import { DEFAULT_LEDGER_FILTERS, isDefaultLedgerFilters, type LedgerFilters } from "../_lib/ledgerFilters";
import type { MovementForm } from "../_lib/movementRules";

export default function AccountProfilePage() {
  const { id } = useParams<{ id: string }>();
  const dispatch = useAppDispatch();
  const { success, error: toastError } = useToast();
  const currency = useAppSelector((s) => s.companyProfile.profile?.currency) ?? "EUR";
  const { items, balances, loaded: accountsLoaded } = useAppSelector((s) => s.moneyAccounts);
  const ledgerState = useAppSelector((s) => s.accountLedger);
  const users = useAppSelector((s) => s.users.items);
  const { can } = useAccess();
  const canCreate = can("accounts", 2);
  const canManage = can("accounts", 3);
  const canRecordPayout = can("payouts", 2);

  const account = items.find((a) => a.id === id);
  const partners = items.filter((a) => a.kind === "partner" && !a.archived);
  const ledger = ledgerState.accountId === id ? ledgerState.ledger : null;
  const [filters, setFilters] = useState<LedgerFilters>(DEFAULT_LEDGER_FILTERS);
  const [movementInitial, setMovementInitial] = useState<Partial<MovementForm> | null>(null);
  const [editOpen, setEditOpen] = useState(false);
  const [payoutOpen, setPayoutOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<LedgerRow | null>(null);
  const [archiving, setArchiving] = useState(false);

  const load = (page: number, pageSize = ledgerState.pageSize, f = filters) =>
    dispatch(fetchAccountLedger({ accountId: id, currency, page, pageSize, filters: f }));

  useEffect(() => {
    if (!accountsLoaded) dispatch(fetchMoneyAccounts());
    dispatch(fetchAccountBalances(currency));
    dispatch(fetchAccountLedger({ accountId: id, currency, page: 1, pageSize: ledgerState.pageSize, filters: DEFAULT_LEDGER_FILTERS }));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load once per account/currency
  }, [id, currency]);

  function afterChange() {
    dispatch(fetchAccountBalances(currency));
    load(1);
  }

  function applyFilters(next: LedgerFilters) {
    setFilters(next);
    load(1, ledgerState.pageSize, next);
  }

  const userName = useMemo(() => {
    const byId = new Map(users.map((u) => [u.id, u.full_name || u.email]));
    return (uid: string | null) => (uid ? byId.get(uid) ?? "—" : "—");
  }, [users]);

  async function toggleArchive() {
    if (!account) return;
    setArchiving(true);
    try {
      const supabase = await createTenantClient();
      const { data, error } = await supabase.from("money_accounts").update({ archived: !account.archived }).eq("id", account.id).select().single();
      if (error || !data) {
        toastError(account.archived ? "Couldn't unarchive" : "Couldn't archive", "Please try again.");
        return;
      }
      dispatch(accountSaved(data));
      success(account.archived ? "Account unarchived" : "Account archived", account.name);
    } catch {
      toastError("Couldn't update the account", "Please check your connection and try again.");
    } finally {
      setArchiving(false);
    }
  }

  async function handleDeleteMovement(reason: string) {
    if (!deleteTarget?.source_id) return;
    const target = deleteTarget;
    try {
      const supabase = await createTenantClient();
      const { data, error } = await supabase.from("money_movements").delete().eq("id", target.source_id).select("id");
      if (error || !data || data.length === 0) {
        toastError("Delete failed", "You don't have permission to delete this movement, or it no longer exists.");
        return;
      }
      try {
        const { data: { user } } = await supabase.auth.getUser();
        if (user) {
          const log = await writeAuditLog(supabase, {
            userId: user.id, userEmail: user.email ?? "", action: "delete",
            entityType: "money_movement", entityId: target.source_id, metadata: { before: target, reason },
          });
          if (log) dispatch(addAuditLog(log));
        }
      } catch {
        // Best-effort: the movement is already deleted.
      }
      success("Movement deleted", `${formatCurrency(target.amount_in || target.amount_out, currency)} on ${formatDate(target.date)}.`);
      setDeleteTarget(null);
      afterChange();
    } catch {
      toastError("Delete failed", "Please check your connection and try again.");
    }
  }

  if (accountsLoaded && !account) {
    return (
      <div className="space-y-4">
        <Link href="/dashboard/accounts" className="inline-flex items-center gap-1 text-sm text-(--color-text-muted) hover:text-(--color-text-strong)">
          <ChevronLeft size={16} /> Accounts
        </Link>
        <p className="text-sm text-(--color-text-muted)">This account doesn&apos;t exist or you can&apos;t see it.</p>
      </div>
    );
  }

  const money = (n: number) => formatCurrency(n, currency);
  const columns = [
    { header: "Date", render: (r: LedgerRow) => <span className="text-sm text-(--color-text-muted) whitespace-nowrap">{formatDate(r.date)}</span> },
    {
      header: "Description",
      render: (r: LedgerRow) => (
        <span className="flex items-center gap-2 text-sm text-(--color-text-base)">
          <Badge label={SOURCE_LABELS[r.source]} variant={r.source === "movement" ? "info" : "default"} />
          {ledgerDescription(r)}
        </span>
      ),
    },
    {
      header: "Counterparty",
      render: (r: LedgerRow) => (
        <span className="text-sm text-(--color-text-muted)">{r.counterparty ?? (r.source === "payout" ? "No bank chosen" : "—")}</span>
      ),
    },
    { header: "In", render: (r: LedgerRow) => <span className="text-sm tabular-nums text-(--color-text-strong)">{r.amount_in ? money(r.amount_in) : ""}</span> },
    { header: "Out", render: (r: LedgerRow) => <span className="text-sm tabular-nums text-(--color-text-strong)">{r.amount_out ? money(r.amount_out) : ""}</span> },
    { header: "Balance", render: (r: LedgerRow) => <span className="text-sm font-semibold tabular-nums text-(--color-text-strong)">{money(r.running_balance)}</span> },
    { header: "Notes", detail: true, render: (r: LedgerRow) => <span className="text-sm">{r.notes ?? "—"}</span> },
    { header: "Recorded by", detail: true, render: (r: LedgerRow) => <span className="text-sm">{userName(r.created_by)}</span> },
    ...(canManage
      ? [{
          header: "Actions",
          render: (r: LedgerRow) =>
            r.source === "movement" ? (
              <Button size="icon" variant="danger" onClick={() => setDeleteTarget(r)} title="Delete"
                aria-label={`Delete movement on ${formatDate(r.date)}`}>
                <Trash2 size={15} />
              </Button>
            ) : null,
        }]
      : []),
  ];

  const contextActions = account && canCreate && !account.archived ? (
    account.kind === "bank" ? (
      <Button onClick={() => setMovementInitial({ type: "card_payment", fromId: account.id })}>Transfer / Pay card</Button>
    ) : account.kind === "credit_card" ? (
      <Button onClick={() => setMovementInitial({ type: "card_payment", toId: account.id })}>Record payment</Button>
    ) : account.kind === "partner" ? (
      <>
        <Button variant="secondary" onClick={() => setMovementInitial({ type: "withdrawal", toId: account.id })}>Record withdrawal</Button>
        <Button onClick={() => setMovementInitial({ type: "contribution", fromId: account.id })}>Record contribution</Button>
      </>
    ) : canRecordPayout ? (
      <Button onClick={() => setPayoutOpen(true)}>Record payout</Button>
    ) : null
  ) : null;

  return (
    <div className="space-y-6">
      <Link href="/dashboard/accounts" className="inline-flex items-center gap-1 text-sm text-(--color-text-muted) hover:text-(--color-text-strong)">
        <ChevronLeft size={16} /> Accounts
      </Link>

      {account && (
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <h1 className="text-2xl font-bold text-(--color-text-strong)">{account.name}</h1>
              <Badge label={KIND_LABELS[account.kind]} />
              {account.archived && <Badge label="Archived" variant="warning" />}
            </div>
            <p className="text-xs text-(--color-text-faint)">{balanceCaption(account.kind)}</p>
            <p className="text-2xl font-bold tabular-nums text-(--color-text-strong)">
              {balances[account.id] ? money(balances[account.id].balance) : "—"}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {canManage && <Button variant="ghost" onClick={() => setEditOpen(true)}>Edit</Button>}
            {canManage && account.kind !== "platform" && (
              <Button variant="ghost" onClick={toggleArchive} disabled={archiving}>
                {archiving ? "Saving…" : account.archived ? "Unarchive" : "Archive"}
              </Button>
            )}
            {contextActions}
          </div>
        </div>
      )}

      {account?.kind === "partner" && (
        <PartnerSplit account={account} partners={partners} balances={balances} currency={currency} />
      )}

      <FilterBar
        preset={filters.preset}
        onPresetChange={(v) => applyFilters({ ...filters, preset: v as DatePreset })}
        dateFrom={filters.dateFrom}
        onDateFromChange={(v) => applyFilters({ ...filters, dateFrom: v })}
        dateTo={filters.dateTo}
        onDateToChange={(v) => applyFilters({ ...filters, dateTo: v })}
        onPeriodChange={(preset, dateFrom, dateTo) => applyFilters({ preset, dateFrom, dateTo })}
        hasActive={!isDefaultLedgerFilters(filters)}
        onClear={() => applyFilters(DEFAULT_LEDGER_FILTERS)}
      />

      {ledger && (
        <div className="grid gap-4 sm:grid-cols-3">
          <StatCard label="Money in" value={money(ledger.money_in)} />
          <StatCard label="Money out" value={money(ledger.money_out)} />
          <StatCard label="Balance" value={`${money(ledger.opening)} → ${money(ledger.closing)}`} subtext="start → end of period" />
        </div>
      )}

      {ledgerState.error && (
        <div className="flex items-center justify-between gap-3 rounded-(--radius-card) border border-(--color-border) bg-(--color-surface) p-4">
          <p className="text-sm text-(--color-text-muted)">{ledgerState.error}</p>
          <Button variant="secondary" onClick={() => load(ledgerState.page)}><RefreshCw size={15} aria-hidden /> Retry</Button>
        </div>
      )}

      <div className={ledgerState.isFetching ? "opacity-60 pointer-events-none transition-opacity" : ""}>
        <DataTable
          columns={columns}
          rows={ledger?.rows ?? []}
          keyField="key"
          emptyMessage={
            !ledger
              ? ledgerState.error ? "History couldn't be loaded." : "Loading history…"
              : isDefaultLedgerFilters(filters) ? "Nothing recorded on this account yet." : "Nothing in this period."
          }
        />
        <Pagination
          page={ledgerState.page}
          pageSize={ledgerState.pageSize}
          total={ledger?.total ?? 0}
          onPageChange={(p) => load(p)}
          onPageSizeChange={(s) => load(1, s)}
        />
      </div>

      {movementInitial && (
        <RecordMovementModal
          initial={movementInitial}
          currency={currency}
          onClose={() => setMovementInitial(null)}
          onSaved={() => { setMovementInitial(null); afterChange(); }}
        />
      )}
      {editOpen && account && (
        <AccountFormModal
          account={account}
          onClose={() => setEditOpen(false)}
          onSaved={(a) => { dispatch(accountSaved(a)); setEditOpen(false); afterChange(); }}
        />
      )}
      {payoutOpen && account?.platform && (
        <RecordTransferModal
          platform={account.platform}
          currency={currency}
          onClose={() => setPayoutOpen(false)}
          onSaved={() => { setPayoutOpen(false); afterChange(); }}
        />
      )}
      <DeleteConfirmModal
        open={!!deleteTarget}
        title="Delete Movement"
        description={deleteTarget ? `This permanently deletes the ${ledgerDescription(deleteTarget).toLowerCase()} on ${formatDate(deleteTarget.date)}. Balances will be recalculated.` : ""}
        onConfirm={handleDeleteMovement}
        onClose={() => setDeleteTarget(null)}
      />
    </div>
  );
}
```
Check: `DataTable`'s `keyField` accepts `"key"` (a `keyof T`); if the `eslint-disable` directive is reported as unused by lint, remove it.

- [ ] **Step 3: Run** `npx jest dashboard/accounts` → PASS.

- [ ] **Step 4: Manual check request** — if the Playwright MCP is connected and `npm run dev` is already running, drive the browser; otherwise ask the user to run this checklist and report back:
  1. Accounts page shows eBay and Amazon cards; add a bank (opening €1 000, today), a Visa card (owed €0), two partners.
  2. Assign the bank to old payouts via the banner → bank balance goes up by their total.
  3. Add an expense "Paid from: Visa" €50 → Visa shows Owed €50; the Paid-from default is Visa next time.
  4. Bank profile → Transfer / Pay card €50 → bank −€50, Visa owed €0.
  5. Partner profile → Record contribution €200 to bank → partner net €200, bank +€200; Record withdrawal €100 → partner €100.
  6. Expense "Paid from: <partner>" €30 → partner net €130; split card shows "Costs paid personally €30".
  7. Home eBay card unchanged for old data; an expense paid from Visa with "eBay" in its title no longer reduces the eBay card.
  8. An accountant user sees Accounts read-only (no buttons).

- [ ] **Step 5: Commit** — `feat(accounts): account profile page with ledger and partner split`.

---

### Task 11: Wrap-up

- [ ] **Step 1:** `npx jest dashboard/accounts dashboard/expenses dashboard/purchases dashboard/payouts src/lib/permissions src/lib/utils/moneyAccounts src/store/slices/moneyAccountsSlice src/app/dashboard/_lib` → all PASS.
- [ ] **Step 2:** `uv run .claude/verifiers/verify_changes.py` → no new findings (fix or justify any).
- [ ] **Step 3:** Push and open the PR (`gh pr create`), body: summary, migration apply order (055 → 060 → 005) and status, manual checklist from Task 10 Step 4, follow-ups: Paid-from list filter (needs `get_expenses_summary`/`get_purchases_summary` param), deep links from ledger rows, non-eBay/Amazon sales, per-connected-account platform accounts, reconciliation (sub-project 2), reports (sub-project 3). End the body with the Claude Code attribution line.
- [ ] **Step 4:** Update memory `money-accounts-project.md` with the PR number.
