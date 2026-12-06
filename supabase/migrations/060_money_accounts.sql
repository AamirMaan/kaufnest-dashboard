-- supabase/migrations/060_money_accounts.sql
-- ============================================================
-- 060 — money accounts, movements, partner capital
-- Design: docs/superpowers/specs/2026-11-26-money-accounts-design.md
--
-- public.install_money_accounts(schema) does everything for ONE tenant
-- schema; run on every tenant below and called by provision_tenant_schema()
-- (005) just before install_section_permissions.
--
-- Requires 058 (expenses.external_ref) to be applied first.
--
-- APPLY ORDER: 058 → re-apply 055 (adds the 'accounts' section + policies for
-- the tables created here) → this file → re-apply 005.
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
      IF NEW.to_account_id IS NOT NULL
         AND (SELECT archived FROM money_accounts WHERE id = NEW.to_account_id) THEN
        RAISE EXCEPTION 'MONEY_ACCOUNT_ARCHIVED' USING ERRCODE = 'check_violation';
      END IF;
      -- A payout dated before the bank's opening date would leave the platform
      -- balance and never reach the bank's (entries before opening_date are ignored).
      IF NEW.to_account_id IS NOT NULL
         AND NEW.date < (SELECT opening_date FROM money_accounts WHERE id = NEW.to_account_id) THEN
        RAISE EXCEPTION 'MONEY_PAYOUT_BEFORE_OPENING' USING ERRCODE = 'check_violation';
      END IF;
      -- Choosing a bank changes its balance: same Accounts-edit bar as Paid from.
      -- Server-side callers (no auth.uid) are exempt.
      IF NEW.to_account_id IS NOT NULL AND auth.uid() IS NOT NULL
         AND (TG_OP = 'INSERT' OR NEW.to_account_id IS DISTINCT FROM OLD.to_account_id)
         AND current_user_access('accounts') < 2 THEN
        RAISE EXCEPTION 'MONEY_ACCOUNTS_ACCESS' USING ERRCODE = 'insufficient_privilege';
      END IF;
      RETURN NEW;
    END
    $f$$q$, s);
  EXECUTE format('DROP TRIGGER IF EXISTS platform_payouts_validate_bank ON %1$I.platform_payouts', s);
  EXECUTE format('CREATE TRIGGER platform_payouts_validate_bank BEFORE INSERT OR UPDATE OF to_account_id ON %1$I.platform_payouts FOR EACH ROW EXECUTE FUNCTION %1$I.platform_payouts_validate_bank()', s);

  -- kind/platform are fixed once created: changing them would flip the balance sign
  -- and bypass the direction check (which only fires on INSERT).
  EXECUTE format($q$
    CREATE OR REPLACE FUNCTION %1$I.money_accounts_lock_kind()
    RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = %1$I AS $f$
    BEGIN
      IF NEW.kind IS DISTINCT FROM OLD.kind OR NEW.platform IS DISTINCT FROM OLD.platform THEN
        RAISE EXCEPTION 'MONEY_ACCOUNT_KIND_LOCKED' USING ERRCODE = 'check_violation';
      END IF;
      -- platform balances derive from sales/payouts; the Home card ignores any opening value
      IF OLD.kind = 'platform'
         AND (NEW.opening_balance IS DISTINCT FROM OLD.opening_balance
              OR NEW.opening_date IS DISTINCT FROM OLD.opening_date) THEN
        RAISE EXCEPTION 'MONEY_PLATFORM_OPENING_LOCKED' USING ERRCODE = 'check_violation';
      END IF;
      -- eBay/Amazon accounts back the platform balances and eBay charge defaults; never archived
      IF OLD.kind = 'platform' AND NEW.archived AND NOT OLD.archived THEN
        RAISE EXCEPTION 'MONEY_PLATFORM_ARCHIVE_LOCKED' USING ERRCODE = 'check_violation';
      END IF;
      RETURN NEW;
    END
    $f$$q$, s);
  EXECUTE format('DROP TRIGGER IF EXISTS money_accounts_lock_kind ON %1$I.money_accounts', s);
  EXECUTE format('CREATE TRIGGER money_accounts_lock_kind BEFORE UPDATE OF kind, platform, opening_balance, opening_date, archived ON %1$I.money_accounts FOR EACH ROW EXECUTE FUNCTION %1$I.money_accounts_lock_kind()', s);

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

  -- Paid-from validation: the UI hides archived/platform accounts, but the DB must refuse them too.
  -- Only checked when the value changes, so old rows pointing at a later-archived account still save.
  -- Named expenses_validate_paid_from so it fires after expenses_default_paid_from (alphabetical).
  -- Setting or clearing Paid from needs Accounts edit (>= 2). Skipped for server-side writes
  -- (auth.uid() IS NULL) and for the eBay-balance default on an eBay charge, so a user-run
  -- eBay import still works without Accounts access. external_ref is read via to_jsonb
  -- because purchases has no such column.
  EXECUTE format($q$
    CREATE OR REPLACE FUNCTION %1$I.validate_paid_from_account()
    RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = %1$I AS $f$
    DECLARE
      acct money_accounts;
      v_found boolean := false;
      v_ebay_default boolean := false;
    BEGIN
      IF TG_OP = 'INSERT' AND NEW.paid_from_account_id IS NULL THEN
        RETURN NEW;
      END IF;
      IF TG_OP = 'UPDATE' AND NEW.paid_from_account_id IS NOT DISTINCT FROM OLD.paid_from_account_id THEN
        RETURN NEW;
      END IF;
      IF NEW.paid_from_account_id IS NOT NULL THEN
        SELECT * INTO acct FROM money_accounts WHERE id = NEW.paid_from_account_id;
        v_found := FOUND;
        v_ebay_default := v_found
          AND TG_TABLE_NAME = 'expenses'
          AND acct.kind = 'platform' AND acct.platform = 'ebay'
          AND left(coalesce(to_jsonb(NEW) ->> 'external_ref', ''), 5) = 'ebay:';
      END IF;
      IF auth.uid() IS NOT NULL AND NOT v_ebay_default AND current_user_access('accounts') < 2 THEN
        RAISE EXCEPTION 'MONEY_ACCOUNTS_ACCESS' USING ERRCODE = 'insufficient_privilege';
      END IF;
      IF v_found THEN
        IF acct.archived THEN
          RAISE EXCEPTION 'MONEY_ACCOUNT_ARCHIVED' USING ERRCODE = 'check_violation';
        END IF;
        IF TG_TABLE_NAME = 'purchases' AND acct.kind = 'platform' THEN
          RAISE EXCEPTION 'MONEY_PURCHASE_FROM_PLATFORM' USING ERRCODE = 'check_violation';
        END IF;
      END IF;
      RETURN NEW;
    END
    $f$$q$, s);
  EXECUTE format('DROP TRIGGER IF EXISTS expenses_validate_paid_from ON %1$I.expenses', s);
  EXECUTE format('CREATE TRIGGER expenses_validate_paid_from BEFORE INSERT OR UPDATE OF paid_from_account_id ON %1$I.expenses FOR EACH ROW EXECUTE FUNCTION %1$I.validate_paid_from_account()', s);
  EXECUTE format('DROP TRIGGER IF EXISTS purchases_validate_paid_from ON %1$I.purchases', s);
  EXECUTE format('CREATE TRIGGER purchases_validate_paid_from BEFORE INSERT OR UPDATE OF paid_from_account_id ON %1$I.purchases FOR EACH ROW EXECUTE FUNCTION %1$I.validate_paid_from_account()', s);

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
            v_exp int; v_pur int; v_pay int; v_ord int;
    BEGIN
      IF current_user_access('accounts') < 1 THEN RETURN NULL; END IF;
      -- Definer RPC: rows from sections the caller cannot view keep their
      -- amounts (balances stay right) but lose their descriptive fields.
      v_exp := current_user_access('expenses');
      v_pur := current_user_access('purchases');
      v_pay := current_user_access('payouts');
      v_ord := current_user_access('orders');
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
        WHERE (p_from IS NULL OR entry_date >= p_from) AND entry_date <= coalesce(p_to, current_date)
      ),
      pg AS (
        SELECT period.*,
               CASE period.source WHEN 'expense' THEN v_exp < 1 WHEN 'purchase' THEN v_pur < 1
                                  WHEN 'payout' THEN v_pay < 1 WHEN 'sales' THEN v_ord < 1
                                  ELSE false END AS masked
        FROM period
        ORDER BY entry_date DESC, created_at DESC, source_id DESC
        OFFSET greatest(coalesce(p_offset, 0), 0) LIMIT least(greatest(coalesce(p_limit, 50), 1), 200)
      )
      SELECT jsonb_build_object(
        'opening', acct.opening_balance + coalesce((SELECT sum(delta) FROM e WHERE p_from IS NOT NULL AND entry_date < p_from), 0),
        'closing', acct.opening_balance + coalesce((SELECT sum(delta) FROM e WHERE entry_date <= coalesce(p_to, current_date)), 0),
        'money_in', coalesce((SELECT sum(amount_in) FROM period), 0),
        'money_out', coalesce((SELECT sum(amount_out) FROM period), 0),
        'total', (SELECT count(*) FROM period),
        'rows', coalesce((SELECT jsonb_agg(jsonb_build_object(
                   'date', entry_date, 'source', source, 'source_id', source_id,
                   'label', CASE WHEN NOT masked THEN label
                                 WHEN source = 'expense' THEN 'Expense'
                                 WHEN source = 'purchase' THEN 'Purchase'
                                 WHEN source = 'payout' THEN 'Payout'
                                 ELSE 'Sales earned' END,
                   'counterparty', CASE WHEN masked THEN NULL ELSE counterparty END,
                   'amount_in', amount_in, 'amount_out', amount_out,
                   'running_balance', running_balance,
                   'notes', CASE WHEN masked THEN NULL ELSE notes END,
                   'created_by', CASE WHEN masked THEN NULL ELSE created_by END)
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
                   'paid_from', coalesce(t.pf, 0),
                   'contributed', coalesce(t.ct, 0),
                   'withdrawn', coalesce(t.wd, 0)))
          FROM money_accounts a
          LEFT JOIN LATERAL (
            SELECT sum((x.amount_in - x.amount_out) * CASE WHEN a.kind IN ('bank', 'platform') THEN 1 ELSE -1 END) AS delta,
                   sum(x.amount_in) AS mi,
                   sum(x.amount_out) AS mo,
                   sum(x.amount_out - x.amount_in) FILTER (WHERE x.source IN ('expense', 'purchase')) AS pf,
                   sum(x.amount_out) FILTER (WHERE x.source = 'movement') AS ct,
                   sum(x.amount_in) FILTER (WHERE x.source = 'movement') AS wd
            FROM money_account_entries(a.id, p_currency) x
            WHERE x.entry_date <= current_date  -- balance as of today, like the Home card and the ledger (which also stops at current_date unless an end date is chosen)
          ) t ON true), '[]'::jsonb),
        'unassigned_expenses', (SELECT count(*) FROM expenses WHERE paid_from_account_id IS NULL),
        'unassigned_purchases', (SELECT count(*) FROM purchases WHERE paid_from_account_id IS NULL),
        -- Only payouts an active bank could take (assign_payout_bank skips payouts before the bank's opening date);
        -- with no active bank yet, count them all so the banner can say "add a bank first".
        'unassigned_payouts', (SELECT count(*) FROM platform_payouts pp
                               WHERE pp.to_account_id IS NULL AND pp.currency = p_currency
                                 AND (NOT EXISTS (SELECT 1 FROM money_accounts b WHERE b.kind = 'bank' AND NOT b.archived)
                                      OR EXISTS (SELECT 1 FROM money_accounts b
                                                 WHERE b.kind = 'bank' AND NOT b.archived
                                                   AND (b.opening_date IS NULL OR pp.date >= b.opening_date))))
      );
    END
    $f$$q$, s);

  -- Only company-currency payouts dated on/after the bank's opening date: earlier ones are
  -- already inside its opening balance, and other currencies don't belong in its ledger.
  EXECUTE format('DROP FUNCTION IF EXISTS %1$I.assign_payout_bank(uuid)', s);
  EXECUTE format($q$
    CREATE OR REPLACE FUNCTION %1$I.assign_payout_bank(p_account_id uuid, p_currency text)
    RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path = %1$I AS $f$
    DECLARE n int; v_opening date;
    BEGIN
      IF current_user_access('accounts') < 2 OR current_user_access('payouts') < 2 THEN
        RAISE EXCEPTION 'insufficient_privilege' USING ERRCODE = 'insufficient_privilege';
      END IF;
      IF (SELECT kind FROM money_accounts WHERE id = p_account_id AND NOT archived) IS DISTINCT FROM 'bank' THEN
        RAISE EXCEPTION 'MONEY_PAYOUT_NOT_BANK' USING ERRCODE = 'check_violation';
      END IF;
      SELECT opening_date INTO v_opening FROM money_accounts WHERE id = p_account_id;
      UPDATE platform_payouts SET to_account_id = p_account_id
       WHERE to_account_id IS NULL
         AND currency = p_currency
         AND (v_opening IS NULL OR date >= v_opening);
      GET DIAGNOSTICS n = ROW_COUNT;
      RETURN n;
    END
    $f$$q$, s);

  EXECUTE format('REVOKE ALL ON FUNCTION %1$I.get_account_ledger(uuid, text, date, date, int, int) FROM PUBLIC, anon', s);
  EXECUTE format('GRANT EXECUTE ON FUNCTION %1$I.get_account_ledger(uuid, text, date, date, int, int) TO authenticated, service_role', s);
  EXECUTE format('REVOKE ALL ON FUNCTION %1$I.get_account_balances(text) FROM PUBLIC, anon', s);
  EXECUTE format('GRANT EXECUTE ON FUNCTION %1$I.get_account_balances(text) TO authenticated, service_role', s);
  EXECUTE format('REVOKE ALL ON FUNCTION %1$I.assign_payout_bank(uuid, text) FROM PUBLIC, anon', s);
  EXECUTE format('GRANT EXECUTE ON FUNCTION %1$I.assign_payout_bank(uuid, text) TO authenticated, service_role', s);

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
