-- ============================================================
-- Tenant schema provisioning (Project B — Data Plane)
--
-- Status: ✅ Applied to Project B. tenant_kaufnest itself is already
-- provisioned (see 006_bootstrap_tenant_kaufnest.sql) — running this file did
-- NOT touch it. This file (re)defines public.set_user_tenant and
-- public.provision_tenant_schema, the two functions Phase 4's dynamic
-- provisioning (src/app/api/admin/provision-tenant/route.ts) calls for every
-- NEW tenant. Re-running it (e.g. after editing the function bodies below) is
-- safe — see the idempotency note further down — and
-- provision_tenant_schema(schema_name) itself can also be safely retried for
-- the same schema_name after a partial failure.
--
-- This is the CANONICAL definition of a tenant schema (tenant_<slug>).
-- It replaces the old 003_saas_functions.sql, supabase/tenant-schema-template.sql,
-- the table/RLS/trigger/index definitions from 004_phase2_tenant_kaufnest.sql,
-- the grants from 005_grant_tenant_kaufnest_privileges.sql, and the
-- tenant_kaufnest portion of the old 007_add_order_status.sql (status/restock
-- columns + return-aware stock trigger are now part of the table/trigger
-- definitions below from the start — no separate ALTER step needed for new
-- tenants).
--
-- Any future change to sales/purchases/expenses/products/etc. that should
-- apply to ALL tenants (existing and future) must be made here. See
-- supabase/SKILL.md for the "3 places" rule covering public (if still live)
-- + this function + 006_bootstrap_tenant_kaufnest.sql's data migration.
--
-- Idempotency: CREATE TABLE/INDEX use IF NOT EXISTS, functions use
-- CREATE OR REPLACE, and triggers use CREATE OR REPLACE TRIGGER (PG14+) — so
-- re-running this file is safe. provision_tenant_schema() itself is also
-- safely re-runnable for the same schema_name: section 5 drops any existing
-- policies on that schema (via pg_policies) before recreating them, since
-- CREATE POLICY has no IF NOT EXISTS/OR REPLACE — without this, retrying
-- after a partial failure (e.g. the provisioning API errored at the
-- invite/exposed-schema step) hits "policy ... already exists".
--
-- set_tenant_search_path (from the old 003_saas_functions.sql) has been
-- removed — it was unused by app code (src/lib/supabase/server.ts uses the
-- `db: { schema }` client option instead, see src/lib/supabase/SKILL.md).
-- ============================================================

create extension if not exists pgcrypto;

-- ─── set_user_tenant ────────────────────────────────────────
-- Writes tenant_schema into a user's app_metadata (used by provisioning and
-- by 006_bootstrap_tenant_kaufnest.sql to stamp existing users).
CREATE OR REPLACE FUNCTION public.set_user_tenant(
  user_id uuid,
  schema_name text
) RETURNS void AS $$
BEGIN
  UPDATE auth.users
  SET raw_app_meta_data = raw_app_meta_data || jsonb_build_object('tenant_schema', schema_name)
  WHERE id = user_id;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

-- ─── provision_tenant_schema ────────────────────────────────
-- Called by /api/admin/provision-tenant (RPC: provision_tenant_schema(schema_name)).
-- Creates a complete tenant_<slug> schema: tables, triggers, RLS, indexes, grants.
CREATE OR REPLACE FUNCTION public.provision_tenant_schema(schema_name text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  tbl text;
  pol record;
BEGIN
  IF schema_name NOT LIKE 'tenant_%' THEN
    RAISE EXCEPTION 'Invalid schema name: %', schema_name;
  END IF;

  EXECUTE format('CREATE SCHEMA IF NOT EXISTS %I', schema_name);

  -- ── 1. Tables (order matters for FK constraints) ──────────

  EXECUTE format($sql$
    CREATE TABLE IF NOT EXISTS %1$I.profiles (
      id         uuid PRIMARY KEY,
      email      text NOT NULL,
      full_name  text NOT NULL DEFAULT '',
      role       text NOT NULL DEFAULT 'accountant'
                   CHECK (role IN ('super_admin', 'admin', 'accountant')),
      permission_overrides jsonb NOT NULL DEFAULT '[]'::jsonb,
      status     text NOT NULL DEFAULT 'active'
                   CHECK (status IN ('active', 'deactivated')),
      notifications_read_through timestamptz,
      created_at timestamptz NOT NULL DEFAULT now()
    )
  $sql$, schema_name);

  EXECUTE format($sql$
    CREATE TABLE IF NOT EXISTS %1$I.products (
      id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      name              text NOT NULL UNIQUE,
      sku               text,
      current_stock     integer NOT NULL DEFAULT 0,
      reorder_threshold integer,
      created_by        uuid NOT NULL REFERENCES %1$I.profiles(id),
      created_at        timestamptz NOT NULL DEFAULT now(),
      updated_at        timestamptz NOT NULL DEFAULT now()
    )
  $sql$, schema_name);

  EXECUTE format($sql$
    CREATE TABLE IF NOT EXISTS %1$I.expenses (
      id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      title       text NOT NULL,
      amount            numeric(12,2) NOT NULL, -- may be negative: credit notes (032)
      currency    text NOT NULL DEFAULT 'EUR',
      category    text NOT NULL,
      vendor      text,
      date        date NOT NULL,
      description text,
      created_by  uuid NOT NULL REFERENCES %1$I.profiles(id),
      created_at  timestamptz NOT NULL DEFAULT now(),
      updated_at  timestamptz NOT NULL DEFAULT now(),
      vat_rate          numeric(5,2),
      vat_amount        numeric(12,2),
      vendor_vat_number text,
      invoice_number    text,
      -- Currency conversion at import time — see 045_currency_conversion.sql.
      original_currency      text,
      original_total_amount  numeric(12,2),
      fx_rate                numeric(18,8) CHECK (fx_rate IS NULL OR fx_rate > 0),
      fx_rate_date           date,
      -- Image receipts — see 046_expense_receipts.sql.
      receipts                jsonb NOT NULL DEFAULT '[]'::jsonb
    )
  $sql$, schema_name);

  EXECUTE format($sql$
    CREATE TABLE IF NOT EXISTS %1$I.sales (
      id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      platform     text NOT NULL,
      product_name text NOT NULL,
      product_id   uuid REFERENCES %1$I.products(id) ON DELETE SET NULL,
      quantity     integer NOT NULL CHECK (quantity > 0),
      unit_price   numeric(12,2) NOT NULL CHECK (unit_price >= 0),
      total_amount numeric(12,2) NOT NULL,
      currency     text NOT NULL DEFAULT 'EUR',
      date         date NOT NULL,
      description  text,
      created_by   uuid NOT NULL REFERENCES %1$I.profiles(id),
      created_at   timestamptz NOT NULL DEFAULT now(),
      updated_at   timestamptz NOT NULL DEFAULT now(),
      vat_rate     numeric(5,2),
      vat_amount   numeric(12,2),
      refunded_amount   numeric(12,2) CHECK (refunded_amount >= 0),
      -- Currency conversion at import time — see 045_currency_conversion.sql.
      original_currency      text,
      original_total_amount  numeric(12,2),
      fx_rate                numeric(18,8) CHECK (fx_rate IS NULL OR fx_rate > 0),
      fx_rate_date           date,
      status       text NOT NULL DEFAULT 'pending',
      restock      boolean NOT NULL DEFAULT false,
      external_order_id text,
      -- Regional storefront (amazon.de …) — see 052_sales_marketplace.sql.
      marketplace text,
      -- Fee columns — see 010_order_fees.sql / 035_sales_platform_fee.sql.
      -- Baked into this CREATE TABLE now (previously missing here despite
      -- being live on every tenant since 027_reconcile_tenant_drift.sql —
      -- a newly-provisioned tenant would have silently lacked all four
      -- until this fix).
      shipping_cost    numeric(12,2) CHECK (shipping_cost    >= 0),
      shipping_charged numeric(12,2) CHECK (shipping_charged >= 0),
      advertising_fee  numeric(12,2) CHECK (advertising_fee  >= 0),
      platform_fee     numeric(12,2) CHECK (platform_fee     >= 0),
      -- Buyer shipping address — see 041_sales_shipping_address.sql.
      buyer_name             text,
      shipping_address_line1 text,
      shipping_address_line2 text,
      shipping_city          text,
      shipping_state         text,
      shipping_postal_code   text,
      shipping_country       text,
      buyer_phone            text,
      buyer_email            text,
      -- eBay order status push-back — see 040_sales_ebay_fulfillment.sql.
      tracking_number     text,
      shipping_carrier    text,
      ebay_fulfillment_id text,
      ebay_sync_error     text,
      ebay_synced_at      timestamptz
    )
  $sql$, schema_name);

  EXECUTE format($sql$
    CREATE TABLE IF NOT EXISTS %1$I.purchases (
      id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      product_name text NOT NULL,
      product_id   uuid REFERENCES %1$I.products(id) ON DELETE SET NULL,
      quantity     integer NOT NULL CHECK (quantity > 0),
      unit_price   numeric(12,2) NOT NULL CHECK (unit_price >= 0),
      total_amount numeric(12,2) NOT NULL,
      currency     text NOT NULL DEFAULT 'EUR',
      vendor       text,
      date         date NOT NULL,
      description  text,
      created_by   uuid NOT NULL REFERENCES %1$I.profiles(id),
      created_at   timestamptz NOT NULL DEFAULT now(),
      updated_at   timestamptz NOT NULL DEFAULT now(),
      vat_rate     numeric(5,2),
      vat_amount   numeric(12,2),
      -- Currency conversion at import time — see 045_currency_conversion.sql.
      original_currency      text,
      original_total_amount  numeric(12,2),
      fx_rate                numeric(18,8) CHECK (fx_rate IS NULL OR fx_rate > 0),
      fx_rate_date           date
    )
  $sql$, schema_name);

  EXECUTE format(
    'ALTER TABLE %1$I.purchases ADD COLUMN IF NOT EXISTS sale_id uuid REFERENCES %1$I.sales(id) ON DELETE SET NULL',
    schema_name
  );
  EXECUTE format(
    'CREATE INDEX IF NOT EXISTS idx_purchases_sale_id ON %1$I.purchases (sale_id)',
    schema_name
  );
  EXECUTE format(
    'CREATE UNIQUE INDEX IF NOT EXISTS idx_purchases_sale_id_unique ON %1$I.purchases (sale_id) WHERE sale_id IS NOT NULL',
    schema_name
  );

  -- NOTE: user_id is nullable here to match audit_logs' `on delete set null`
  -- pattern used elsewhere (a deleted user shouldn't break their audit trail).
  EXECUTE format($sql$
    CREATE TABLE IF NOT EXISTS %1$I.audit_logs (
      id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id     uuid,
      user_email  text,
      action      text NOT NULL,
      entity_type text NOT NULL,
      entity_id   uuid,
      metadata    jsonb,
      created_at  timestamptz NOT NULL DEFAULT now()
    )
  $sql$, schema_name);

  -- notifications: one row per EVENT, not per user. Visibility is a property
  -- of the row and is resolved per-reader by RLS (see section 5) — the
  -- client needs no permission logic at all. Rows are written ONLY by the
  -- SECURITY DEFINER triggers added near the end of this function; there is
  -- deliberately no insert/update/delete grant/policy for authenticated/anon
  -- (see the explicit REVOKE after section 7).
  EXECUTE format($sql$
    CREATE TABLE IF NOT EXISTS %1$I.notifications (
      id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      type                text NOT NULL,
      category            text NOT NULL,
      entity_type         text,
      entity_id           uuid,
      title               text NOT NULL,
      body                text,
      link                text,
      payload             jsonb,
      actor_id            uuid,
      visible_to_roles    text[] NOT NULL,
      required_permission text,
      created_at          timestamptz NOT NULL DEFAULT now()
    )
  $sql$, schema_name);

  EXECUTE format($sql$
    CREATE TABLE IF NOT EXISTS %1$I.notification_reads (
      notification_id uuid NOT NULL REFERENCES %1$I.notifications(id) ON DELETE CASCADE,
      user_id         uuid NOT NULL REFERENCES %1$I.profiles(id)      ON DELETE CASCADE,
      read_at         timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (notification_id, user_id)
    )
  $sql$, schema_name);

  EXECUTE format($sql$
    CREATE TABLE IF NOT EXISTS %1$I.company_profile (
      id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      name           text NOT NULL,
      logo_url       text,
      vat_number     text,
      tax_id         text,
      address        text,
      ship_from_street1     text,
      ship_from_street2     text,
      ship_from_city        text,
      ship_from_state       text,
      ship_from_postal_code text,
      ship_from_country     text,
      phone          text,
      email          text,
      currency       text NOT NULL DEFAULT 'EUR',
      timezone       text NOT NULL DEFAULT 'UTC',
      vat_rate       numeric NOT NULL DEFAULT 19,
      bank_name      text,
      iban           text,
      bic            text,
      invoice_prefix text NOT NULL DEFAULT 'INV-',
      payment_terms  text NOT NULL DEFAULT '30 days',
      footer_notes   text,
      updated_at     timestamptz NOT NULL DEFAULT now()
    )
  $sql$, schema_name);

  -- platform_connections: one row per connected seller account (multiple per
  -- platform since 056) holding OAuth tokens. Tokens are sensitive —
  -- see section 5 below, RLS restricts ALL operations (incl. SELECT) to
  -- admin/super_admin, unlike company_profile which allows SELECT for any
  -- tenant member.
  EXECUTE format($sql$
    CREATE TABLE IF NOT EXISTS %1$I.platform_connections (
      id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      platform             text NOT NULL CHECK (platform IN ('ebay', 'amazon')),
      status               text NOT NULL DEFAULT 'disconnected'
                             CHECK (status IN ('connected', 'disconnected', 'error')),
      access_token         text,
      refresh_token        text,
      token_expires_at     timestamptz,
      external_account_id  text,
      marketplace_id       text,
      last_synced_at       timestamptz,
      last_sync_status     text,
      last_sync_error      text,
      connected_by         uuid REFERENCES %1$I.profiles(id),
      display_name         text,
      external_username    text,
      is_active            boolean NOT NULL DEFAULT true,
      created_at           timestamptz NOT NULL DEFAULT now(),
      updated_at           timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT platform_connections_platform_account_key UNIQUE (platform, external_account_id)
    )
  $sql$, schema_name);

  EXECUTE format($sql$
    CREATE TABLE IF NOT EXISTS %1$I.platform_payouts (
      id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      platform     TEXT NOT NULL CHECK (platform IN ('ebay', 'amazon')),
      amount       NUMERIC(12, 2) NOT NULL CHECK (amount > 0),
      currency     TEXT NOT NULL DEFAULT 'EUR' CHECK (currency IN ('EUR', 'USD', 'GBP')),
      date         DATE NOT NULL,
      notes        TEXT,
      created_by   UUID REFERENCES %1$I.profiles(id) ON DELETE SET NULL,
      created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  $sql$, schema_name);

  EXECUTE format($sql$
    CREATE TABLE IF NOT EXISTS %1$I.ebay_listing_drafts (
      id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      source_type            text NOT NULL CHECK (source_type IN ('inventory', 'dropship')),
      product_id             uuid REFERENCES %1$I.products(id),
      source_url             text,
      source_platform        text,
      title                  text NOT NULL,
      description            text,
      price                  numeric(12,2) NOT NULL CHECK (price >= 0),
      currency               text NOT NULL DEFAULT 'EUR',
      quantity               integer NOT NULL DEFAULT 1 CHECK (quantity >= 1),
      condition              text NOT NULL CHECK (condition IN ('new', 'used', 'refurbished')),
      category_id            text,
      category_name          text,
      image_urls             text[] NOT NULL DEFAULT '{}',
      aspects                jsonb NOT NULL DEFAULT '{}'::jsonb,
      origin                 text NOT NULL DEFAULT 'app' CHECK (origin IN ('app', 'ebay_import')),
      fulfillment_policy_id  text,
      payment_policy_id      text,
      return_policy_id       text,
      merchant_location_key  text,
      ebay_sku               text,
      status                 text NOT NULL DEFAULT 'draft'
                               CHECK (status IN ('draft', 'publishing', 'published', 'failed', 'inactive')),
      ebay_offer_id          text,
      ebay_listing_id        text,
      publish_error          text,
      vat_percentage         numeric(5,2) CHECK (vat_percentage IS NULL OR (vat_percentage >= 0 AND vat_percentage <= 100)),
      best_offer_enabled     boolean NOT NULL DEFAULT false,
      best_offer_auto_accept numeric(12,2) CHECK (best_offer_auto_accept IS NULL OR best_offer_auto_accept > 0),
      best_offer_auto_decline numeric(12,2) CHECK (best_offer_auto_decline IS NULL OR best_offer_auto_decline > 0),
      multibuy_2_pct         smallint CHECK (multibuy_2_pct IS NULL OR multibuy_2_pct BETWEEN 1 AND 80),
      multibuy_3_pct         smallint CHECK (multibuy_3_pct IS NULL OR multibuy_3_pct BETWEEN 1 AND 80),
      multibuy_4_pct         smallint CHECK (multibuy_4_pct IS NULL OR multibuy_4_pct BETWEEN 1 AND 80),
      ad_rate                numeric(4,1) CHECK (ad_rate IS NULL OR ad_rate BETWEEN 2 AND 100),
      ad_campaign_id         text,
      ebay_ad_id             text,
      ebay_promotion_id      text,
      marketing_error        text,
      created_by             uuid NOT NULL REFERENCES %1$I.profiles(id),
      created_at             timestamptz NOT NULL DEFAULT now(),
      updated_at             timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT ebay_listing_drafts_best_offer_order CHECK (
        best_offer_auto_accept IS NULL
        OR best_offer_auto_decline IS NULL
        OR best_offer_auto_decline < best_offer_auto_accept
      )
    )
  $sql$, schema_name);

  EXECUTE format($sql$
    CREATE TABLE IF NOT EXISTS %1$I.ebay_messages (
      id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      external_message_id   text,
      item_id                text NOT NULL,
      buyer_username         text NOT NULL,
      direction              text NOT NULL CHECK (direction IN ('inbound', 'outbound')),
      subject                text,
      body                   text NOT NULL,
      question_type          text,
      is_read                boolean NOT NULL DEFAULT false,
      ebay_created_at        timestamptz NOT NULL,
      -- Item title/price/link — see 034_ebay_messages_item_details.sql.
      item_title             text,
      item_price             numeric(12,2),
      item_currency          text,
      item_url               text,
      created_at             timestamptz NOT NULL DEFAULT now(),
      updated_at             timestamptz NOT NULL DEFAULT now()
    )
  $sql$, schema_name);

  -- shipments: one row per purchased EasyPost label. See
  -- 043_shipments.sql for the full rationale (RLS mirrors platform_payouts,
  -- no unique constraint on sale_id, no UPDATE/DELETE policy in v1).
  EXECUTE format($sql$
    CREATE TABLE IF NOT EXISTS %1$I.shipments (
      id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      sale_id              uuid NOT NULL REFERENCES %1$I.sales(id) ON DELETE CASCADE,
      carrier              text NOT NULL,
      service              text NOT NULL,
      tracking_number      text NOT NULL,
      label_url            text NOT NULL,
      label_format         text NOT NULL DEFAULT 'PDF',
      cost                 numeric(10,2),
      cost_currency        text,
      weight_oz            numeric(10,2) NOT NULL,
      easypost_shipment_id text NOT NULL,
      created_by           uuid NOT NULL REFERENCES %1$I.profiles(id),
      created_at           timestamptz NOT NULL DEFAULT now()
    )
  $sql$, schema_name);

  -- ── 2. updated_at triggers (reuse schema-agnostic public.set_updated_at) ──

  EXECUTE format('CREATE OR REPLACE TRIGGER set_expenses_updated_at BEFORE UPDATE ON %1$I.expenses FOR EACH ROW EXECUTE PROCEDURE public.set_updated_at()', schema_name);
  EXECUTE format('CREATE OR REPLACE TRIGGER set_purchases_updated_at BEFORE UPDATE ON %1$I.purchases FOR EACH ROW EXECUTE PROCEDURE public.set_updated_at()', schema_name);
  EXECUTE format('CREATE OR REPLACE TRIGGER set_sales_updated_at BEFORE UPDATE ON %1$I.sales FOR EACH ROW EXECUTE PROCEDURE public.set_updated_at()', schema_name);
  EXECUTE format('CREATE OR REPLACE TRIGGER set_products_updated_at BEFORE UPDATE ON %1$I.products FOR EACH ROW EXECUTE PROCEDURE public.set_updated_at()', schema_name);
  EXECUTE format('CREATE OR REPLACE TRIGGER set_platform_connections_updated_at BEFORE UPDATE ON %1$I.platform_connections FOR EACH ROW EXECUTE PROCEDURE public.set_updated_at()', schema_name);
  EXECUTE format('CREATE OR REPLACE TRIGGER set_ebay_listing_drafts_updated_at BEFORE UPDATE ON %1$I.ebay_listing_drafts FOR EACH ROW EXECUTE PROCEDURE public.set_updated_at()', schema_name);
  EXECUTE format('CREATE OR REPLACE TRIGGER set_ebay_messages_updated_at BEFORE UPDATE ON %1$I.ebay_messages FOR EACH ROW EXECUTE PROCEDURE public.set_updated_at()', schema_name);

  -- ── 3. Tenant-membership + role helper functions ──────────
  -- is_tenant_member(): caller's JWT app_metadata.tenant_schema must equal
  -- this schema. Closes the gap left by provision_tenant_schema's own
  -- 'tenant_%' prefix check — without this, an authenticated user from a
  -- *different* tenant could read this schema's tables via
  -- `db: { schema: schema_name }` directly.

  EXECUTE format($sql$
    CREATE OR REPLACE FUNCTION %1$I.is_tenant_member()
    RETURNS boolean
    LANGUAGE sql STABLE
    AS $func$
      SELECT COALESCE(
        (auth.jwt() -> 'app_metadata' ->> 'tenant_schema') = %1$L,
        false
      );
    $func$;
  $sql$, schema_name);

  EXECUTE format($sql$
    CREATE OR REPLACE FUNCTION %1$I.current_user_role()
    RETURNS text
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path = %1$I
    AS $func$
      SELECT role FROM profiles WHERE id = auth.uid();
    $func$;
  $sql$, schema_name);

  -- current_user_has_override(perm): true when `perm` (a Permission key from
  -- src/lib/utils/permissions.ts) is present in the caller's additive
  -- permission_overrides array. Used by the delete policies below to grant
  -- e.g. delete_sale to a non-admin/super_admin user without changing their
  -- role — see 023_user_permission_overrides.sql.
  EXECUTE format($sql$
    CREATE OR REPLACE FUNCTION %1$I.current_user_has_override(perm text)
    RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path = %1$I
    AS $func$
      SELECT COALESCE(
        (SELECT permission_overrides FROM profiles WHERE id = auth.uid()) ? perm,
        false
      );
    $func$;
  $sql$, schema_name);

  -- Overview aggregation functions — see
  -- 045_overview_aggregation_functions.sql for the full header comment.
  -- Not SECURITY DEFINER: existing RLS _select policies still gate
  -- visibility, same as the client-side .select() queries they replace.
  EXECUTE format($sql$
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
      -- 053: sales includes buyer-paid shipping (same revenue formula as the
      -- headline 'revenue') and platform_fees sums the per-order platform_fee.
      by_platform AS (
        SELECT
          platform,
          sum(total_amount + coalesce(shipping_charged, 0)) AS sales,
          sum(coalesce(advertising_fee, 0)) AS ad_fees,
          sum(coalesce(shipping_cost, 0)) AS shipping_fees,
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
    $func$;
  $sql$, schema_name);

  EXECUTE format('GRANT EXECUTE ON FUNCTION %1$I.get_sales_overview(date, date, text) TO authenticated', schema_name);

  EXECUTE format($sql$
    CREATE OR REPLACE FUNCTION %1$I.get_expenses_overview(p_from date, p_to date, p_currency text)
    RETURNS jsonb
    LANGUAGE sql STABLE
    SET search_path = %1$I
    AS $func$
      WITH filtered AS (
        SELECT *
        FROM expenses
        WHERE currency = p_currency
          AND (p_from IS NULL OR date >= p_from)
          AND (p_to IS NULL OR date <= p_to)
      ),
      by_category AS (
        SELECT category, sum(amount) AS amount
        FROM filtered
        GROUP BY category
      ),
      monthly AS (
        SELECT to_char(date, 'YYYY-MM') AS month, sum(amount) AS amount
        FROM filtered
        GROUP BY 1
      ),
      platform_sub AS (
        SELECT 'ebay' AS platform, coalesce(sum(amount), 0) AS amount
        FROM filtered
        -- Doubled percent signs: this body is a format() string, which
        -- reads a single one as a type specifier and fails at provisioning.
        WHERE vendor ILIKE '%%ebay%%' OR title ILIKE '%%ebay%%'
        UNION ALL
        SELECT 'amazon' AS platform, coalesce(sum(amount), 0) AS amount
        FROM filtered
        WHERE vendor ILIKE '%%amazon%%' OR title ILIKE '%%amazon%%'
      )
      SELECT jsonb_build_object(
        'total', (SELECT coalesce(sum(amount), 0) FROM filtered),
        'vatPaid', (SELECT coalesce(sum(vat_amount), 0) FROM filtered),
        'byCategory', (
          SELECT coalesce(jsonb_agg(jsonb_build_object('category', category, 'amount', amount) ORDER BY amount DESC), '[]'::jsonb)
          FROM by_category
        ),
        'monthlyExpenses', (
          SELECT coalesce(jsonb_agg(jsonb_build_object('month', month, 'amount', amount) ORDER BY month), '[]'::jsonb)
          FROM monthly
        ),
        'platformSubtotal', (
          SELECT coalesce(jsonb_agg(jsonb_build_object('platform', platform, 'amount', amount)), '[]'::jsonb)
          FROM platform_sub
        )
      );
    $func$;
  $sql$, schema_name);

  EXECUTE format('GRANT EXECUTE ON FUNCTION %1$I.get_expenses_overview(date, date, text) TO authenticated', schema_name);

  EXECUTE format($sql$
    CREATE OR REPLACE FUNCTION %1$I.get_purchases_overview(p_from date, p_to date, p_currency text)
    RETURNS jsonb
    LANGUAGE sql STABLE
    SET search_path = %1$I
    AS $func$
      WITH filtered AS (
        SELECT *
        FROM purchases
        WHERE currency = p_currency
          AND (p_from IS NULL OR date >= p_from)
          AND (p_to IS NULL OR date <= p_to)
      ),
      monthly AS (
        SELECT to_char(date, 'YYYY-MM') AS month, sum(total_amount) AS amount
        FROM filtered
        GROUP BY 1
      )
      SELECT jsonb_build_object(
        'total', (SELECT coalesce(sum(total_amount), 0) FROM filtered),
        'vatPaid', (SELECT coalesce(sum(vat_amount), 0) FROM filtered),
        'monthlyPurchases', (
          SELECT coalesce(jsonb_agg(jsonb_build_object('month', month, 'amount', amount) ORDER BY month), '[]'::jsonb)
          FROM monthly
        )
      );
    $func$;
  $sql$, schema_name);

  EXECUTE format('GRANT EXECUTE ON FUNCTION %1$I.get_purchases_overview(date, date, text) TO authenticated', schema_name);

  EXECUTE format($sql$
    CREATE OR REPLACE FUNCTION %1$I.get_payouts_overview(p_from date, p_to date, p_currency text)
    RETURNS jsonb
    LANGUAGE sql STABLE
    SET search_path = %1$I
    AS $func$
      WITH filtered AS (
        SELECT *
        FROM platform_payouts
        WHERE currency = p_currency
          AND (p_from IS NULL OR date >= p_from)
          AND (p_to IS NULL OR date <= p_to)
      ),
      by_platform AS (
        SELECT platform, sum(amount) AS amount
        FROM filtered
        GROUP BY platform
      )
      SELECT jsonb_build_object(
        'transferred', (
          SELECT coalesce(jsonb_agg(jsonb_build_object('platform', platform, 'amount', amount)), '[]'::jsonb)
          FROM by_platform
        )
      );
    $func$;
  $sql$, schema_name);

  EXECUTE format('GRANT EXECUTE ON FUNCTION %1$I.get_payouts_overview(date, date, text) TO authenticated', schema_name);

  -- ── 4. Stock-sync triggers ─────────────────────────────────
  -- Same INSERT/UPDATE/DELETE-aware logic as the public schema
  -- (002_inventory_and_vat.sql / 003_add_order_status.sql): each function
  -- reverses the OLD row's stock effect and applies the NEW row's effect,
  -- handling inserts, quantity edits, re-linking to a different product, and
  -- deletes in a single code path. Sales already account for the
  -- returned+restock case from the start (delta = 0 when
  -- status = 'returned' AND restock, else -quantity).

  EXECUTE format($sql$
    CREATE OR REPLACE FUNCTION %1$I.apply_purchase_stock_change()
    RETURNS trigger
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = %1$I
    AS $func$
    BEGIN
      IF (TG_OP = 'INSERT') THEN
        IF NEW.product_id IS NOT NULL THEN
          UPDATE products SET current_stock = current_stock + NEW.quantity
            WHERE id = NEW.product_id;
        END IF;
        RETURN NEW;
      ELSIF (TG_OP = 'UPDATE') THEN
        IF OLD.product_id IS NOT NULL THEN
          UPDATE products SET current_stock = current_stock - OLD.quantity
            WHERE id = OLD.product_id;
        END IF;
        IF NEW.product_id IS NOT NULL THEN
          UPDATE products SET current_stock = current_stock + NEW.quantity
            WHERE id = NEW.product_id;
        END IF;
        RETURN NEW;
      ELSIF (TG_OP = 'DELETE') THEN
        IF OLD.product_id IS NOT NULL THEN
          UPDATE products SET current_stock = current_stock - OLD.quantity
            WHERE id = OLD.product_id;
        END IF;
        RETURN OLD;
      END IF;
      RETURN NULL;
    END;
    $func$;
  $sql$, schema_name);

  EXECUTE format($sql$
    CREATE OR REPLACE FUNCTION %1$I.apply_sale_stock_change()
    RETURNS trigger
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = %1$I
    AS $func$
    DECLARE
      old_delta integer;
      new_delta integer;
    BEGIN
      IF (TG_OP = 'INSERT') THEN
        IF NEW.product_id IS NOT NULL THEN
          new_delta := CASE WHEN NEW.status = 'returned' AND NEW.restock THEN 0 ELSE -NEW.quantity END;
          UPDATE products SET current_stock = current_stock + new_delta
            WHERE id = NEW.product_id;
        END IF;
        RETURN NEW;
      ELSIF (TG_OP = 'UPDATE') THEN
        IF OLD.product_id IS NOT NULL THEN
          old_delta := CASE WHEN OLD.status = 'returned' AND OLD.restock THEN 0 ELSE -OLD.quantity END;
          UPDATE products SET current_stock = current_stock - old_delta
            WHERE id = OLD.product_id;
        END IF;
        IF NEW.product_id IS NOT NULL THEN
          new_delta := CASE WHEN NEW.status = 'returned' AND NEW.restock THEN 0 ELSE -NEW.quantity END;
          UPDATE products SET current_stock = current_stock + new_delta
            WHERE id = NEW.product_id;
        END IF;
        RETURN NEW;
      ELSIF (TG_OP = 'DELETE') THEN
        IF OLD.product_id IS NOT NULL THEN
          old_delta := CASE WHEN OLD.status = 'returned' AND OLD.restock THEN 0 ELSE -OLD.quantity END;
          UPDATE products SET current_stock = current_stock - old_delta
            WHERE id = OLD.product_id;
        END IF;
        RETURN OLD;
      END IF;
      RETURN NULL;
    END;
    $func$;
  $sql$, schema_name);

  EXECUTE format('CREATE OR REPLACE TRIGGER purchases_stock_change AFTER INSERT OR UPDATE OR DELETE ON %1$I.purchases FOR EACH ROW EXECUTE PROCEDURE %1$I.apply_purchase_stock_change()', schema_name);
  EXECUTE format('CREATE OR REPLACE TRIGGER sales_stock_change AFTER INSERT OR UPDATE OR DELETE ON %1$I.sales FOR EACH ROW EXECUTE PROCEDURE %1$I.apply_sale_stock_change()', schema_name);

  -- ── 5. Row-Level Security ──────────────────────────────────

  FOREACH tbl IN ARRAY ARRAY['profiles', 'expenses', 'purchases', 'sales', 'products', 'audit_logs', 'company_profile', 'platform_connections', 'platform_payouts', 'ebay_listing_drafts', 'ebay_messages', 'notifications', 'notification_reads', 'shipments']
  LOOP
    EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', schema_name, tbl);
  END LOOP;

  -- Drop any policies left over from a previous failed/partial provisioning
  -- attempt at this schema_name — CREATE POLICY has no IF NOT EXISTS/OR
  -- REPLACE, so without this a retry errors with "policy ... already exists".
  FOR pol IN
    SELECT policyname, tablename FROM pg_policies WHERE schemaname = schema_name
  LOOP
    EXECUTE format('DROP POLICY %I ON %I.%I', pol.policyname, schema_name, pol.tablename);
  END LOOP;

  -- profiles
  EXECUTE format('CREATE POLICY "profiles_select_self" ON %1$I.profiles FOR SELECT USING (%1$I.is_tenant_member() AND id = auth.uid())', schema_name);
  EXECUTE format('CREATE POLICY "profiles_select_admin" ON %1$I.profiles FOR SELECT USING (%1$I.is_tenant_member() AND %1$I.current_user_role() IN (''admin'', ''super_admin''))', schema_name);
  EXECUTE format('CREATE POLICY "profiles_update_self" ON %1$I.profiles FOR UPDATE USING (%1$I.is_tenant_member() AND id = auth.uid()) WITH CHECK (%1$I.is_tenant_member() AND id = auth.uid())', schema_name);
  EXECUTE format('CREATE POLICY "profiles_manage_super_admin" ON %1$I.profiles FOR ALL USING (%1$I.is_tenant_member() AND %1$I.current_user_role() = ''super_admin'')', schema_name);

  -- expenses
  EXECUTE format('CREATE POLICY "expenses_select" ON %1$I.expenses FOR SELECT USING (%1$I.is_tenant_member() AND auth.role() = ''authenticated'')', schema_name);
  EXECUTE format('CREATE POLICY "expenses_insert" ON %1$I.expenses FOR INSERT WITH CHECK (%1$I.is_tenant_member() AND auth.role() = ''authenticated'')', schema_name);
  EXECUTE format('CREATE POLICY "expenses_update" ON %1$I.expenses FOR UPDATE USING (%1$I.is_tenant_member() AND auth.role() = ''authenticated'')', schema_name);
  EXECUTE format('CREATE POLICY "expenses_delete" ON %1$I.expenses FOR DELETE USING (%1$I.is_tenant_member() AND (%1$I.current_user_role() IN (''admin'', ''super_admin'') OR %1$I.current_user_has_override(''delete_expense'')))', schema_name);

  -- purchases
  EXECUTE format('CREATE POLICY "purchases_select" ON %1$I.purchases FOR SELECT USING (%1$I.is_tenant_member() AND auth.role() = ''authenticated'')', schema_name);
  EXECUTE format('CREATE POLICY "purchases_insert" ON %1$I.purchases FOR INSERT WITH CHECK (%1$I.is_tenant_member() AND auth.role() = ''authenticated'')', schema_name);
  EXECUTE format('CREATE POLICY "purchases_update" ON %1$I.purchases FOR UPDATE USING (%1$I.is_tenant_member() AND auth.role() = ''authenticated'')', schema_name);
  EXECUTE format('CREATE POLICY "purchases_delete" ON %1$I.purchases FOR DELETE USING (%1$I.is_tenant_member() AND (%1$I.current_user_role() IN (''admin'', ''super_admin'') OR %1$I.current_user_has_override(''delete_purchase'')))', schema_name);

  -- sales
  EXECUTE format('CREATE POLICY "sales_select" ON %1$I.sales FOR SELECT USING (%1$I.is_tenant_member() AND auth.role() = ''authenticated'')', schema_name);
  EXECUTE format('CREATE POLICY "sales_insert" ON %1$I.sales FOR INSERT WITH CHECK (%1$I.is_tenant_member() AND auth.role() = ''authenticated'')', schema_name);
  EXECUTE format('CREATE POLICY "sales_update" ON %1$I.sales FOR UPDATE USING (%1$I.is_tenant_member() AND auth.role() = ''authenticated'')', schema_name);
  EXECUTE format('CREATE POLICY "sales_delete" ON %1$I.sales FOR DELETE USING (%1$I.is_tenant_member() AND (%1$I.current_user_role() IN (''admin'', ''super_admin'') OR %1$I.current_user_has_override(''delete_sale'')))', schema_name);

  -- products
  EXECUTE format('CREATE POLICY "products_select" ON %1$I.products FOR SELECT USING (%1$I.is_tenant_member() AND auth.role() = ''authenticated'')', schema_name);
  EXECUTE format('CREATE POLICY "products_insert" ON %1$I.products FOR INSERT WITH CHECK (%1$I.is_tenant_member() AND auth.role() = ''authenticated'')', schema_name);
  EXECUTE format('CREATE POLICY "products_update" ON %1$I.products FOR UPDATE USING (%1$I.is_tenant_member() AND auth.role() = ''authenticated'')', schema_name);
  EXECUTE format('CREATE POLICY "products_delete" ON %1$I.products FOR DELETE USING (%1$I.is_tenant_member() AND %1$I.current_user_role() IN (''admin'', ''super_admin''))', schema_name);

  -- audit_logs
  EXECUTE format('CREATE POLICY "audit_logs_select" ON %1$I.audit_logs FOR SELECT USING (%1$I.is_tenant_member() AND %1$I.current_user_role() IN (''admin'', ''super_admin''))', schema_name);
  EXECUTE format('CREATE POLICY "audit_logs_insert" ON %1$I.audit_logs FOR INSERT WITH CHECK (%1$I.is_tenant_member() AND auth.role() = ''authenticated'')', schema_name);

  -- company_profile
  EXECUTE format('CREATE POLICY "company_profile_select" ON %1$I.company_profile FOR SELECT USING (%1$I.is_tenant_member() AND auth.role() = ''authenticated'')', schema_name);
  EXECUTE format('CREATE POLICY "company_profile_update" ON %1$I.company_profile FOR UPDATE USING (%1$I.is_tenant_member() AND %1$I.current_user_role() IN (''admin'', ''super_admin''))', schema_name);
  EXECUTE format('CREATE POLICY "company_profile_insert" ON %1$I.company_profile FOR INSERT WITH CHECK (%1$I.is_tenant_member() AND %1$I.current_user_role() IN (''admin'', ''super_admin''))', schema_name);

  -- platform_connections — contains OAuth tokens, admin/super_admin only for
  -- every operation including SELECT.
  EXECUTE format('CREATE POLICY "platform_connections_all_admin" ON %1$I.platform_connections FOR ALL USING (%1$I.is_tenant_member() AND %1$I.current_user_role() IN (''admin'', ''super_admin'')) WITH CHECK (%1$I.is_tenant_member() AND %1$I.current_user_role() IN (''admin'', ''super_admin''))', schema_name);

  -- platform_payouts — all authenticated tenant members can read; write restricted to admin/super_admin
  EXECUTE format('CREATE POLICY "platform_payouts_select" ON %1$I.platform_payouts FOR SELECT USING (%1$I.is_tenant_member() AND auth.role() = ''authenticated'')', schema_name);
  EXECUTE format('CREATE POLICY "platform_payouts_insert" ON %1$I.platform_payouts FOR INSERT WITH CHECK (%1$I.is_tenant_member() AND %1$I.current_user_role() IN (''admin'', ''super_admin''))', schema_name);
  EXECUTE format('CREATE POLICY "platform_payouts_delete" ON %1$I.platform_payouts FOR DELETE USING (%1$I.is_tenant_member() AND %1$I.current_user_role() IN (''admin'', ''super_admin''))', schema_name);

  -- ebay_listing_drafts — admin/super_admin only, all operations (mirrors platform_connections)
  EXECUTE format('CREATE POLICY "ebay_listing_drafts_all_admin" ON %1$I.ebay_listing_drafts FOR ALL USING (%1$I.is_tenant_member() AND %1$I.current_user_role() IN (''admin'', ''super_admin'')) WITH CHECK (%1$I.is_tenant_member() AND %1$I.current_user_role() IN (''admin'', ''super_admin''))', schema_name);

  -- ebay_messages — admin/super_admin, or a user granted the manage_messages
  -- override (030 — without this branch, a user granted the override can see
  -- the message.received notification (029) but not the row it points to).
  EXECUTE format('CREATE POLICY "ebay_messages_all_admin" ON %1$I.ebay_messages FOR ALL USING (%1$I.is_tenant_member() AND (%1$I.current_user_role() IN (''admin'', ''super_admin'') OR %1$I.current_user_has_override(''manage_messages''))) WITH CHECK (%1$I.is_tenant_member() AND (%1$I.current_user_role() IN (''admin'', ''super_admin'') OR %1$I.current_user_has_override(''manage_messages'')))', schema_name);

  -- shipments — mirrors platform_payouts: every tenant member can read (a
  -- tracking number/cost is order info, not a secret), write restricted to
  -- admin/super_admin, OR a user granted the manage_integrations override
  -- (same OR-shape as ebay_messages_all_admin above; added 2026-09-06 so
  -- this matches requireIntegrationAdmin()'s hasPermission() check and the
  -- "Generate Shipping Label" UI gate exactly — an override-holder could
  -- otherwise have a real EasyPost purchase succeed and then be rejected
  -- here). No UPDATE/DELETE policy — v1 has no edit/void/refund flow.
  EXECUTE format('CREATE POLICY "shipments_select" ON %1$I.shipments FOR SELECT USING (%1$I.is_tenant_member() AND auth.role() = ''authenticated'')', schema_name);
  EXECUTE format('CREATE POLICY "shipments_insert" ON %1$I.shipments FOR INSERT WITH CHECK (%1$I.is_tenant_member() AND (%1$I.current_user_role() IN (''admin'', ''super_admin'') OR %1$I.current_user_has_override(''manage_integrations'')))', schema_name);

  -- notifications — read-only: tenant members see rows their role allows,
  -- plus rows unlocked by an additive per-user permission override. There is
  -- deliberately no insert/update/delete policy — only the SECURITY DEFINER
  -- triggers write here.
  EXECUTE format('CREATE POLICY "notifications_select" ON %1$I.notifications FOR SELECT USING (%1$I.is_tenant_member() AND (%1$I.current_user_role() = ANY(visible_to_roles) OR (required_permission IS NOT NULL AND %1$I.current_user_has_override(required_permission))))', schema_name);

  -- notification_reads — each user manages only their own read receipts.
  EXECUTE format('CREATE POLICY "notification_reads_select" ON %1$I.notification_reads FOR SELECT USING (%1$I.is_tenant_member() AND user_id = auth.uid())', schema_name);
  EXECUTE format('CREATE POLICY "notification_reads_insert" ON %1$I.notification_reads FOR INSERT WITH CHECK (%1$I.is_tenant_member() AND user_id = auth.uid())', schema_name);
  EXECUTE format('CREATE POLICY "notification_reads_delete" ON %1$I.notification_reads FOR DELETE USING (%1$I.is_tenant_member() AND user_id = auth.uid())', schema_name);

  -- ── 6. Indexes ──────────────────────────────────────────────
  -- Same set as public (see 002_inventory_and_vat.sql, 003_add_order_status.sql,
  -- 004_performance_indexes.sql) — every tenant gets the growth-oriented
  -- created_by/category/vendor/(date,status)/(date,category) indexes from
  -- the start. Index names only need to be unique within their own schema,
  -- so no per-tenant prefix is needed.

  EXECUTE format('CREATE INDEX IF NOT EXISTS idx_expenses_date ON %1$I.expenses (date DESC)', schema_name);
  EXECUTE format('CREATE INDEX IF NOT EXISTS idx_expenses_created_by ON %1$I.expenses (created_by)', schema_name);
  EXECUTE format('CREATE INDEX IF NOT EXISTS idx_expenses_category ON %1$I.expenses (category)', schema_name);
  EXECUTE format('CREATE INDEX IF NOT EXISTS idx_expenses_date_category ON %1$I.expenses (date DESC, category)', schema_name);

  EXECUTE format('CREATE INDEX IF NOT EXISTS idx_purchases_date ON %1$I.purchases (date DESC)', schema_name);
  EXECUTE format('CREATE INDEX IF NOT EXISTS idx_purchases_product ON %1$I.purchases (product_id)', schema_name);
  EXECUTE format('CREATE INDEX IF NOT EXISTS idx_purchases_created_by ON %1$I.purchases (created_by)', schema_name);
  EXECUTE format('CREATE INDEX IF NOT EXISTS idx_purchases_vendor ON %1$I.purchases (vendor)', schema_name);

  EXECUTE format('CREATE INDEX IF NOT EXISTS idx_sales_date ON %1$I.sales (date DESC)', schema_name);
  EXECUTE format('CREATE INDEX IF NOT EXISTS idx_sales_platform ON %1$I.sales (platform)', schema_name);
  EXECUTE format('CREATE INDEX IF NOT EXISTS idx_sales_product ON %1$I.sales (product_id)', schema_name);
  EXECUTE format('CREATE INDEX IF NOT EXISTS idx_sales_status ON %1$I.sales (status)', schema_name);
  EXECUTE format('CREATE INDEX IF NOT EXISTS idx_sales_created_by ON %1$I.sales (created_by)', schema_name);
  EXECUTE format('CREATE INDEX IF NOT EXISTS idx_sales_date_status ON %1$I.sales (date DESC, status)', schema_name);

  -- Non-partial unique index: Postgres treats multiple NULLs as distinct, so
  -- manually-created/imported sales (external_order_id IS NULL) are
  -- unaffected, while platform-synced rows can be upserted idempotently via
  -- .upsert(rows, { onConflict: "platform,external_order_id" }).
  EXECUTE format('CREATE UNIQUE INDEX IF NOT EXISTS idx_sales_platform_external_order_id ON %1$I.sales (platform, external_order_id)', schema_name);
  EXECUTE format('CREATE INDEX IF NOT EXISTS idx_sales_marketplace ON %1$I.sales (marketplace)', schema_name);
  -- Multi-account (056): sales.connection_id references platform_connections,
  -- which is created above (~L311), so the FK can be added here, not inline.
  EXECUTE format('ALTER TABLE %1$I.sales ADD COLUMN IF NOT EXISTS connection_id uuid REFERENCES %1$I.platform_connections(id) ON DELETE SET NULL', schema_name);
  EXECUTE format('CREATE INDEX IF NOT EXISTS idx_sales_connection_id ON %1$I.sales (connection_id)', schema_name);
  -- Order SKU + variant text from the platform (059).
  EXECUTE format('ALTER TABLE %1$I.sales ADD COLUMN IF NOT EXISTS sku text', schema_name);
  EXECUTE format('ALTER TABLE %1$I.sales ADD COLUMN IF NOT EXISTS variant_text text', schema_name);
  -- Platform-imported expenses (058): dedup key + source account.
  EXECUTE format('ALTER TABLE %1$I.expenses ADD COLUMN IF NOT EXISTS external_ref text', schema_name);
  EXECUTE format('ALTER TABLE %1$I.expenses ADD COLUMN IF NOT EXISTS connection_id uuid REFERENCES %1$I.platform_connections(id) ON DELETE SET NULL', schema_name);
  EXECUTE format('CREATE UNIQUE INDEX IF NOT EXISTS idx_expenses_external_ref ON %1$I.expenses (external_ref)', schema_name);
  EXECUTE format('CREATE INDEX IF NOT EXISTS idx_platform_connections_platform_created ON %1$I.platform_connections (platform, created_at)', schema_name);

  EXECUTE format('CREATE INDEX IF NOT EXISTS idx_products_name ON %1$I.products (name)', schema_name);

  EXECUTE format('CREATE INDEX IF NOT EXISTS idx_audit_logs_user ON %1$I.audit_logs (user_id)', schema_name);
  EXECUTE format('CREATE INDEX IF NOT EXISTS idx_audit_logs_entity ON %1$I.audit_logs (entity_type, entity_id)', schema_name);
  EXECUTE format('CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON %1$I.audit_logs (created_at DESC)', schema_name);

  EXECUTE format('CREATE INDEX IF NOT EXISTS idx_platform_payouts_platform_date ON %1$I.platform_payouts (platform, date)', schema_name);

  EXECUTE format('CREATE INDEX IF NOT EXISTS idx_ebay_listing_drafts_status ON %1$I.ebay_listing_drafts (status)', schema_name);
  EXECUTE format('CREATE INDEX IF NOT EXISTS idx_ebay_listing_drafts_created_by ON %1$I.ebay_listing_drafts (created_by)', schema_name);
  EXECUTE format('CREATE UNIQUE INDEX IF NOT EXISTS idx_ebay_listing_drafts_ebay_listing_id ON %1$I.ebay_listing_drafts (ebay_listing_id)', schema_name);
  -- Full (non-partial) index — see 033_ebay_messages_full_unique_index.sql.
  -- A partial index here breaks sync's upsert onConflict inference; NULLs
  -- (locally-created outbound rows) never conflict under a plain UNIQUE
  -- index either, so partial buys nothing and costs correctness.
  EXECUTE format('CREATE UNIQUE INDEX IF NOT EXISTS idx_ebay_messages_external_id ON %1$I.ebay_messages (external_message_id)', schema_name);
  EXECUTE format('CREATE INDEX IF NOT EXISTS idx_ebay_messages_thread ON %1$I.ebay_messages (buyer_username, item_id, ebay_created_at)', schema_name);

  EXECUTE format('CREATE INDEX IF NOT EXISTS idx_shipments_sale_id ON %1$I.shipments (sale_id)', schema_name);

  EXECUTE format('CREATE INDEX IF NOT EXISTS idx_notifications_created ON %1$I.notifications (created_at DESC)', schema_name);
  EXECUTE format('CREATE INDEX IF NOT EXISTS idx_notifications_category ON %1$I.notifications (category)', schema_name);
  EXECUTE format('CREATE INDEX IF NOT EXISTS idx_notification_reads_user ON %1$I.notification_reads (user_id)', schema_name);

  -- ── 7. Grants ───────────────────────────────────────────────
  -- create schema does NOT grant anything by default — without this every
  -- PostgREST request against the new schema fails with "permission denied
  -- for schema ..." (42501) before RLS is even evaluated.

  EXECUTE format('GRANT USAGE ON SCHEMA %I TO anon, authenticated, service_role', schema_name);
  EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA %I TO anon, authenticated, service_role', schema_name);
  EXECUTE format('GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA %I TO anon, authenticated, service_role', schema_name);
  EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA %I GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO anon, authenticated, service_role', schema_name);
  EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA %I GRANT USAGE, SELECT ON SEQUENCES TO anon, authenticated, service_role', schema_name);

  -- notifications privileges: the blanket "ALL TABLES" grant above (and the
  -- ALTER DEFAULT PRIVILEGES it sets for future tables) would otherwise leave
  -- insert/update/delete on notifications open to anon/authenticated. This
  -- must run AFTER the blanket grant so the REVOKE below actually sticks —
  -- RLS alone is insufficient; privileges must match intent. Mirrors
  -- 028_notifications.sql exactly.
  EXECUTE format('GRANT SELECT ON %1$I.notifications TO authenticated', schema_name);
  EXECUTE format('GRANT SELECT, INSERT, DELETE ON %1$I.notification_reads TO authenticated', schema_name);
  EXECUTE format('REVOKE INSERT, UPDATE, DELETE ON %1$I.notifications FROM authenticated, anon', schema_name);

  -- ── 8. Notification triggers ───────────────────────────────
  -- Three SECURITY DEFINER triggers (sale/purchase/message created). No
  -- low-stock trigger — low stock is a READ-TIME state evaluated by the
  -- client, not a stored event (see 029_notification_triggers.sql header for
  -- why a stored crossing trigger double-fires on sale edits). search_path is
  -- pinned on every function, and each insert is exception-wrapped so a
  -- notification failure can never abort the parent sale/purchase/message
  -- write. Mirrors 029_notification_triggers.sql exactly.

  EXECUTE format($sql$
    CREATE OR REPLACE FUNCTION %1$I.notify_sale_created()
    RETURNS trigger
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = %1$I, public
    AS $func$
    BEGIN
      BEGIN
        INSERT INTO %1$I.notifications
          (type, category, entity_type, entity_id, title, body, link, payload, actor_id, visible_to_roles, required_permission)
        VALUES ('sale.created', 'orders', 'sale', NEW.id,
          'New order: ' || NEW.product_name,
          NEW.quantity || ' × ' || NEW.product_name || ' — ' || NEW.total_amount || ' ' || NEW.currency,
          '/dashboard/sales/' || NEW.id,
          jsonb_build_object('platform', NEW.platform, 'quantity', NEW.quantity,
                             'total_amount', NEW.total_amount, 'currency', NEW.currency),
          NEW.created_by, ARRAY['super_admin','admin','accountant'], NULL);
      EXCEPTION
        WHEN OTHERS THEN
          NULL; -- notifications must never block a core write
      END;
      RETURN NEW;
    END;
    $func$;
  $sql$, schema_name);

  EXECUTE format($sql$
    CREATE OR REPLACE FUNCTION %1$I.notify_purchase_created()
    RETURNS trigger
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = %1$I, public
    AS $func$
    BEGIN
      BEGIN
        INSERT INTO %1$I.notifications
          (type, category, entity_type, entity_id, title, body, link, payload, actor_id, visible_to_roles, required_permission)
        VALUES ('purchase.created', 'purchases', 'purchase', NEW.id,
          'New purchase: ' || NEW.product_name,
          NEW.quantity || ' × ' || NEW.product_name || ' — ' || NEW.total_amount || ' ' || NEW.currency,
          '/dashboard/purchases',
          jsonb_build_object('quantity', NEW.quantity, 'total_amount', NEW.total_amount,
                             'currency', NEW.currency, 'vendor', NEW.vendor),
          NEW.created_by, ARRAY['super_admin','admin','accountant'], NULL);
      EXCEPTION
        WHEN OTHERS THEN
          NULL; -- notifications must never block a core write
      END;
      RETURN NEW;
    END;
    $func$;
  $sql$, schema_name);

  EXECUTE format($sql$
    CREATE OR REPLACE FUNCTION %1$I.notify_message_received()
    RETURNS trigger
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = %1$I, public
    AS $func$
    BEGIN
      IF NEW.direction = 'inbound' THEN
        BEGIN
          INSERT INTO %1$I.notifications
            (type, category, entity_type, entity_id, title, body, link, payload, actor_id, visible_to_roles, required_permission)
          VALUES ('message.received', 'messages', 'message', NEW.id,
            'New message from ' || NEW.buyer_username,
            coalesce(NEW.subject, left(NEW.body, 120)),
            '/dashboard/messages',
            jsonb_build_object('buyer_username', NEW.buyer_username, 'item_id', NEW.item_id,
                               'subject', NEW.subject),
            NULL, ARRAY['super_admin','admin'], 'manage_messages');
        EXCEPTION
          WHEN OTHERS THEN
            NULL; -- notifications must never block a core write
        END;
      END IF;
      RETURN NEW;
    END;
    $func$;
  $sql$, schema_name);

  EXECUTE format('DROP TRIGGER IF EXISTS notify_sale_created ON %1$I.sales', schema_name);
  EXECUTE format('CREATE TRIGGER notify_sale_created AFTER INSERT ON %1$I.sales FOR EACH ROW EXECUTE FUNCTION %1$I.notify_sale_created()', schema_name);

  EXECUTE format('DROP TRIGGER IF EXISTS notify_purchase_created ON %1$I.purchases', schema_name);
  EXECUTE format('CREATE TRIGGER notify_purchase_created AFTER INSERT ON %1$I.purchases FOR EACH ROW EXECUTE FUNCTION %1$I.notify_purchase_created()', schema_name);

  EXECUTE format('DROP TRIGGER IF EXISTS notify_message_received ON %1$I.ebay_messages', schema_name);
  EXECUTE format('CREATE TRIGGER notify_message_received AFTER INSERT ON %1$I.ebay_messages FOR EACH ROW EXECUTE FUNCTION %1$I.notify_message_received()', schema_name);

  -- Table summary functions — see 050_table_summary_functions.sql for the
  -- full header comment. Not SECURITY DEFINER. No literal percent signs in
  -- these bodies on purpose: format() would treat them as placeholders.
  EXECUTE format('DROP FUNCTION IF EXISTS %1$I.get_sales_summary(date, date, text, text, text, text)', schema_name);
  EXECUTE format('DROP FUNCTION IF EXISTS %1$I.get_sales_summary(date, date, text, text, text, text, text)', schema_name);

  EXECUTE format($sql$
    CREATE OR REPLACE FUNCTION %1$I.get_sales_summary(
      p_from date, p_to date, p_platform text, p_currency text, p_status text, p_pattern text,
      p_marketplace text DEFAULT NULL,
      p_connection_id text DEFAULT NULL
    )
    RETURNS TABLE (
      currency text, order_count int, gross numeric, vat numeric,
      fees numeric, shipping_charged numeric, excluded_count int, vat_base numeric
    )
    LANGUAGE sql STABLE
    SET search_path = %1$I
    AS $func$
      WITH filtered AS (
        SELECT s.*,
               (p_status IS NOT NULL OR s.status NOT IN ('returned', 'cancelled')) AS counts
        FROM sales s
        WHERE (p_from IS NULL OR s.date >= p_from)
          AND (p_to IS NULL OR s.date <= p_to)
          AND (p_platform IS NULL OR s.platform = p_platform)
          AND (p_currency IS NULL OR s.currency = p_currency)
          AND (p_status IS NULL OR s.status = p_status)
          AND (p_marketplace IS NULL
               OR (p_marketplace = '__unknown__' AND s.marketplace IS NULL)
               OR s.marketplace = p_marketplace)
          AND (p_connection_id IS NULL
               OR (p_connection_id = '__unassigned__' AND s.connection_id IS NULL)
               OR s.connection_id::text = p_connection_id)
          AND (p_pattern IS NULL
               OR s.product_name ILIKE p_pattern
               OR s.external_order_id ILIKE p_pattern
               OR s.description ILIKE p_pattern)
      )
      SELECT
        f.currency,
        count(*)::int,
        coalesce(sum(f.total_amount) FILTER (WHERE f.counts), 0),
        coalesce(sum(coalesce(f.vat_amount, 0)) FILTER (WHERE f.counts), 0),
        coalesce(sum(coalesce(f.platform_fee, 0) + coalesce(f.advertising_fee, 0) + coalesce(f.shipping_cost, 0))
                 FILTER (WHERE f.counts), 0),
        coalesce(sum(coalesce(f.shipping_charged, 0)) FILTER (WHERE f.counts), 0),
        (count(*) FILTER (WHERE NOT f.counts))::int,
        coalesce(sum(f.total_amount + coalesce(f.shipping_charged, 0) - f.vat_amount)
                 FILTER (WHERE f.counts AND coalesce(f.vat_amount, 0) > 0), 0)
      FROM filtered f
      GROUP BY f.currency
      ORDER BY f.currency;
    $func$;
  $sql$, schema_name);

  EXECUTE format('GRANT EXECUTE ON FUNCTION %1$I.get_sales_summary(date, date, text, text, text, text, text, text) TO authenticated', schema_name);

  -- Token-free account list for any tenant member (platform_connections RLS is
  -- admin-only) — see 056_multi_account_connections.sql.
  EXECUTE format($sql$
    CREATE OR REPLACE FUNCTION %1$I.get_platform_accounts()
    RETURNS TABLE (
      id uuid, platform text, display_name text, status text,
      is_active boolean, created_at timestamptz
    )
    LANGUAGE sql STABLE
    SECURITY DEFINER
    SET search_path = %1$I
    AS $func$
      SELECT pc.id, pc.platform, pc.display_name, pc.status, pc.is_active, pc.created_at
      FROM platform_connections pc
      WHERE %1$I.is_tenant_member()
      ORDER BY pc.platform, pc.created_at;
    $func$;
  $sql$, schema_name);

  EXECUTE format('REVOKE ALL ON FUNCTION %1$I.get_platform_accounts() FROM public', schema_name);
  EXECUTE format('GRANT EXECUTE ON FUNCTION %1$I.get_platform_accounts() TO authenticated', schema_name);

  -- Marketplace breakdown + filter options — see 052_sales_marketplace.sql.
  EXECUTE format($sql$
    CREATE OR REPLACE FUNCTION %1$I.get_sales_by_marketplace(p_from date, p_to date, p_currency text)
    RETURNS TABLE (marketplace text, order_count int, revenue numeric, vat numeric, vat_base numeric)
    LANGUAGE sql STABLE
    SET search_path = %1$I
    AS $func$
      SELECT
        s.marketplace,
        count(*)::int,
        coalesce(sum(s.total_amount + coalesce(s.shipping_charged, 0)), 0),
        coalesce(sum(coalesce(s.vat_amount, 0)), 0),
        coalesce(sum(s.total_amount + coalesce(s.shipping_charged, 0) - s.vat_amount)
                 FILTER (WHERE coalesce(s.vat_amount, 0) > 0), 0)
      FROM sales s
      WHERE s.currency = p_currency
        AND s.status NOT IN ('returned', 'cancelled')
        AND (p_from IS NULL OR s.date >= p_from)
        AND (p_to IS NULL OR s.date <= p_to)
      GROUP BY s.marketplace
      ORDER BY 3 DESC, 1;
    $func$;
  $sql$, schema_name);

  EXECUTE format('GRANT EXECUTE ON FUNCTION %1$I.get_sales_by_marketplace(date, date, text) TO authenticated', schema_name);

  EXECUTE format($sql$
    CREATE OR REPLACE FUNCTION %1$I.get_sales_marketplaces()
    RETURNS TABLE (marketplace text)
    LANGUAGE sql STABLE
    SET search_path = %1$I
    AS $func$
      SELECT DISTINCT s.marketplace FROM sales s WHERE s.marketplace IS NOT NULL ORDER BY 1;
    $func$;
  $sql$, schema_name);

  EXECUTE format('GRANT EXECUTE ON FUNCTION %1$I.get_sales_marketplaces() TO authenticated', schema_name);

  EXECUTE format($sql$
    CREATE OR REPLACE FUNCTION %1$I.get_purchases_summary(
      p_from date, p_to date, p_currency text, p_pattern text
    )
    RETURNS TABLE (currency text, purchase_count int, units numeric, gross numeric, vat numeric)
    LANGUAGE sql STABLE
    SET search_path = %1$I
    AS $func$
      SELECT
        p.currency,
        count(*)::int,
        coalesce(sum(p.quantity), 0),
        coalesce(sum(p.total_amount), 0),
        coalesce(sum(coalesce(p.vat_amount, 0)), 0)
      FROM purchases p
      WHERE (p_from IS NULL OR p.date >= p_from)
        AND (p_to IS NULL OR p.date <= p_to)
        AND (p_currency IS NULL OR p.currency = p_currency)
        AND (p_pattern IS NULL
             OR p.product_name ILIKE p_pattern
             OR p.vendor ILIKE p_pattern
             OR p.description ILIKE p_pattern)
      GROUP BY p.currency
      ORDER BY p.currency;
    $func$;
  $sql$, schema_name);

  EXECUTE format('GRANT EXECUTE ON FUNCTION %1$I.get_purchases_summary(date, date, text, text) TO authenticated', schema_name);

  EXECUTE format($sql$
    CREATE OR REPLACE FUNCTION %1$I.get_expenses_summary(
      p_from date, p_to date, p_category text, p_currency text, p_pattern text
    )
    RETURNS TABLE (
      currency text, expense_count int, gross numeric, vat numeric,
      top_category text, top_category_amount numeric
    )
    LANGUAGE sql STABLE
    SET search_path = %1$I
    AS $func$
      WITH filtered AS (
        SELECT e.*
        FROM expenses e
        WHERE (p_from IS NULL OR e.date >= p_from)
          AND (p_to IS NULL OR e.date <= p_to)
          AND (p_category IS NULL OR e.category = p_category)
          AND (p_currency IS NULL OR e.currency = p_currency)
          AND (p_pattern IS NULL
               OR e.title ILIKE p_pattern
               OR e.vendor ILIKE p_pattern
               OR e.description ILIKE p_pattern
               OR e.invoice_number ILIKE p_pattern)
      ),
      totals AS (
        SELECT currency, count(*)::int AS cnt, sum(amount) AS gross,
               sum(coalesce(vat_amount, 0)) AS vat
        FROM filtered
        GROUP BY currency
      ),
      by_category AS (
        SELECT currency, category, sum(amount) AS amt,
               row_number() OVER (PARTITION BY currency ORDER BY sum(amount) DESC, category) AS rn
        FROM filtered
        GROUP BY currency, category
      )
      SELECT t.currency, t.cnt, coalesce(t.gross, 0), coalesce(t.vat, 0), c.category, c.amt
      FROM totals t
      LEFT JOIN by_category c ON c.currency = t.currency AND c.rn = 1
      ORDER BY t.currency;
    $func$;
  $sql$, schema_name);

  EXECUTE format('GRANT EXECUTE ON FUNCTION %1$I.get_expenses_summary(date, date, text, text, text) TO authenticated', schema_name);

  -- Overview timeseries — see 051_overview_timeseries.sql for the full
  -- header comment. Not SECURITY DEFINER. No literal percent signs in the
  -- body on purpose: format() would treat them as placeholders.
  EXECUTE format($sql$
    CREATE OR REPLACE FUNCTION %1$I.get_overview_timeseries(p_from date, p_to date, p_currency text)
    RETURNS jsonb
    LANGUAGE sql STABLE
    SET search_path = %1$I
    AS $func$
      WITH s AS (
        SELECT *, status NOT IN ('returned', 'cancelled') AS effective
        FROM sales
        WHERE currency = p_currency
          AND (p_from IS NULL OR date >= p_from)
          AND (p_to IS NULL OR date <= p_to)
      ),
      e AS (
        SELECT * FROM expenses
        WHERE currency = p_currency
          AND (p_from IS NULL OR date >= p_from)
          AND (p_to IS NULL OR date <= p_to)
      ),
      p AS (
        SELECT * FROM purchases
        WHERE currency = p_currency
          AND (p_from IS NULL OR date >= p_from)
          AND (p_to IS NULL OR date <= p_to)
      ),
      bounds AS (
        SELECT
          date_trunc('month', coalesce(p_from, least(
            (SELECT min(date) FROM s), (SELECT min(date) FROM e), (SELECT min(date) FROM p), p_to
          )))::date AS lo,
          date_trunc('month', coalesce(p_to, greatest(
            (SELECT max(date) FROM s), (SELECT max(date) FROM e), (SELECT max(date) FROM p), p_from
          )))::date AS hi
      ),
      months AS (
        SELECT to_char(m, 'YYYY-MM') AS month
        FROM bounds, generate_series(bounds.lo, bounds.hi, interval '1 month') AS m
      ),
      sales_platform AS (
        SELECT to_char(date, 'YYYY-MM') AS month, platform,
               sum(total_amount + coalesce(shipping_charged, 0)) AS amount
        FROM s WHERE effective
        GROUP BY 1, 2
      ),
      sales_month AS (
        SELECT to_char(date, 'YYYY-MM') AS month,
               count(*) AS orders,
               count(*) FILTER (WHERE NOT effective) AS returned_cancelled,
               coalesce(sum(coalesce(shipping_cost, 0) + coalesce(advertising_fee, 0) + coalesce(platform_fee, 0))
                        FILTER (WHERE effective), 0) AS fees,
               coalesce(sum(coalesce(vat_amount, 0)) FILTER (WHERE effective), 0) AS vat
        FROM s
        GROUP BY 1
      ),
      expense_category AS (
        SELECT to_char(date, 'YYYY-MM') AS month, category, sum(amount) AS amount
        FROM e
        GROUP BY 1, 2
      ),
      expense_month AS (
        SELECT to_char(date, 'YYYY-MM') AS month, sum(amount) AS amount,
               sum(coalesce(vat_amount, 0)) AS vat
        FROM e
        GROUP BY 1
      ),
      purchase_month AS (
        SELECT to_char(date, 'YYYY-MM') AS month, sum(total_amount) AS amount,
               sum(quantity) AS units, sum(coalesce(vat_amount, 0)) AS vat
        FROM p
        GROUP BY 1
      ),
      -- 054: a range of whole calendar months (every preset: month, quarter,
      -- year, "Specific period") compares against the same number of
      -- preceding calendar months; any other range keeps the equal-length
      -- window. Sept 1–30 → Aug 1–31 (was Aug 2–31).
      prev AS (
        SELECT CASE
                 WHEN p_from = date_trunc('month', p_from)::date
                  AND p_to = (date_trunc('month', p_to) + interval '1 month' - interval '1 day')::date
                 THEN (p_from - make_interval(months => ((extract(year FROM p_to) - extract(year FROM p_from)) * 12
                                                        + extract(month FROM p_to) - extract(month FROM p_from) + 1)::int))::date
                 ELSE p_from - (p_to - p_from + 1)
               END AS pf,
               p_from - 1 AS pt
        WHERE p_from IS NOT NULL AND p_to IS NOT NULL
      )
      SELECT jsonb_build_object(
        'months', (
          SELECT coalesce(jsonb_agg(jsonb_build_object(
            'month', m.month,
            'revenue_by_platform', coalesce((
              SELECT jsonb_object_agg(sp.platform, sp.amount) FROM sales_platform sp WHERE sp.month = m.month
            ), '{}'::jsonb),
            'orders', coalesce(sm.orders, 0),
            'returned_cancelled', coalesce(sm.returned_cancelled, 0),
            'fees', coalesce(sm.fees, 0),
            'expenses_by_category', coalesce((
              SELECT jsonb_object_agg(ec.category, ec.amount) FROM expense_category ec WHERE ec.month = m.month
            ), '{}'::jsonb),
            'expenses', coalesce(em.amount, 0),
            'purchases', coalesce(pm.amount, 0),
            'units', coalesce(pm.units, 0),
            'vat_collected', coalesce(sm.vat, 0),
            'vat_paid', coalesce(em.vat, 0) + coalesce(pm.vat, 0)
          ) ORDER BY m.month), '[]'::jsonb)
          FROM months m
          LEFT JOIN sales_month sm ON sm.month = m.month
          LEFT JOIN expense_month em ON em.month = m.month
          LEFT JOIN purchase_month pm ON pm.month = m.month
        ),
        'previous', (
          SELECT jsonb_build_object(
            'revenue', (SELECT coalesce(sum(total_amount + coalesce(shipping_charged, 0)), 0) FROM sales
                        WHERE currency = p_currency AND date BETWEEN prev.pf AND prev.pt
                          AND status NOT IN ('returned', 'cancelled')),
            'fees', (SELECT coalesce(sum(coalesce(shipping_cost, 0) + coalesce(advertising_fee, 0) + coalesce(platform_fee, 0)), 0) FROM sales
                     WHERE currency = p_currency AND date BETWEEN prev.pf AND prev.pt
                       AND status NOT IN ('returned', 'cancelled')),
            'orders', (SELECT count(*) FROM sales
                       WHERE currency = p_currency AND date BETWEEN prev.pf AND prev.pt),
            'effective_orders', (SELECT count(*) FROM sales
                                 WHERE currency = p_currency AND date BETWEEN prev.pf AND prev.pt
                                   AND status NOT IN ('returned', 'cancelled')),
            'expenses', (SELECT coalesce(sum(amount), 0) FROM expenses
                         WHERE currency = p_currency AND date BETWEEN prev.pf AND prev.pt),
            'purchases', (SELECT coalesce(sum(total_amount), 0) FROM purchases
                          WHERE currency = p_currency AND date BETWEEN prev.pf AND prev.pt)
          )
          FROM prev
        ),
        'top_vendor', (
          SELECT jsonb_build_object('name', v.vendor, 'amount', v.amount)
          FROM (
            SELECT vendor, sum(total_amount) AS amount
            FROM p
            WHERE nullif(btrim(vendor), '') IS NOT NULL
            GROUP BY vendor
            ORDER BY sum(total_amount) DESC, vendor
            LIMIT 1
          ) v
        )
      );
    $func$;
  $sql$, schema_name);

  EXECUTE format('GRANT EXECUTE ON FUNCTION %1$I.get_overview_timeseries(date, date, text) TO authenticated', schema_name);

  -- Running eBay/Amazon balance — see 054_home_tiles_period_running_balance.sql.
  EXECUTE format($sql$
    CREATE OR REPLACE FUNCTION %1$I.get_platform_running_balance(p_to date, p_currency text)
    RETURNS TABLE (platform text, earned numeric, expenses numeric, transferred numeric)
    LANGUAGE sql STABLE
    SET search_path = %1$I
    AS $func$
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
                    AND (strpos(lower(coalesce(e.vendor, '')), pl.platform) > 0
                         OR strpos(lower(coalesce(e.title, '')), pl.platform) > 0)
                    AND (p_to IS NULL OR e.date <= p_to)), 0),
        coalesce((SELECT sum(pp.amount)
                  FROM platform_payouts pp
                  WHERE pp.platform = pl.platform AND pp.currency = p_currency
                    AND (p_to IS NULL OR pp.date <= p_to)), 0)
      FROM (VALUES ('ebay'), ('amazon')) AS pl(platform)
      WHERE EXISTS (SELECT 1 FROM sales s WHERE s.platform = pl.platform AND s.currency = p_currency);
    $func$;
  $sql$, schema_name);

  EXECUTE format('GRANT EXECUTE ON FUNCTION %1$I.get_platform_running_balance(date, text) TO authenticated', schema_name);

  -- ── 9. Advanced inventory (batches, locations, FIFO) ──────
  -- One shared installer instead of duplicating its SQL here — see
  -- 047_advanced_inventory.sql. Must stay last: it REVOKEs privileges that
  -- the blanket GRANT above would otherwise re-open. Guarded so re-applying
  -- 005 before 047 can't break sign-up; apply 047 first for new tenants to
  -- get the feature.
  IF to_regprocedure('public.install_advanced_inventory(text)') IS NOT NULL THEN
    PERFORM public.install_advanced_inventory(schema_name);
  END IF;

  -- ── 9b. Location dispatchers (057) ────────────────────────
  -- Needs stock_locations (step 9) and notifications. Runs before step 10 so
  -- section permissions rebuild notifications_select with the recipient column.
  IF to_regprocedure('public.install_location_dispatchers(text)') IS NOT NULL THEN
    PERFORM public.install_location_dispatchers(schema_name);
  END IF;

  -- Money accounts (060). Before install_section_permissions, which writes
  -- the RLS for its tables and re-wraps the overview RPCs it replaces.
  IF to_regprocedure('public.install_money_accounts(text)') IS NOT NULL THEN
    PERFORM public.install_money_accounts(schema_name);
  END IF;
  -- Direct sales paid into a bank (061). After 060: it replaces 060's money_account_entries.
  IF to_regprocedure('public.install_sale_paid_into(text)') IS NOT NULL THEN
    PERFORM public.install_sale_paid_into(schema_name);
  END IF;
  -- Order shipping paid from a bank/card/partner (062). After 061: it replaces 061's money_account_entries.
  IF to_regprocedure('public.install_sale_shipping_paid_from(text)') IS NOT NULL THEN
    PERFORM public.install_sale_shipping_paid_from(schema_name);
  END IF;
  -- Fixes on 061/062 (063): Home card period shipping, opening-date checks only on a change. After 062.
  IF to_regprocedure('public.install_shipping_paid_from_fixes(text)') IS NOT NULL THEN
    PERFORM public.install_shipping_paid_from_fixes(schema_name);
  END IF;

  -- ── 10. Section permissions (055) ─────────────────────────
  -- Must run after every table/function above exists: it rewrites their
  -- RLS policies and wraps the totals RPCs. Guarded like the call above.
  IF to_regprocedure('public.install_section_permissions(text)') IS NOT NULL THEN
    PERFORM public.install_section_permissions(schema_name);
  END IF;

END;
$$;
