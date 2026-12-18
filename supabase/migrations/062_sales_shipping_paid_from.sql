-- supabase/migrations/062_sales_shipping_paid_from.sql
-- ============================================================
-- 062 — who paid an order's shipping
--
-- sales.shipping_paid_from_account_id names the bank, credit card or partner
-- that paid the order's shipping_cost (e.g. a label bought with your own card
-- instead of through eBay). NULL keeps the old rule: an eBay/Amazon order's
-- shipping cost comes out of that platform's balance.
--
-- When it is set:
--   * the platform's "Sales earned" net no longer subtracts shipping_cost
--     (money_account_entries + get_platform_running_balance);
--   * the chosen account gets a 'shipping' entry: shipping_cost out, on the
--     order's date, whatever the order's status (the label was paid for).
-- Partners and cards follow their usual signs (060): out = more contributed /
-- more owed.
--
-- public.install_sale_shipping_paid_from(schema) does everything for ONE
-- tenant schema; run on every tenant below and called by
-- provision_tenant_schema() (005) right after install_sale_paid_into.
--
-- It REPLACES money_account_entries (061's version + the shipping branch),
-- get_platform_running_balance, get_account_ledger and get_account_balances
-- (060's versions + 'shipping'). Re-running 060 or 061 would drop those
-- changes again, so always run this after them (005 does).
-- Replacing get_platform_running_balance overwrites 055's guarded wrapper, so
-- the installer ends by re-running install_section_permissions (as 060 does).
--
-- KNOWN GAP: get_sales_overview's per-period platformBalance.shippingFees
-- (Home eBay/Amazon card's period "balance" line) still counts every order's
-- shipping. The card's "still in account" figure uses
-- get_platform_running_balance and is right.
--
-- APPLY ORDER: 060 → 061 → this file → re-apply 005.
-- No literal percent signs inside format() strings.
-- ============================================================

CREATE OR REPLACE FUNCTION public.install_sale_shipping_paid_from(schema_name text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $inst$
DECLARE
  s text := schema_name;
BEGIN
  IF to_regclass(format('%I.money_accounts', s)) IS NULL THEN
    RAISE EXCEPTION 'install_sale_shipping_paid_from(%): money_accounts missing, apply 060 first', s;
  END IF;

  -- ── 1. column ───────────────────────────────────────────────────────
  EXECUTE format('ALTER TABLE %1$I.sales ADD COLUMN IF NOT EXISTS shipping_paid_from_account_id uuid REFERENCES %1$I.money_accounts(id) ON DELETE RESTRICT', s);
  EXECUTE format('CREATE INDEX IF NOT EXISTS idx_sales_shipping_paid_from ON %1$I.sales (shipping_paid_from_account_id) WHERE shipping_paid_from_account_id IS NOT NULL', s);

  -- ── 2. validation ───────────────────────────────────────────────────
  EXECUTE format($q$
    CREATE OR REPLACE FUNCTION %1$I.sales_validate_shipping_paid_from()
    RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = %1$I AS $f$
    DECLARE acct money_accounts; v_changed boolean;
    BEGIN
      v_changed := TG_OP = 'INSERT' OR NEW.shipping_paid_from_account_id IS DISTINCT FROM OLD.shipping_paid_from_account_id;
      -- Setting or clearing it moves money between account balances: Accounts edit, like Paid from.
      -- Server-side callers (no auth.uid) are exempt.
      IF v_changed AND auth.uid() IS NOT NULL AND current_user_access('accounts') < 2
         AND (NEW.shipping_paid_from_account_id IS NOT NULL OR TG_OP = 'UPDATE') THEN
        RAISE EXCEPTION 'MONEY_ACCOUNTS_ACCESS' USING ERRCODE = 'insufficient_privilege';
      END IF;
      IF NEW.shipping_paid_from_account_id IS NULL THEN
        RETURN NEW;
      END IF;
      SELECT * INTO acct FROM money_accounts WHERE id = NEW.shipping_paid_from_account_id;
      -- Leaving it empty already means "paid through the platform".
      IF acct.kind = 'platform' THEN
        RAISE EXCEPTION 'MONEY_SHIPPING_FROM_PLATFORM' USING ERRCODE = 'check_violation';
      END IF;
      IF v_changed AND acct.archived THEN
        RAISE EXCEPTION 'MONEY_ACCOUNT_ARCHIVED' USING ERRCODE = 'check_violation';
      END IF;
      -- Entries before an account's opening date are ignored by its ledger.
      IF acct.opening_date IS NOT NULL AND NEW.date < acct.opening_date THEN
        RAISE EXCEPTION 'MONEY_SHIPPING_BEFORE_OPENING' USING ERRCODE = 'check_violation';
      END IF;
      RETURN NEW;
    END
    $f$$q$, s);
  EXECUTE format('DROP TRIGGER IF EXISTS sales_validate_shipping_paid_from ON %1$I.sales', s);
  EXECUTE format('CREATE TRIGGER sales_validate_shipping_paid_from BEFORE INSERT OR UPDATE OF shipping_paid_from_account_id, date ON %1$I.sales FOR EACH ROW EXECUTE FUNCTION %1$I.sales_validate_shipping_paid_from()', s);

  -- ── 3. Home card running platform balance (060's + shipping rule) ───
  EXECUTE format($q$
    CREATE OR REPLACE FUNCTION %1$I.get_platform_running_balance(p_to date, p_currency text)
    RETURNS TABLE (platform text, earned numeric, expenses numeric, transferred numeric)
    LANGUAGE sql STABLE SET search_path = %1$I AS $f$
      SELECT
        pl.platform,
        coalesce((SELECT sum(s.total_amount + coalesce(s.shipping_charged, 0) - coalesce(s.advertising_fee, 0)
                             - CASE WHEN s.shipping_paid_from_account_id IS NULL THEN coalesce(s.shipping_cost, 0) ELSE 0 END
                             - coalesce(s.platform_fee, 0))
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

  -- ── 4. ledger entries (061's function + shipping rule and branch) ───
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
                                   - CASE WHEN s.shipping_paid_from_account_id IS NULL THEN coalesce(s.shipping_cost, 0) ELSE 0 END
                                   - coalesce(s.platform_fee, 0) AS net) n
        WHERE s.currency = p_currency AND s.status NOT IN ('returned', 'cancelled')
        GROUP BY s.date
        UNION ALL
        SELECT s.date, s.created_at, 'sales', s.id, s.product_name, coalesce(s.buyer_name, 'Direct sale'),
               greatest(n.received, 0), greatest(-n.received, 0), s.description, s.created_by
        FROM a JOIN sales s ON a.kind = 'bank' AND s.paid_into_account_id = a.id
        CROSS JOIN LATERAL (SELECT s.total_amount + coalesce(s.shipping_charged, 0) AS received) n
        WHERE s.currency = p_currency AND s.status NOT IN ('returned', 'cancelled')
        UNION ALL
        -- Shipping paid from this account (062): counts whatever the order's status — the label was bought.
        SELECT s.date, s.created_at, 'shipping', s.id, s.product_name, coalesce(s.shipping_carrier, s.buyer_name),
               greatest(-s.shipping_cost, 0), greatest(s.shipping_cost, 0), NULL::text, s.created_by
        FROM a JOIN sales s ON s.shipping_paid_from_account_id = a.id
        WHERE s.currency = p_currency AND coalesce(s.shipping_cost, 0) <> 0
      )
      SELECT r.* FROM raw r, a
      WHERE a.opening_date IS NULL OR r.entry_date >= a.opening_date
    $f$$q$, s);
  EXECUTE format('REVOKE ALL ON FUNCTION %1$I.money_account_entries(uuid, text) FROM PUBLIC, anon, authenticated', s);

  -- ── 5. ledger RPC (060's + 'shipping' masked like orders) ───────────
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
                                  WHEN 'shipping' THEN v_ord < 1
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
                                 WHEN source = 'shipping' THEN 'Shipping'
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

  -- ── 6. balances RPC (060's; shipping counts as "paid from") ─────────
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
                   sum(x.amount_out - x.amount_in) FILTER (WHERE x.source IN ('expense', 'purchase', 'shipping')) AS pf,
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
  EXECUTE format('REVOKE ALL ON FUNCTION %1$I.get_account_ledger(uuid, text, date, date, int, int) FROM PUBLIC, anon', s);
  EXECUTE format('GRANT EXECUTE ON FUNCTION %1$I.get_account_ledger(uuid, text, date, date, int, int) TO authenticated, service_role', s);
  EXECUTE format('REVOKE ALL ON FUNCTION %1$I.get_account_balances(text) FROM PUBLIC, anon', s);
  EXECUTE format('GRANT EXECUTE ON FUNCTION %1$I.get_account_balances(text) TO authenticated, service_role', s);

  -- ── 7. Re-wrap get_platform_running_balance (step 3 replaced 055's guarded wrapper) ──
  IF to_regprocedure('public.install_section_permissions(text)') IS NOT NULL THEN
    PERFORM public.install_section_permissions(schema_name);
  END IF;
END
$inst$;

COMMENT ON FUNCTION public.install_sale_shipping_paid_from(text) IS
  'Order shipping paid from a bank/card/partner (062): sales.shipping_paid_from_account_id + ledger/balance changes. Idempotent; called by 062 and provision_tenant_schema() after install_sale_paid_into.';
REVOKE ALL ON FUNCTION public.install_sale_shipping_paid_from(text) FROM PUBLIC, anon, authenticated;

SELECT public.run_on_all_tenant_schemas($$
  SELECT public.install_sale_shipping_paid_from('{{schema}}');
$$);
