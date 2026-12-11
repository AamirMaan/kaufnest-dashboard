-- supabase/migrations/061_sales_paid_into.sql
-- ============================================================
-- 061 — direct sales paid straight into a bank account
--
-- A sale on a platform other than eBay/Amazon (e.g. a buyer who paid by bank
-- transfer) can name the bank it was paid into: sales.paid_into_account_id.
-- Such a sale counts as money in on that bank's ledger and balance.
-- eBay/Amazon sales can't take one: their money reaches a bank via payouts.
--
-- public.install_sale_paid_into(schema) does everything for ONE tenant
-- schema; run on every tenant below and called by provision_tenant_schema()
-- (005) right after install_money_accounts.
--
-- It REPLACES 060's money_account_entries (adds the direct-sale branch).
-- Re-running install_money_accounts would drop that branch again, so always
-- run install_sale_paid_into after it (005 does).
--
-- APPLY ORDER: 060 → this file → re-apply 005.
-- No literal percent signs inside format() strings.
-- ============================================================

CREATE OR REPLACE FUNCTION public.install_sale_paid_into(schema_name text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $inst$
DECLARE
  s text := schema_name;
BEGIN
  IF to_regclass(format('%I.money_accounts', s)) IS NULL THEN
    RAISE EXCEPTION 'install_sale_paid_into(%): money_accounts missing, apply 060 first', s;
  END IF;

  -- ── 1. column ───────────────────────────────────────────────────────
  EXECUTE format('ALTER TABLE %1$I.sales ADD COLUMN IF NOT EXISTS paid_into_account_id uuid REFERENCES %1$I.money_accounts(id) ON DELETE RESTRICT', s);
  EXECUTE format('CREATE INDEX IF NOT EXISTS idx_sales_paid_into ON %1$I.sales (paid_into_account_id) WHERE paid_into_account_id IS NOT NULL', s);

  -- ── 2. validation ───────────────────────────────────────────────────
  EXECUTE format($q$
    CREATE OR REPLACE FUNCTION %1$I.sales_validate_paid_into()
    RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = %1$I AS $f$
    DECLARE acct money_accounts; v_changed boolean;
    BEGIN
      v_changed := TG_OP = 'INSERT' OR NEW.paid_into_account_id IS DISTINCT FROM OLD.paid_into_account_id;
      -- Setting or clearing the bank changes its balance: Accounts edit, like Paid from.
      -- Server-side callers (no auth.uid) are exempt.
      IF v_changed AND auth.uid() IS NOT NULL AND current_user_access('accounts') < 2
         AND (NEW.paid_into_account_id IS NOT NULL OR TG_OP = 'UPDATE') THEN
        RAISE EXCEPTION 'MONEY_ACCOUNTS_ACCESS' USING ERRCODE = 'insufficient_privilege';
      END IF;
      IF NEW.paid_into_account_id IS NULL THEN
        RETURN NEW;
      END IF;
      SELECT * INTO acct FROM money_accounts WHERE id = NEW.paid_into_account_id;
      IF acct.kind IS DISTINCT FROM 'bank' THEN
        RAISE EXCEPTION 'MONEY_SALE_NOT_BANK' USING ERRCODE = 'check_violation';
      END IF;
      IF v_changed AND acct.archived THEN
        RAISE EXCEPTION 'MONEY_ACCOUNT_ARCHIVED' USING ERRCODE = 'check_violation';
      END IF;
      -- eBay/Amazon money reaches a bank through payouts; counting it here too would double it.
      IF NEW.platform IN ('ebay', 'amazon') THEN
        RAISE EXCEPTION 'MONEY_SALE_PLATFORM_PAID' USING ERRCODE = 'check_violation';
      END IF;
      -- Entries before a bank's opening date are ignored by its ledger.
      IF acct.opening_date IS NOT NULL AND NEW.date < acct.opening_date THEN
        RAISE EXCEPTION 'MONEY_SALE_BEFORE_OPENING' USING ERRCODE = 'check_violation';
      END IF;
      RETURN NEW;
    END
    $f$$q$, s);
  EXECUTE format('DROP TRIGGER IF EXISTS sales_validate_paid_into ON %1$I.sales', s);
  EXECUTE format('CREATE TRIGGER sales_validate_paid_into BEFORE INSERT OR UPDATE OF paid_into_account_id, platform, date ON %1$I.sales FOR EACH ROW EXECUTE FUNCTION %1$I.sales_validate_paid_into()', s);

  -- ── 3. ledger entries (060's function + the direct-sale branch) ─────
  -- A direct sale brings in what the buyer paid: items + shipping charged.
  -- Returned/cancelled sales bring in nothing, as on the platform branch.
  -- source 'sales' keeps get_account_ledger's Orders masking working unchanged.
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
        UNION ALL
        SELECT s.date, s.created_at, 'sales', s.id, s.product_name, coalesce(s.buyer_name, 'Direct sale'),
               greatest(n.received, 0), greatest(-n.received, 0), s.description, s.created_by
        FROM a JOIN sales s ON a.kind = 'bank' AND s.paid_into_account_id = a.id
        CROSS JOIN LATERAL (SELECT s.total_amount + coalesce(s.shipping_charged, 0) AS received) n
        WHERE s.currency = p_currency AND s.status NOT IN ('returned', 'cancelled')
      )
      SELECT r.* FROM raw r, a
      WHERE a.opening_date IS NULL OR r.entry_date >= a.opening_date
    $f$$q$, s);
  EXECUTE format('REVOKE ALL ON FUNCTION %1$I.money_account_entries(uuid, text) FROM PUBLIC, anon, authenticated', s);
END
$inst$;

COMMENT ON FUNCTION public.install_sale_paid_into(text) IS
  'Direct sales paid into a bank (061): sales.paid_into_account_id + ledger branch. Idempotent; called by 061 and provision_tenant_schema() after install_money_accounts.';
REVOKE ALL ON FUNCTION public.install_sale_paid_into(text) FROM PUBLIC, anon, authenticated;

SELECT public.run_on_all_tenant_schemas($$
  SELECT public.install_sale_paid_into('{{schema}}');
$$);
