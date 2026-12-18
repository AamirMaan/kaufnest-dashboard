-- supabase/migrations/063_shipping_paid_from_fixes.sql
-- ============================================================
-- 063 — two fixes on top of 061/062 (review of the 061+062 PR)
--
-- 1. Home eBay/Amazon card, period line. get_sales_overview's
--    platformBalance.shippingFees still summed every order's shipping_cost,
--    so an order whose label was paid from a card (062) lowered the card's
--    period "balance" while the running "still in account" figure
--    (get_platform_running_balance, 062) didn't. by_platform.shipping_fees
--    now skips orders with shipping_paid_from_account_id set. The headline
--    'fees' total (Net Profit) is unchanged: the order still cost that much.
--    Body otherwise identical to 053 (checked live 2026-12-18 on all 6
--    tenants; tenant_amali differs only in whitespace/comments).
--
-- 2. Re-import failures. sales_validate_paid_into (061) and
--    sales_validate_shipping_paid_from (062) fire on UPDATE OF date, and the
--    eBay review/import upsert always SETs date. Their opening-date check ran
--    even when nothing changed, so moving a bank/card's opening date past an
--    old order's date made every later re-import of that order raise — and
--    the batch upsert returned 500 for all orders. The check now runs when
--    the account changes, or when a date change moves an entry the ledger
--    shows to before the opening date — never for a row already before it.
--
-- public.install_shipping_paid_from_fixes(schema) does everything for ONE
-- tenant schema; run on every tenant below and called by
-- provision_tenant_schema() (005) right after install_sale_shipping_paid_from.
-- It REPLACES get_sales_overview (then re-runs install_section_permissions to
-- re-wrap it as __impl behind 055's guard), sales_validate_paid_into and
-- sales_validate_shipping_paid_from. Re-running 053, 061 or 062 alone would
-- drop these fixes, so always run this after them (005 does).
--
-- APPLY ORDER: 060 → 061 → 062 → this file → re-apply 005.
-- No literal percent signs inside format() strings.
-- ============================================================

CREATE OR REPLACE FUNCTION public.install_shipping_paid_from_fixes(schema_name text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $inst$
DECLARE
  s text := schema_name;
BEGIN
  IF (SELECT count(*) FROM information_schema.columns
      WHERE table_schema = s AND table_name = 'sales'
        AND column_name IN ('paid_into_account_id', 'shipping_paid_from_account_id')) < 2 THEN
    RAISE EXCEPTION 'install_shipping_paid_from_fixes(%): sales.paid_into_account_id / shipping_paid_from_account_id missing, apply 061 and 062 first', s;
  END IF;

  -- ── 1. Home card period line (053's body; shipping_fees skips self-paid labels) ──
  EXECUTE format($q$
    CREATE OR REPLACE FUNCTION %1$I.get_sales_overview(p_from date, p_to date, p_currency text)
    RETURNS jsonb
    LANGUAGE sql STABLE
    SET search_path = %1$I
    AS $func$
      WITH filtered AS (
        SELECT *
        FROM sales
        WHERE currency = p_currency
          AND (p_from IS NULL OR date >= p_from)
          AND (p_to IS NULL OR date <= p_to)
      ),
      effective AS (
        SELECT *
        FROM filtered
        WHERE status NOT IN ('returned', 'cancelled')
      ),
      -- shipping_fees: only labels paid through the platform (063); a label
      -- paid from a bank/card/partner (062) never left the platform balance.
      by_platform AS (
        SELECT
          platform,
          sum(total_amount + coalesce(shipping_charged, 0)) AS sales,
          sum(coalesce(advertising_fee, 0)) AS ad_fees,
          sum(CASE WHEN shipping_paid_from_account_id IS NULL THEN coalesce(shipping_cost, 0) ELSE 0 END) AS shipping_fees,
          sum(coalesce(platform_fee, 0)) AS platform_fees,
          count(*) AS cnt
        FROM effective
        GROUP BY platform
      ),
      top_products AS (
        SELECT product_name AS name, sum(total_amount) AS revenue, sum(quantity) AS units
        FROM effective
        GROUP BY product_name
        ORDER BY sum(total_amount) DESC
        LIMIT 5
      ),
      monthly AS (
        SELECT to_char(date, 'YYYY-MM') AS month,
               sum(total_amount + coalesce(shipping_charged, 0)) AS revenue
        FROM effective
        GROUP BY 1
      )
      SELECT jsonb_build_object(
        'orderCount', (SELECT count(*) FROM filtered),
        'effectiveOrderCount', (SELECT count(*) FROM effective),
        'unitsSold', (SELECT coalesce(sum(quantity), 0) FROM effective),
        'revenue', (SELECT coalesce(sum(total_amount + coalesce(shipping_charged, 0)), 0) FROM effective),
        'fees', (SELECT coalesce(sum(coalesce(shipping_cost, 0) + coalesce(advertising_fee, 0) + coalesce(platform_fee, 0)), 0) FROM effective),
        'vatCollected', (SELECT coalesce(sum(vat_amount), 0) FROM effective),
        'revenueByPlatform', (
          SELECT coalesce(jsonb_agg(jsonb_build_object('platform', platform, 'value', sales) ORDER BY sales DESC), '[]'::jsonb)
          FROM by_platform
        ),
        'topProducts', (
          SELECT coalesce(jsonb_agg(jsonb_build_object('name', name, 'revenue', revenue, 'units', units)), '[]'::jsonb)
          FROM top_products
        ),
        'monthlyRevenue', (
          SELECT coalesce(jsonb_agg(jsonb_build_object('month', month, 'revenue', revenue) ORDER BY month), '[]'::jsonb)
          FROM monthly
        ),
        'platformBalance', (
          SELECT coalesce(jsonb_agg(jsonb_build_object(
            'platform', platform, 'sales', sales, 'adFees', ad_fees, 'shippingFees', shipping_fees,
            'platformFees', platform_fees, 'count', cnt
          )), '[]'::jsonb)
          FROM by_platform
          WHERE platform IN ('ebay', 'amazon')
        )
      );
    $func$$q$, s);
  EXECUTE format('GRANT EXECUTE ON FUNCTION %1$I.get_sales_overview(date, date, text) TO authenticated', s);

  -- ── 2a. Paid into (061's validator; opening-date check only on a change) ──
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
      -- Entries before a bank's opening date are ignored by its ledger (063): checked when the
      -- bank changes, or when a date change would move an entry the ledger shows to before
      -- the opening date. A row already before it (opening date moved later) re-saves fine,
      -- so an eBay re-import of it can't fail the batch.
      IF acct.opening_date IS NOT NULL AND NEW.date < acct.opening_date
         AND (v_changed OR (NEW.date IS DISTINCT FROM OLD.date AND OLD.date >= acct.opening_date)) THEN
        RAISE EXCEPTION 'MONEY_SALE_BEFORE_OPENING' USING ERRCODE = 'check_violation';
      END IF;
      RETURN NEW;
    END
    $f$$q$, s);

  -- ── 2b. Shipping paid from (062's validator; same change) ───────────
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
      -- Entries before an account's opening date are ignored by its ledger: same rule as Paid into (063).
      IF acct.opening_date IS NOT NULL AND NEW.date < acct.opening_date
         AND (v_changed OR (NEW.date IS DISTINCT FROM OLD.date AND OLD.date >= acct.opening_date)) THEN
        RAISE EXCEPTION 'MONEY_SHIPPING_BEFORE_OPENING' USING ERRCODE = 'check_violation';
      END IF;
      RETURN NEW;
    END
    $f$$q$, s);

  -- ── 3. Re-wrap get_sales_overview (step 1 replaced 055's guarded wrapper) ──
  IF to_regprocedure('public.install_section_permissions(text)') IS NOT NULL THEN
    PERFORM public.install_section_permissions(schema_name);
  END IF;
END
$inst$;

COMMENT ON FUNCTION public.install_shipping_paid_from_fixes(text) IS
  'Fixes on 061/062 (063): Home card period shippingFees skip self-paid labels; Paid into / Shipping paid from opening-date checks only on a change. Idempotent; called by 063 and provision_tenant_schema() after install_sale_shipping_paid_from.';
REVOKE ALL ON FUNCTION public.install_shipping_paid_from_fixes(text) FROM PUBLIC, anon, authenticated;

SELECT public.run_on_all_tenant_schemas($$
  SELECT public.install_shipping_paid_from_fixes('{{schema}}');
$$);
