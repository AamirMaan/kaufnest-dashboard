-- Verifies 060 (money accounts) on ONE tenant schema. Operator tool, not a migration.
-- Run right after applying 060 (psql -f, or paste into the Supabase SQL editor).
-- Everything runs inside BEGIN ... ROLLBACK, so no data is left behind. Any failed
-- check raises an exception and aborts the script; success ends with 'all 060 checks passed'.
--
-- CHANGE THE SCHEMA NAME on the SET LOCAL line below to the tenant you are checking.
-- Requires: 058 + 060 applied, and >= 1 active admin/super_admin profile in that tenant.
--
-- Impersonation: the guarded SECURITY DEFINER functions (current_user_access,
-- get_account_balances, get_account_ledger, get_platform_running_balance) read the caller
-- from auth.uid() (claims.sub) and is_tenant_member() (claims.app_metadata.tenant_schema).
-- We set request.jwt.claims for an existing admin, so they return data. No SET ROLE is
-- needed: the script runs as the owner and the definer functions work as in production.
BEGIN;
SET LOCAL search_path = tenant_boughtopia, public;  -- verifier:allow hardcoded-tenant-schema, migration-hardcodes-schema

SELECT set_config('request.jwt.claims', json_build_object(
  'sub', (SELECT id FROM profiles WHERE role IN ('super_admin', 'admin') AND status = 'active' ORDER BY role DESC LIMIT 1),
  'role', 'authenticated',
  'app_metadata', json_build_object('tenant_schema', current_schema())
)::text, true);

-- Fixtures -------------------------------------------------------------
CREATE TEMP TABLE v ON COMMIT DROP AS
SELECT gen_random_uuid() AS bank, gen_random_uuid() AS bank2, gen_random_uuid() AS card,
       gen_random_uuid() AS partner,
       (SELECT id FROM profiles WHERE role IN ('super_admin', 'admin') AND status = 'active' ORDER BY role DESC LIMIT 1) AS usr;

INSERT INTO money_accounts (id, name, kind, opening_balance, opening_date) VALUES
  ((SELECT bank FROM v),    'verify-060 bank',    'bank',        1000, current_date - 10),
  ((SELECT bank2 FROM v),   'verify-060 bank2',   'bank',        0,    NULL),
  ((SELECT card FROM v),    'verify-060 card',    'credit_card', 0,    NULL),
  ((SELECT partner FROM v), 'verify-060 partner', 'partner',     0,    NULL);

-- Platform account: make it a clean slate so it must equal the Home card figure.
UPDATE money_accounts SET opening_balance = 0, opening_date = NULL WHERE platform = 'ebay';

INSERT INTO money_movements (date, amount, type, from_account_id, to_account_id) VALUES
  (current_date, 300, 'contribution', (SELECT partner FROM v), (SELECT bank FROM v)),
  (current_date, 200, 'card_payment', (SELECT bank FROM v),    (SELECT card FROM v)),
  (current_date, 100, 'withdrawal',   (SELECT bank FROM v),    (SELECT partner FROM v)),
  (current_date, 50,  'transfer',     (SELECT bank FROM v),    (SELECT bank2 FROM v)),
  (current_date, 25,  'contribution', (SELECT partner FROM v), (SELECT card FROM v));

INSERT INTO expenses (title, amount, currency, category, date, created_by, paid_from_account_id) VALUES
  ('verify-060 card expense',    60,  'EUR', 'other', current_date,      (SELECT usr FROM v), (SELECT card FROM v)),
  ('verify-060 partner expense', 40,  'EUR', 'other', current_date,      (SELECT usr FROM v), (SELECT partner FROM v)),
  ('verify-060 pre-opening',     777, 'EUR', 'other', current_date - 20, (SELECT usr FROM v), (SELECT bank FROM v));
-- Unassigned, names the platform -> counts against eBay.
INSERT INTO expenses (title, amount, currency, category, date, created_by)
VALUES ('verify-060 ebay fee', 15, 'EUR', 'other', current_date, (SELECT usr FROM v));

INSERT INTO purchases (product_name, quantity, unit_price, total_amount, currency, date, created_by, paid_from_account_id) VALUES
  ('verify-060 purchase',     1, 80, 80, 'EUR', current_date,     (SELECT usr FROM v), (SELECT bank FROM v)),
  ('verify-060 future-dated', 1, 33, 33, 'EUR', current_date + 5, (SELECT usr FROM v), (SELECT bank FROM v));

INSERT INTO sales (platform, product_name, quantity, unit_price, total_amount, currency, date, status, created_by)
VALUES ('ebay', 'verify-060 sale', 1, 1000, 1000, 'EUR', current_date, 'pending', (SELECT usr FROM v));

INSERT INTO platform_payouts (platform, amount, currency, date, to_account_id, created_by)
VALUES ('ebay', 500, 'EUR', current_date, (SELECT bank FROM v), (SELECT usr FROM v));

CREATE FUNCTION pg_temp.bal(p_id uuid) RETURNS numeric LANGUAGE sql AS $$
  SELECT (e ->> 'balance')::numeric
  FROM jsonb_array_elements(get_account_balances('EUR') -> 'accounts') e
  WHERE e ->> 'account_id' = p_id::text
$$;

-- Assertions -----------------------------------------------------------
-- Bank cash: 1000 +300 -200 -100 -50 -80 +500 = 1370. The 777 expense predates
-- opening_date and the 33 purchase is future-dated: both excluded.
DO $$ DECLARE got numeric := pg_temp.bal((SELECT bank FROM v)); BEGIN
  IF got IS DISTINCT FROM 1370 THEN RAISE EXCEPTION 'bank balance: expected 1370, got %', got; END IF;
END $$;

DO $$ DECLARE got numeric := pg_temp.bal((SELECT bank2 FROM v)); BEGIN
  IF got IS DISTINCT FROM 50 THEN RAISE EXCEPTION 'bank2 balance: expected 50, got %', got; END IF;
END $$;

-- Card owed: 60 expense - 200 payment - 25 contribution = -165 (in credit).
DO $$ DECLARE got numeric := pg_temp.bal((SELECT card FROM v)); BEGIN
  IF got IS DISTINCT FROM -165 THEN RAISE EXCEPTION 'card balance: expected -165, got %', got; END IF;
END $$;

-- Partner net contributed: 300 + 25 + 40 paid personally - 100 withdrawn = 265.
DO $$ DECLARE got numeric := pg_temp.bal((SELECT partner FROM v)); BEGIN
  IF got IS DISTINCT FROM 265 THEN RAISE EXCEPTION 'partner balance: expected 265, got %', got; END IF;
END $$;

-- Partner split: contributed = movements out (300 + 25), withdrawn = movements in (100),
-- paid_from = the 40 expense paid personally.
DO $$ DECLARE a jsonb; BEGIN
  SELECT e INTO a FROM jsonb_array_elements(get_account_balances('EUR') -> 'accounts') e
  WHERE e ->> 'account_id' = (SELECT partner FROM v)::text;
  IF (a ->> 'contributed')::numeric IS DISTINCT FROM 325 THEN
    RAISE EXCEPTION 'partner contributed: expected 325, got %', a ->> 'contributed'; END IF;
  IF (a ->> 'withdrawn')::numeric IS DISTINCT FROM 100 THEN
    RAISE EXCEPTION 'partner withdrawn: expected 100, got %', a ->> 'withdrawn'; END IF;
  IF (a ->> 'paid_from')::numeric IS DISTINCT FROM 40 THEN
    RAISE EXCEPTION 'partner paid_from: expected 40, got %', a ->> 'paid_from'; END IF;
END $$;

-- Ledger: with no p_to the period ends today (closing, rows, totals and running balance
-- agree), so the future-dated 33 is excluded: 6 bank entries.
DO $$ DECLARE l jsonb := get_account_ledger((SELECT bank FROM v), 'EUR', NULL, NULL, 0, 50); BEGIN
  IF (l ->> 'closing')::numeric IS DISTINCT FROM 1370 THEN
    RAISE EXCEPTION 'ledger closing: expected 1370, got %', l ->> 'closing'; END IF;
  IF (l ->> 'total')::int IS DISTINCT FROM 6 THEN
    RAISE EXCEPTION 'ledger entry count: expected 6, got %', l ->> 'total'; END IF;
END $$;
-- An explicit future p_to does count the future-dated row: 1370 - 33 = 1337.
DO $$ DECLARE l jsonb := get_account_ledger((SELECT bank FROM v), 'EUR', NULL, current_date + 10, 0, 50); BEGIN
  IF (l ->> 'closing')::numeric IS DISTINCT FROM 1337 THEN
    RAISE EXCEPTION 'ledger closing to future p_to: expected 1337, got %', l ->> 'closing'; END IF;
  IF (l ->> 'total')::int IS DISTINCT FROM 7 THEN
    RAISE EXCEPTION 'ledger entry count to future p_to: expected 7, got %', l ->> 'total'; END IF;
END $$;
-- Payouts to an archived bank are rejected.
DO $$ BEGIN
  UPDATE money_accounts SET archived = true WHERE id = (SELECT bank2 FROM v);
  BEGIN
    INSERT INTO platform_payouts (platform, amount, currency, date, to_account_id, created_by)
    VALUES ('ebay', 1, 'EUR', current_date, (SELECT bank2 FROM v), (SELECT usr FROM v));
    RAISE EXCEPTION 'payout to archived bank was accepted';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM <> 'MONEY_ACCOUNT_ARCHIVED' THEN RAISE; END IF;
  END;
  UPDATE money_accounts SET archived = false WHERE id = (SELECT bank2 FROM v);
END $$;
-- Purchases can't be paid from a platform account; expenses can't be paid from an archived one.
DO $$ BEGIN
  BEGIN
    INSERT INTO purchases (product_name, quantity, unit_price, total_amount, currency, date, created_by, paid_from_account_id)
    VALUES ('verify-060 bad purchase', 1, 1, 1, 'EUR', current_date, (SELECT usr FROM v), (SELECT id FROM money_accounts WHERE platform = 'ebay'));
    RAISE EXCEPTION 'purchase paid from eBay account was accepted';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM <> 'MONEY_PURCHASE_FROM_PLATFORM' THEN RAISE; END IF;
  END;
END $$;
DO $$ BEGIN
  UPDATE money_accounts SET archived = true WHERE id = (SELECT bank2 FROM v);
  BEGIN
    INSERT INTO expenses (title, amount, currency, category, date, created_by, paid_from_account_id)
    VALUES ('verify-060 bad expense', 1, 'EUR', 'other', current_date, (SELECT usr FROM v), (SELECT bank2 FROM v));
    RAISE EXCEPTION 'expense paid from archived account was accepted';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM <> 'MONEY_ACCOUNT_ARCHIVED' THEN RAISE; END IF;
  END;
  UPDATE money_accounts SET archived = false WHERE id = (SELECT bank2 FROM v);
END $$;
DO $$ DECLARE l jsonb := get_account_ledger((SELECT bank FROM v), 'EUR', current_date - 5, NULL, 0, 50); BEGIN
  IF (l ->> 'opening')::numeric IS DISTINCT FROM 1000 THEN
    RAISE EXCEPTION 'ledger opening at p_from: expected 1000, got %', l ->> 'opening'; END IF;
END $$;

-- eBay account balance == Home card figure (earned - expenses - transferred).
DO $$
DECLARE acct numeric; home numeric; BEGIN
  SELECT pg_temp.bal(id) INTO acct FROM money_accounts WHERE platform = 'ebay';
  SELECT earned - expenses - transferred INTO home FROM get_platform_running_balance(current_date, 'EUR') WHERE platform = 'ebay';
  IF acct IS DISTINCT FROM home THEN
    RAISE EXCEPTION 'ebay account vs Home card: account %, Home %', acct, home; END IF;
END $$;

SELECT 'all 060 checks passed';
ROLLBACK;
