---
name: supabase-migrations
description: Reference for the SQL migration files in supabase/ (Project A control plane + Project B data plane, tenant provisioning) — use when adding/changing a table, column, index, RLS policy, or trigger, or when reasoning about what has/hasn't been applied to the live databases.
---

# Supabase migrations (`supabase/`)

Two Supabase projects:

- **Project A** ("control plane", schema `control`) —
  `supabase/control-plane/{001_schema,002_grants}.sql`. Tracks tenants
  (`control.tenants`) and platform admins (`control.admin_users`).
- **Project B** ("data plane") — `supabase/migrations/`. Hosts the original
  `public` schema (one company) plus one `tenant_<slug>` schema per tenant.
  Live tenants: `tenant_kaufnest`, `tenant_waqasmumtaz`, `tenant_hochkauf`,
  `tenant_k2_textil`, `tenant_testing`.

## File map + apply status

> **⚠️ VERIFIED LIVE 2026-08-27 (updated same day, later) — the per-row ⏳
> markers below are STALE.** Queried both projects read-only via MCP against
> `information_schema`/`pg_policies`/`pg_indexes`/`pg_constraint`, across all
> five tenant schemas (not just `tenant_kaufnest`). Result:
>
> - **Everything through `033` is applied**, 5/5 tenants — including 007, 008,
>   010, 015, 021, 023, 025, 026 (all 5/5), the `listing-images` bucket,
>   027–030's notifications stack + the `manage_messages` override branch on
>   `ebay_messages_all_admin`, `031_sales_refunded_amount.sql`,
>   `032_expenses_allow_negative_amount.sql`, and
>   `033_ebay_messages_full_unique_index.sql` (`idx_ebay_messages_external_id`
>   re-checked directly — genuinely non-partial in all 5 tenants now; it was
>   still the old partial index as of the first 2026-08-27 pass below).
> - **`005_tenant_provisioning.sql` is current in the repo** through 030's
>   override branch and 031/032's changes, PLUS a 2026-08-27 fix adding
>   `shipping_cost`/`shipping_charged`/`advertising_fee`/`platform_fee` to
>   its `sales` CREATE TABLE (they were missing there despite being live on
>   every tenant since `010`/`027` — see `035`'s row and the gotcha in
>   `dashboard/sales/SKILL.md`) — but the file being current in the repo is
>   NOT the same as the live `provision_tenant_schema()` function body being
>   up to date; that's only true once `005` is actually re-applied. Re-verify
>   before assuming it covers `033`/`034`/`035`.
> - **Genuinely outstanding: `034_ebay_messages_item_details.sql`** (added
>   2026-08-27, not yet applied), **`035_sales_platform_fee.sql`** (added
>   2026-08-27, not yet applied — also needs `005` re-applied for the fix
>   above to take effect for new tenants), and
>   **`control-plane/004_admin_audit_log.sql`** (`control.admin_audit_log`
>   does not exist). `control-plane/002` and `003` are applied.
>
> Do not trust a ⏳ marker below without re-checking; this repo still has no
> migration ledger, which is why they drifted. Re-verify and update this block
> rather than the individual rows until a ledger exists.

| File | Targets | Status |
| --- | --- | --- |
| `migrations/001_init.sql` | `public` | ✅ applied — baseline tables, enums, RLS, indexes |
| `migrations/002_inventory_and_vat.sql` | `public` | ✅ applied — `products`, VAT columns, stock-sync triggers |
| `migrations/003_add_order_status.sql` | `public.sales` | ✅ applied — `status`/`restock` columns + return-aware stock trigger |
| `migrations/004_performance_indexes.sql` | `tenant_kaufnest.*` | ⏳ **apply now** — 6 new growth indexes on the live tenant schema |
| `migrations/005_tenant_provisioning.sql` | `public` functions | ✅ **re-applied 2026-09-26** (current branch body incl. the `%%` fix and the installer call) — earlier note, kept for history: defines `provision_tenant_schema()` + `set_user_tenant()`, used by Phase 4; the function body was just MODIFIED in the repo to also provision the `notifications`/`notification_reads` tables, RLS, indexes, grants/revoke, and the three notification trigger functions (028/029) for new tenants, but the live Project B database still runs the OLD body — **until this file is re-applied, any newly provisioned tenant gets no notifications tables, policies, or triggers**. Its body now also calls `public.install_advanced_inventory(schema_name)` at the end (from `047`), guarded by `to_regprocedure('public.install_advanced_inventory(text)') IS NOT NULL` so `005` can safely be re-applied before `047` exists without breaking sign-up — but the feature itself is only installed once `047` has actually been applied, so re-apply `047` first (or alongside) to get it on new tenants. **Live bug (found 2026-09-26): the deployed body breaks EVERY new-tenant provision** with `unrecognized format() type specifier "e"` — `get_expenses_overview` (from `045`, mirrored here) had bare `ILIKE '%ebay%'`/`'%amazon%'` inside a `format()` string. Fixed in the repo (doubled to `%%`); Re-applied to Project B 2026-09-26 (verified live: fixed patterns + guarded installer call), so signups work again. `045` itself is unaffected (`run_on_all_tenant_schemas` uses `replace()`, not `format()`). |
| `migrations/006_bootstrap_tenant_kaufnest.sql` | `tenant_kaufnest` | ✅ applied — **do not re-run**, historical record only |
| `migrations/007_company_profile_invoice_fields.sql` | `tenant_kaufnest.company_profile` | ⏳ **apply now** — adds `tax_id`/`phone`/`email`/`vat_rate`/`bank_name`/`iban`/`bic`/`invoice_prefix`/`payment_terms`/`footer_notes` columns (folds the old localStorage invoice settings into `company_profile`) |
| `migrations/008_platform_integrations.sql` | `tenant_kaufnest` | ⏳ **apply now** — adds `platform_connections` table (+ RLS, admin/super_admin-only including SELECT) and `sales.external_order_id` + unique `(platform, external_order_id)` index, for the Integrations feature (`src/lib/integrations/`) |
| `migrations/010_order_fees.sql` | `tenant_kaufnest.sales` | ⏳ **pending** (apply in Supabase SQL editor — Project B) — adds `shipping_cost`, `shipping_charged`, `advertising_fee` nullable `numeric(12,2)` columns with `>= 0` CHECKs; also baked into `provision_tenant_schema()` for future tenants. **Fixed 2026-08-03**: this file previously hardcoded `ALTER TABLE tenant_kaufnest.sales` instead of fanning out via `run_on_all_tenant_schemas` — the root cause of `tenant_testing` never getting these three columns. It now uses the fan-out helper (idempotent, safe to re-run) per the rule in `AGENTS.md`. |
| `migrations/011_pagination_indexes.sql` | `tenant_kaufnest.*` | ⏳ **pending** — 4 new indexes: `audit_logs (created_at desc, action, user_id)` and `products (name asc)` for efficient pagination range queries and filter queries |
| `migrations/012_tenant_migration_helper.sql` | `public` | ⏳ **apply first** — installs `public.run_on_all_tenant_schemas(sql text)` helper; **must be applied before any migration that uses it** |
| `migrations/013_backfill_all_tenants.sql` | all `tenant_%` schemas | ⏳ **apply second** — backfills migrations 004/007/008/010/011 to every live tenant using the helper; replaces the per-tenant ALTERs those files previously required |
| `migrations/014_company_profile_insert_policy.sql` | all `tenant_%` schemas | ⏳ **apply now** — adds missing INSERT RLS policy on `company_profile`; fixes "new row violates row-level security" error from Settings page `.upsert()` |
| `migrations/015_purchases_sale_id.sql` | all `tenant_%` schemas | ⏳ **apply now** — adds `sale_id uuid` FK + `idx_purchases_sale_id` index to `purchases`; links a cost-of-goods purchase to the triggering sale |
| `migrations/019_dropship_supplier_price.sql` | `tenant_kaufnest.dropship_listings` | ⏳ **pending** — creates `dropship_listings` table in `tenant_kaufnest` (platform-admin-only feature, not applied to all tenants), adds `supplier_price`/`supplier_currency`/`supplier_price_checked_at` columns, migrates legacy data from `public.dropship_listings`, sets up RLS policies |
| `migrations/020_dropship_customs_tax.sql` | `tenant_kaufnest.dropship_listings` | ⏳ **pending** — adds `customs_tax_amount NUMERIC(12,2) NOT NULL DEFAULT 3` (flat fee, not a rate/percentage — the `DEFAULT 3` backfills existing rows too), direct `ALTER TABLE` (documented KaufNest-only exception to the "2 places" rule, same as 019) |
| `migrations/021_ebay_listing_drafts.sql` | all `tenant_%` schemas | ⏳ **pending** — creates `ebay_listing_drafts` table (draft eBay listings, sourced from Inventory or a third-party URL) via `run_on_all_tenant_schemas`; also baked into `provision_tenant_schema()`. Backs `src/app/dashboard/listings/` |
| `migrations/022_listing_images_bucket.sql` | Storage (Project B) | ⏳ **pending** — creates the `listing-images` Storage bucket + `public.current_tenant_role()` helper + tenant-path-scoped RLS policies (public read, admin/super_admin write/delete by tenant) |
| `migrations/023_user_permission_overrides.sql` | all `tenant_%` schemas | ⏳ **pending** — adds `profiles.permission_overrides` (jsonb array, additive per-user permission grants), `{{schema}}.current_user_has_override(perm)` function, and updates `sales_delete`/`expenses_delete`/`purchases_delete` RLS policies to also allow via override; also baked into `provision_tenant_schema()`. Backs the Users feature's Permissions modal |
| `migrations/024_dropship_listings_rls_tighten.sql` | `tenant_kaufnest.dropship_listings` | ⏳ **pending** — restricts SELECT/INSERT/UPDATE from any authenticated tenant member to admin/super_admin role (KaufNest-only direct `ALTER`, same exception as 019/020) |
| `migrations/025_user_status.sql` | all `tenant_%` schemas | ⏳ **pending** — adds `profiles.status` ('active'/'deactivated'); also baked into `provision_tenant_schema()`. Backs the Users feature's Deactivate/Reactivate action, enforced in `src/proxy.ts` |
| `migrations/026_ebay_messages.sql` | all `tenant_%` schemas | ⏳ **pending** — creates `ebay_messages` table (synced eBay buyer messages, admin/super_admin-only RLS) via `run_on_all_tenant_schemas`; also baked into `provision_tenant_schema()`. Backs `src/app/dashboard/messages/`. Its `idx_ebay_messages_external_id` was created PARTIAL (`WHERE external_message_id IS NOT NULL`) — superseded by `033`, see that row. |
| `migrations/027_reconcile_tenant_drift.sql` | all `tenant_%` schemas | ⏳ **pending** — reconciles schema drift across all five live tenant schemas; replays missing objects (sales fee columns 010, purchases.sale_id + indexes 015, profiles.permission_overrides + current_user_has_override() function + delete policies 023, ebay_messages table + trigger + indexes + RLS 026) via `run_on_all_tenant_schemas`. All statements are idempotent. |
| `migrations/028_notifications.sql` | all `tenant_%` schemas | ⏳ **pending** — creates `notifications` and `notification_reads` tables via `run_on_all_tenant_schemas` (one row per EVENT, visibility resolved per-reader by RLS policy); adds `profiles.notifications_read_through` column, 3 indexes, and grants (plus revoke of inherited default privileges for security). No insert/update/delete policy on `notifications` — only SECURITY DEFINER triggers in the next migration write there. Also baked into `provision_tenant_schema()`. Backs the Notifications feature — there is no `src/app/dashboard/notifications/` route; the UI is the `NotificationBell` in `src/components/layout/` plus `notificationsSlice`. |
| `migrations/029_notification_triggers.sql` | all `tenant_%` schemas | ⏳ **pending** — adds three SECURITY DEFINER trigger functions via `run_on_all_tenant_schemas` (`notify_sale_created`, `notify_purchase_created`, `notify_message_received`); write notification rows on insert into `sales`/`purchases`/`ebay_messages`; low stock is a READ-TIME state, not an event (see migration header comment for why). All functions have pinned `search_path = {{schema}}, public`, explicit 'super_admin' in `visible_to_roles` arrays (required by notification RLS), and exception-handled inserts so notifications never block core writes; idempotent with `DROP TRIGGER IF EXISTS` on each. Does NOT modify `apply_purchase_stock_change`/`apply_sale_stock_change` (002). Also baked into `provision_tenant_schema()`. Backs the Notifications feature. |
| `migrations/030_ebay_messages_override.sql` | all `tenant_%` schemas | ⏳ **pending — apply AFTER 027** (027 creates `ebay_messages` and the original `ebay_messages_all_admin` policy this redefines) — redefines `ebay_messages_all_admin` via `run_on_all_tenant_schemas` to OR in `current_user_has_override('manage_messages')` on both `using` and `with check`, idempotent via `drop policy if exists`. Fixes the dead-end click where a user granted the `manage_messages` override could see the `message.received` notification (029) but not read the `ebay_messages` row it pointed to. Also baked into `provision_tenant_schema()`. Backs `src/app/dashboard/messages/`. |
| `migrations/031_sales_refunded_amount.sql` | all `tenant_%` schemas | ⏳ **pending** — adds nullable `sales.refunded_amount numeric(12,2)` (`>= 0` CHECK) via `run_on_all_tenant_schemas`; also baked into `provision_tenant_schema()` in the same commit. Idempotency marker for the Amazon REFUND import path (later tasks): a sale whose `refunded_amount` is already set is skipped on re-import instead of being deducted twice — REFUND rows deduct from the sale they belong to rather than becoming their own row, since `sales_unit_price_check` rejects a negative `unit_price` and `idx_sales_platform_external_order_id` is a non-partial unique index on `(platform, external_order_id)`, which every refund shares with its own sale. Backs `src/app/dashboard/sales/`. |
| `migrations/032_expenses_allow_negative_amount.sql` | all `tenant_%` schemas | ⏳ **pending** — drops `expenses_amount_check CHECK (amount >= 0)` via `run_on_all_tenant_schemas`, idempotent (`drop constraint if exists`); also mirrored into `provision_tenant_schema()` in the same commit (the `amount` column's `CHECK` removed, comment noting it may be negative). Lets the Expenses importer store German Vorsteuerkonto credit notes (`Erstattung von Verkäufergebühren`, `Tarifas reembolsadas`, `Återbetalda avgifter`) as negative `amount` rows instead of dropping them, so totals reconcile with the filed VAT return. `src/app/dashboard/page.tsx`'s Expenses-by-Category list colors a negative category total `--color-success` instead of `--color-danger`. Backs `src/app/dashboard/expenses/` (later tasks 5/6 depend on this). |
| `migrations/033_ebay_messages_full_unique_index.sql` | all `tenant_%` schemas | ✅ applied 5/5 (re-verified 2026-08-27) — drops and recreates `idx_ebay_messages_external_id` as a full (non-partial) unique index via `run_on_all_tenant_schemas`; also mirrored into `provision_tenant_schema()` in the same commit. The partial version (026) blocked `sync/route.ts`'s `.upsert(rows, { onConflict: "external_message_id" })` outright — Postgres won't infer a partial unique index for a plain `ON CONFLICT (col)` with no predicate, which is all Supabase's `.upsert()` can express, so every sync failed at the DB write with "no unique or exclusion constraint matching the ON CONFLICT specification" (42P10). Backs `src/app/dashboard/messages/`. |
| `migrations/034_ebay_messages_item_details.sql` | all `tenant_%` schemas | ⏳ **pending** — adds nullable `item_title`/`item_price`/`item_currency`/`item_url` to `ebay_messages` via `run_on_all_tenant_schemas`; also mirrored into `provision_tenant_schema()` in the same commit. `GetMemberMessages`' `<Item>` block already carries this (confirmed live 2026-08-27) but the app discarded all of it, extracting only `<ItemID>`. Backs `src/app/dashboard/messages/`. |
| `migrations/035_sales_platform_fee.sql` | all `tenant_%` schemas | ⏳ **pending** — adds nullable `sales.platform_fee numeric(12,2)` (`>= 0` CHECK) via `run_on_all_tenant_schemas`. Also fixes `005_tenant_provisioning.sql`'s `sales` CREATE TABLE, which was missing `shipping_cost`/`shipping_charged`/`advertising_fee` too (confirmed live 2026-08-27 that all 5 tenants already had those three from `010`/`027` — only the `005` template itself was stale) — **applying `035` alone does not fix that gap for future tenants; `005` must be re-applied too**. Backs `src/app/dashboard/sales/` — see its SKILL.md's fee-fields gotcha. |
| `migrations/036_ebay_listing_drafts_merchant_location.sql` | all `tenant_%` schemas | ⏳ **pending** — adds nullable `merchant_location_key text` to `ebay_listing_drafts` via `run_on_all_tenant_schemas`; also mirrored into `provision_tenant_schema()` in the same commit. Replaces a single global `EBAY_MERCHANT_LOCATION_KEY` env var that only ever worked for one tenant's eBay account (seller-account-specific, confirmed broken live 2026-08-30) — now fetched live per-tenant (`fetchInventoryLocations`/`GET /api/listings/ebay/locations`) and chosen per-draft in the wizard, same pattern as the existing fulfillment/payment/return policy IDs. Backs `src/app/dashboard/listings/` — see its `SKILL.md` gotcha for the full story. |
| `migrations/037_ebay_listing_drafts_aspects.sql` | all `tenant_%` schemas | ⏳ **pending** — adds nullable-by-default `aspects jsonb NOT NULL DEFAULT '{}'::jsonb` to `ebay_listing_drafts` via `run_on_all_tenant_schemas`; also mirrored into `provision_tenant_schema()` in the same commit. Stores the tenant's chosen values for whichever item aspects (e.g. Brand/"Marke") eBay's Taxonomy API says are required for a draft's category — confirmed live 2026-08-31 that `publishOffer` 400s (errorId 25002) one missing required aspect at a time, with no fixed list since it varies per category. Backs `src/app/dashboard/listings/` — see its `SKILL.md` gotcha for the full story. |
| `migrations/038_ebay_listing_drafts_origin.sql` | all `tenant_%` schemas | ⏳ **pending** — adds `origin text NOT NULL DEFAULT 'app' CHECK (origin IN ('app', 'ebay_import'))` to `ebay_listing_drafts`, plus a full (non-partial) unique index on `ebay_listing_id`, via `run_on_all_tenant_schemas`; also mirrored into `provision_tenant_schema()` in the same commit. Distinguishes listings this app published from ones synced in from a tenant's existing eBay account (`POST /api/listings/ebay/sync`), so the UI knows whether a row opens the create wizard or the Trading-API live-edit page. The unique index is required for that sync route's `.upsert(rows, { onConflict: "ebay_listing_id" })` — deliberately non-partial, since a partial index breaks Supabase's `onConflict` inference (the same mistake `033_ebay_messages_full_unique_index.sql` fixed for a different table). Backs `src/app/dashboard/listings/` — see its `SKILL.md` gotcha on why the `origin="app"` exclusion on every sync/upsert is load-bearing. |
| `migrations/039_ebay_listing_drafts_inactive_status.sql` | all `tenant_%` schemas | ⏳ **pending — needs manual apply**, this session's `supabase-data` MCP connection is read-only for DDL (`ALTER TABLE` in a read-only transaction errored out; apply via the Supabase SQL editor or CLI instead). Drops and recreates `ebay_listing_drafts_status_check` to add `'inactive'` to the allowed `status` values, via `run_on_all_tenant_schemas`; also mirrored into `provision_tenant_schema()` in the same commit. Backs `src/app/dashboard/listings/`'s switch from hard-deleting a local row once a listing ends on eBay to marking it `inactive` instead (end/sync/ebay-detail routes) — see its `SKILL.md` gotcha for the full story. |
| `migrations/040_sales_ebay_fulfillment.sql` | all `tenant_%` schemas | ⏳ **pending** — adds nullable `tracking_number`, `shipping_carrier`, `ebay_fulfillment_id`, `ebay_sync_error`, `ebay_synced_at` to `sales` via `run_on_all_tenant_schemas`; also mirrored into `provision_tenant_schema()` in the same commit. Backs the eBay order status push-back (piece 1/4 of the "eBay order fulfillment" decomposition): `POST /api/integrations/ebay/orders/[saleId]/sync-status` pushes a local "shipped"/"cancelled" status change on an eBay-sourced order out to eBay's Fulfillment API. Backs `src/app/dashboard/sales/` — see its `SKILL.md`. |
| `migrations/041_sales_shipping_address.sql` | all `tenant_%` schemas | ⏳ **pending** — adds nine nullable columns to `sales` (`buyer_name`, `shipping_address_line1`, `shipping_address_line2`, `shipping_city`, `shipping_state`, `shipping_postal_code`, `shipping_country`, `buyer_phone`, `buyer_email`) via `run_on_all_tenant_schemas`; also mirrored into `provision_tenant_schema()` in the same commit. Captures the buyer's shipping address automatically on eBay order sync (`fulfillmentStartInstructions[].shippingStep.shipTo`) and via a manual/editable "Shipping Address (optional)" section on every sale. All nine are user-owned (preserved on re-import) — see `mergeImportedSale.ts`. Amazon adapter untouched (`shipping` stays `undefined`). Backs `src/app/dashboard/sales/` and `src/lib/integrations/`. |
| `migrations/042_company_profile_shipfrom_address.sql` | all `tenant_%` schemas | ⏳ **pending** — adds six nullable `ship_from_street1`/`ship_from_street2`/`ship_from_city`/`ship_from_state`/`ship_from_postal_code`/`ship_from_country` text columns to `company_profile` via `run_on_all_tenant_schemas`; also mirrored into `provision_tenant_schema()` in the same commit. A structured sender address for a later shipping-label feature — the existing free-text `address` column is untouched and keeps backing the invoice header. See `docs/superpowers/specs/2026-09-04-company-shipfrom-address-design.md`. Backs `src/app/dashboard/settings/`. |
| `migrations/043_shipments.sql` | all `tenant_%` schemas | ⏳ **pending** — creates `shipments` table (one row per purchased EasyPost label) via `run_on_all_tenant_schemas`; also mirrored into `provision_tenant_schema()` in the same commit. RLS mirrors `platform_payouts`: SELECT for all tenant members, INSERT admin/super_admin only, no UPDATE/DELETE policy (v1 has no edit/void/refund flow). Depends on migrations `041`/`042` (buyer shipping address on `sales`, ship-from address on `company_profile`) existing for the *application code* that reads/writes it — the `shipments` table itself has no FK/column dependency on either. Backs `src/app/dashboard/sales/[id]/page.tsx`'s Shipping card and `src/lib/shipping/` — see its `SKILL.md`. |
| `migrations/044_ebay_listing_drafts_pricing_marketing.sql` | all `tenant_%` schemas | ⏳ **pending** — adds 12 columns to `ebay_listing_drafts` via `run_on_all_tenant_schemas`: `vat_percentage`, `best_offer_enabled`/`best_offer_auto_accept`/`best_offer_auto_decline` (+ CHECK decline < accept), `multibuy_2_pct`/`_3_pct`/`_4_pct`, `ad_rate`, `ad_campaign_id`, and the post-publish results `ebay_ad_id`/`ebay_promotion_id`/`marketing_error`. Also mirrored into `provision_tenant_schema()` in the same commit (re-apply `005` so new tenants get them). Backs `src/app/dashboard/listings/` — see `docs/superpowers/specs/2026-09-11-ebay-listing-pricing-marketing-design.md`. |
| `migrations/045_currency_conversion.sql` | all `tenant_%` schemas | ⏳ **pending** — adds four nullable columns to `sales`, `expenses`, and `purchases` via `run_on_all_tenant_schemas`: `original_currency text`, `original_total_amount numeric(12,2)`, `fx_rate numeric(18,8)` (CHECK `fx_rate IS NULL OR fx_rate > 0`), `fx_rate_date date`. All four null means no conversion happened (the normal case) — the existing money columns always hold base-currency amounts, so every existing aggregation/export/invoice is untouched; these four exist only to record the original figure for audit. Also mirrored into `provision_tenant_schema()` in the same commit. Fixes the confirmed live bug where 24 Swedish orders on `tenant_k2_textil`'s May 2026 Amazon report were booked as EUR instead of SEK. See `docs/superpowers/specs/2026-09-15-multicurrency-receipts-date-filters-design.md` section 1 for the full design, including the ECB rate-direction formula. Backs `src/app/dashboard/sales/`, `src/app/dashboard/expenses/`, `src/app/dashboard/purchases/`. |
| `migrations/046_expense_receipts.sql` | all `tenant_%` schemas | ⏳ **pending** — adds `receipts jsonb NOT NULL DEFAULT '[]'::jsonb` to `expenses` via `run_on_all_tenant_schemas`; also mirrored into `provision_tenant_schema()` in the same commit. Creates the private `expense-receipts` Storage bucket (first private bucket in this codebase) with tenant-path-scoped RLS reusing `public.current_tenant_role()` — read/insert/delete all open to any authenticated tenant member (`current_tenant_role() IS NOT NULL`). See `docs/superpowers/specs/2026-09-15-multicurrency-receipts-date-filters-design.md` section 2. Backs `src/app/dashboard/expenses/`. |
| `migrations/047_advanced_inventory.sql` | `public` function | ✅ **applied** (2026-09-26 — defines the installer only; no tenant touched by it) — `supabase/tests/advanced_inventory.test.sql` passed on Project B (`INV_TESTS_PASSED`, 2026-09-26, Phase 1 body) — defines `public.install_advanced_inventory(schema_name)`, the idempotent installer for Business-plan batches/locations/FIFO (tables `stock_locations`, `inventory_settings`, `platform_location_defaults`, `stock_lots`, `stock_transfers`, `stock_movements`; new `purchases`/`sales` columns; triggers; RPCs `enable_advanced_inventory` (service_role), `set_default_location`, `set_opening_lot_cost`). Touches no tenant by itself. Tests: `supabase/tests/advanced_inventory.test.sql`. See `docs/superpowers/specs/2026-09-25-advanced-inventory-batches-locations-design.md`. **Re-run live 2026-09-26** with Phase 3's two added read RPCs (`inventory_stock_by_location`/`inventory_stock_by_location_totals`) and the inactive-platform-default guard — the installer's definition is current on Project B, and `049` (see its row) has since been applied to all 5 tenant schemas. |
| `migrations/048_advanced_inventory_apply.sql` | all `tenant_%` schemas | ✅ **applied** (verified live on all 5 tenants 2026-09-26) — runs the 047 installer on every tenant via `run_on_all_tenant_schemas`. Inert until a tenant enables it. `005`'s `provision_tenant_schema()` calls the same installer for new tenants (re-apply `005`). |
| `migrations/049_advanced_inventory_phase3.sql` | all `tenant_%` schemas | ✅ **applied** — verified live 2026-09-26: 5 of 5 tenant schemas have `inventory_stock_by_location` and `inventory_stock_by_location_totals`. Adds `{{schema}}.inventory_stock_by_location(p_product_ids uuid[])` and `{{schema}}.inventory_stock_by_location_totals()` (both SECURITY INVOKER, EXECUTE granted to `authenticated` only, read `stock_lots` through the caller's existing RLS) and makes the sale trigger's platform-default fill (`inv_sale_before_write`, and the pre-enable restock branch's `v_loc` in `inv_sale_after_write`) skip a platform default whose `stock_locations.is_active` is false, falling back to `inventory_settings.default_location_id`. Idempotent; inert for tenants that haven't enabled advanced inventory. Test block added to `supabase/tests/advanced_inventory.test.sql` (`Section: stock RPCs + inactive platform default (Phase 3)`, directly above `INV_TESTS_PASSED`) — the full suite, including this Phase 3 block, passed on Project B (`INV_TESTS_PASSED`, reported 2026-09-27). |
| `migrations/050_table_summary_functions.sql` | all `tenant_%` schemas | ✅ **applied** — verified live 2026-09-27: 5 of 5 tenant schemas have all three functions, `provision_tenant_schema()` includes them, and `summaryRpc.integration.test.ts` passed against `tenant_boughtopia`. adds three `LANGUAGE sql STABLE` functions (`get_sales_summary`, `get_purchases_summary`, `get_expenses_summary`) to every tenant schema via `run_on_all_tenant_schemas`; also mirrored into `provision_tenant_schema()` in the same commit. Each mirrors one table's `xFilterParams()` client-side filter shape exactly and returns one row per currency (structurally bounded, no pagination) — backs the filtered summary tiles above the Orders/Purchases/Expenses tables. Not `SECURITY DEFINER`, same RLS-gated pattern as `045_overview_aggregation_functions.sql`. Orders' money columns exclude `returned`/`cancelled` rows unless a status filter is set. See `src/app/dashboard/_lib/summaryRpc.integration.test.ts` and `docs/superpowers/specs/2026-09-26-summary-tiles-receipt-autofill-overview-charts-design.md`. Do not re-run 050 after 052 — it would recreate the old 6-arg `get_sales_summary` overload alongside 052's 7-arg one. |
| `migrations/051_overview_timeseries.sql` | all `tenant_%` schemas | ✅ **applied, verified 2026-09-27** — read-only query confirmed `get_overview_timeseries` exists in all 5 live tenant schemas (boughtopia, hochkauf, k2_textil, kaufnest, waqasmumtaz). Adds `get_overview_timeseries(p_from date, p_to date, p_currency text) RETURNS jsonb` (`LANGUAGE sql STABLE`, not `SECURITY DEFINER`) to every tenant schema via `run_on_all_tenant_schemas`; also mirrored into `provision_tenant_schema()` in the same commit (before the advanced-inventory installer, which stays last). Returns zero-filled monthly buckets (revenue by platform, orders, returned/cancelled, sale fees, expenses by category, purchases, units bought, VAT collected/paid), the equal-length previous period's totals (null for open ranges) and the top purchase vendor. Same revenue/fee formulas and returned/cancelled exclusion as 045. Backs the Overview page's chart cards. Verify with `src/app/dashboard/_lib/overviewTimeseries.integration.test.ts` (`npm run test:integration`). |
| `migrations/052_sales_marketplace.sql` | all `tenant_%` schemas | ✅ **applied** (verified live 2026-09-29 on all 5 tenant schemas: `sales.marketplace`, 7-arg `get_sales_summary`, `get_sales_marketplaces`; whether `005` was re-applied for new tenants is not verified) — adds nullable `sales.marketplace text` + `idx_sales_marketplace`; redefines `get_sales_summary` with `p_marketplace text DEFAULT NULL` (old 6-arg signature DROPPED first — CREATE OR REPLACE can't change a parameter list) and a trailing `vat_base` column (`total_amount + shipping_charged − vat_amount` over VAT-bearing rows); adds `get_sales_by_marketplace(p_from, p_to, p_currency)` and `get_sales_marketplaces()`. `'__unknown__'` = client `UNKNOWN_MARKETPLACE`. Also baked into `provision_tenant_schema()`. Backs Sales + Analytics. |
| `migrations/053_platform_balance_fees.sql` | all `tenant_%` schemas | ✅ **applied** (verified live 2026-09-30 on all 5 tenant schemas + `provision_tenant_schema()`) — `CREATE OR REPLACE`s `get_sales_overview` (same signature): the `by_platform` bucket now sums `platform_fee` (new `platformBalance[].platformFees` key) and counts `shipping_charged` in per-platform `sales`/`revenueByPlatform`. Fixes Home/Analytics platform balance ignoring per-order platform fees. Client reads `platformFees ?? 0`, so it is safe to deploy before or after applying. Backs `dashboard/`. |
| `migrations/054_home_tiles_period_running_balance.sql` | all `tenant_%` schemas | ✅ **applied** (verified live 2026-09-30 on all 5 tenant schemas + `provision_tenant_schema()`) — `CREATE OR REPLACE`s 051's `get_overview_timeseries` (same signature): `previous` for a whole-calendar-month range is the same number of preceding months (was an equal-length day window), plus new `previous.effective_orders`; adds `get_platform_running_balance(p_to, p_currency)` → eBay/Amazon `earned`/`expenses`/`transferred` through `p_to`. Client falls back gracefully before it's applied (orders delta hidden, balance shows "this period only"). Backs `dashboard/`. |
| `migrations/055_section_permissions.sql` | all `tenant_%` schemas | ⏳ **re-apply needed** (was ✅ applied/verified live 2026-10-01 on all 5 tenant schemas with 047 and 005 re-applied, but the file changed again since: Task 5 review fix round 1 raised `stock_transfers` INSERT/DELETE to `inventory >= 3` (transfers admin-only, a user ruling); the final-review wave added the `profiles_guard_privileged_fields` trigger (blocks self-promotion — a member could set their own `role`/`status`/`permission_overrides` via `profiles_update_self`, confirmed live) and split `current_user_access` into `current_user_access_base` + a wrapper that forces Listings/Messages to 0 below Integrations: Edit). **Re-apply order, exactly:** (1) re-apply the whole `055_section_permissions.sql` — it redefines the installer AND runs it on every tenant; re-running only `install_section_permissions(schema)` is NOT enough, the live installer is the old body; (2) re-apply `047_advanced_inventory.sql` — redefines `install_advanced_inventory` with `set_default_location`/`set_opening_lot_cost` checking `current_user_access('inventory') >= 3` instead of the admin role (touches no tenant by itself); (3) re-apply `048_advanced_inventory_apply.sql` — re-runs that installer on every tenant (idempotent: `IF NOT EXISTS` DDL, `DROP … IF EXISTS` before each policy/trigger, `ON CONFLICT DO NOTHING` seed), which ends by calling the section installer again so 047's own policies can't survive) — defines `public.install_section_permissions(schema)` and runs it on every tenant: `user_section_access` (per-user exceptions), `role_section_default`/`current_user_access`/`get_my_access`/`notification_section`, rewrites RLS on sales/shipments/expenses/purchases/products/platform_payouts/audit_logs/company_profile/platform_connections/ebay_listing_drafts/ebay_messages/stock_*/inventory_settings/platform_location_defaults/notifications (drops ALL their policies first), wraps the 7 totals RPCs as `<name>` → `<name>__impl`. Defaults = pre-055 behaviour, **except** `stock_transfers` writes now need `inventory >= 3` (pre-055 any tenant member could insert/delete transfers), deactivated users get 0 in RLS, and profile `role`/`status`/`permission_overrides` can only be changed by the super_admin or the server. The installer is idempotent. **Edited again 2026-10-19** (057 support: `notification_section` maps `inventory.dispatch_assigned` → orders; `notifications_select` gains a `recipient_user_id` disjunct when that column exists) — needs re-applying before 057. **Edited again 2026-10-20**: the per-user level rule moved into a new `user_access_base(p_user, p_section)` (service-role only) that `current_user_access_base` now calls — same results, one copy; 057's `user_section_level` wraps it. |
| `migrations/056_multi_account_connections.sql` | all `tenant_%` schemas | ⏳ **written, NOT applied** — multi-account connections: per-account `platform_connections` (unique `(platform, external_account_id)`, `display_name`/`external_username`/`is_active`), `sales.connection_id` (+ backfill), `get_sales_summary` + trailing `p_connection_id` (8-arg), `get_platform_accounts()`. Mirrored in `provision_tenant_schema()` (005) in the same commit. **Re-apply warning:** re-running 056 AFTER 057 recreates the 8-arg `get_sales_summary` next to 057's 9-arg one, and PostgREST then fails every summary call with PGRST203 (ambiguous overload). If 056 must be re-run, re-run 057 right after it (057 drops the 8-arg signature). |
| `migrations/057_location_dispatchers.sql` | all `tenant_%` schemas | ⏳ **written, NOT applied** — location dispatchers, dispatch triggers (`sales_dispatch_flag` BEFORE / `sales_dispatch_notify` AFTER; notify only on INSERT, product first linked, or location change — unrelated saves never notify), `dispatch_email_outbox`, `claim_dispatch_emails`, `my_dispatch_queue`, `get_sales_summary` + trailing `p_location_id` (9-arg); installer `install_location_dispatchers`, mirrored in `provision_tenant_schema()` (005, step 9b). Also adds `user_section_level(p_user uuid, p_section text)` (SECURITY DEFINER plpgsql, EXECUTE revoked from PUBLIC/anon/authenticated — a wrapper over 055's `user_access_base`, which the re-applied 055 must provide) used by the dispatch trigger and by `claim_dispatch_emails`' `recipient_can_view_orders` column: a dispatcher without Orders view is never notified/emailed. `claim_dispatch_emails` also returns a trailing `still_relevant` (order still open AND its current location — active, not dropship — has the recipient as dispatcher AND advanced on); `release_dispatch_emails(uuid[])` (service role) hands back never-attempted claimed rows with the attempt refunded. `my_dispatch_queue` is SECURITY DEFINER with explicit dispatcher / `is_tenant_member()` / Orders >= 1 / advanced-on checks, and counts only orders the caller was notified about (outbox row for sale + caller) at active non-dropship locations. Inactive/dropship locations never notify. `get_sales_summary`'s `p_status = '__open__'` = pending OR processing. `sales.dispatch_suppressed` (default false): an INSERT with it true never notifies (CSV imports); ignored on UPDATE. Verify with `supabase/verify/057_location_dispatchers_check.sql`. Apply order 056 → re-apply 055 → 057 → re-apply 005 — **056 is a hard prerequisite**: 057's `get_sales_summary` references `s.connection_id` (added by 056) and fails without it. |
| `migrations/058_expenses_external_ref.sql` | all `tenant_%` schemas | ⏳ **written, NOT applied** — adds `expenses.external_ref text` (dedup key, `'ebay:<transactionId>'`) + `expenses.connection_id uuid` (FK `platform_connections`, `ON DELETE SET NULL`) and a FULL unique index `idx_expenses_external_ref` (full, not partial, so `.upsert({ onConflict })` can target it; NULLs never conflict). Mirrored in `provision_tenant_schema()` (005, right after the 056 `sales.connection_id` block) in the same commit. Depends on 056 (`platform_connections` must exist). No `expenses.category` change. |
| `migrations/059_sales_sku_variant.sql` | all `tenant_%` schemas | ⏳ **written, NOT applied** — adds `sales.sku text` + `sales.variant_text text` (seller SKU and flattened variation aspects from the platform order; fill-only on re-sync via `mergeImportedSale`). Mirrored in `provision_tenant_schema()` (005, before the 058 expenses block) in the same commit. Review Orders works without it only until import: the import upsert writes both columns, so apply 059 to every tenant BEFORE deploying. |
| `migrations/060_money_accounts.sql` | all `tenant_%` schemas | ✅ **applied** (verified live 2026-12-11: `money_accounts` in all 6 tenant schemas incl. `tenant_amali`, and `provision_tenant_schema()` calls `install_money_accounts`) — `install_money_accounts(schema)`: `money_accounts`/`money_movements`, `paid_from_account_id` (expenses, purchases), `platform_payouts.to_account_id`, eBay-charge default trigger, platform-expense rule in `get_platform_running_balance`/`get_expenses_overview`, `get_account_balances`/`get_account_ledger`/`assign_payout_bank`. Apply order: 058 → 055 → 060 → 005 (**requires 058** — `expenses.external_ref`). 055 gained the `accounts` section for it. After apply run `supabase/verify/060_money_accounts_check.sql` (psql `-f` or Supabase SQL editor; edit the `SET LOCAL search_path` schema first; BEGIN…ROLLBACK, impersonates an admin via `request.jwt.claims`, asserts balances/ledger/eBay-vs-Home parity, ends `all 060 checks passed`). Balances are as of today (`entry_date <= current_date`). |
| `migrations/061_sales_paid_into.sql` | all `tenant_%` schemas | ✅ **applied, verified live 2026-12-18** on all 6 tenants (`sales.paid_into_account_id` present, `money_account_entries` has the direct-sale branch; checked before 062 was applied) — `install_sale_paid_into(schema)`: `sales.paid_into_account_id` (FK `money_accounts`, partial index), `sales_validate_paid_into` trigger (bank only `MONEY_SALE_NOT_BANK`, not eBay/Amazon `MONEY_SALE_PLATFORM_PAID`, on/after the bank's opening date `MONEY_SALE_BEFORE_OPENING`, archived `MONEY_ACCOUNT_ARCHIVED`, Accounts ≥ 2 to set/clear `MONEY_ACCOUNTS_ACCESS`), and REPLACES 060's `money_account_entries` with a direct-sale branch (bank money in = `total_amount + shipping_charged`, returned/cancelled excluded, source `sales`). Apply order: 060 → 061 → re-apply 005 (which calls the installer right after `install_money_accounts`). |
| `migrations/062_sales_shipping_paid_from.sql` | all `tenant_%` schemas | ✅ **applied, verified live 2026-12-18** on all 6 tenants (column, trigger, `shipping` in entries/ledger/balances, running balance re-wrapped as `__impl` + guard, 061 branch kept; 005 re-applied and calls the installer after 061) — `install_sale_shipping_paid_from(schema)`: `sales.shipping_paid_from_account_id` (FK `money_accounts`, partial index; NULL = shipping paid through the platform), `sales_validate_shipping_paid_from` trigger (not a platform `MONEY_SHIPPING_FROM_PLATFORM`, on/after the account's opening date `MONEY_SHIPPING_BEFORE_OPENING`, archived `MONEY_ACCOUNT_ARCHIVED`, Accounts ≥ 2 to set/clear `MONEY_ACCOUNTS_ACCESS`). REPLACES `money_account_entries` (061 body: platform net skips `shipping_cost` when set; new `shipping` branch = cost out on the chosen account, any status), `get_platform_running_balance` (same rule), `get_account_ledger` (`shipping` masked by Orders, label "Shipping") and `get_account_balances` (`shipping` counts in `paid_from`), then re-runs `install_section_permissions` to re-wrap the running balance. Its period `platformBalance.shippingFees` gap and the opening-date re-import failure are fixed by 063. Apply order: 060 → 061 → 062 → re-apply 005. |
| `migrations/063_shipping_paid_from_fixes.sql` | all `tenant_%` schemas | ✅ **applied, verified live 2026-12-18** on all 6 tenants (`get_sales_overview__impl` skips self-paid shipping and sits behind the guard, both validators use the narrowed opening-date rule, running balance still guarded, `__impl`s not executable by `authenticated`; 005 re-applied and calls the installer after 062) — `install_shipping_paid_from_fixes(schema)`: REPLACES `get_sales_overview` (053 body, `by_platform.shipping_fees` skips orders with `shipping_paid_from_account_id`; `fees` unchanged) and re-runs `install_section_permissions` to re-wrap it; REPLACES `sales_validate_paid_into` (061) and `sales_validate_shipping_paid_from` (062) so the opening-date check runs only when the account changes, or when a date change moves an entry the ledger shows to before the opening date — an eBay re-import upsert (always SETs `date`) of a row already before a later-moved opening date no longer fails the batch. Its guard requires both 061's and 062's columns. Apply order: 060 → 061 → 062 → 063 → re-apply 005. |
| `control-plane/001_schema.sql` | `control` (Project A) | ✅ applied |
| `control-plane/002_grants.sql` | `control` (Project A) | ⏳ **apply now** — `service_role`/`sb_secret_*` needs explicit `USAGE`/table grants on `control` (CREATE SCHEMA grants nothing by default); fixes `42501 permission denied for schema control` on `createControlClient()` |
| `control-plane/003_add_admin_email.sql` | `control.tenants` (Project A) | ⏳ **apply now** — adds nullable `admin_email` column, shown in `/admin`'s tenants table |
| `control-plane/005_tenants_admin_email_unique.sql` | `control.tenants` (Project A) | ⏳ **pending** — unique index on `admin_email`; the idempotency lock for self-serve signup's provisioning route, which claims its tenant row before doing expensive work so a refresh or concurrent request collides (23505) instead of creating a second schema. Plain (non-partial) index: Postgres treats multiple NULLs as distinct, so existing rows without an `admin_email` are unaffected. Verified live 2026-08-28 — no duplicate non-null values, applies cleanly. |
| `control-plane/004_admin_audit_log.sql` | `control` (Project A) | ⏳ **pending** — creates `control.admin_audit_log`, written to by `/api/admin/impersonate` on every impersonation |
| `control-plane/006_tenants_provisioning_status.sql` | `control.tenants` (Project A) | ⏳ **apply now — this is a live production bug**, needs manual apply (Supabase SQL editor), this session's `supabase-control` MCP connection is read-only for DDL. Adds `'provisioning'` to the live-but-untracked `tenants_status_check` CHECK constraint (currently `'invited'/'active'/'deactivated'` only — confirmed via `pg_get_constraintdef` 2026-09-01). Every self-serve trial signup has been failing at `/api/signup/provision`'s very first insert (`new row for relation "tenants" violates check constraint "tenants_status_check"`) since whoever added this constraint did so directly against the live DB, outside any migration file, without including `'provisioning'` — see `005`'s own header comment, which correctly documented the constraint's ABSENCE as of 2026-08-28. |
| `control-plane/007_tenant_ai_usage.sql` | Project A | ⏳ **apply now** — adds `control.tenants.ai_enabled` (default true) + `control.tenant_ai_usage` (per-tenant, per-user, per-month AI call/token counters, RLS enabled). Backs the Listing Studio AI features; quota is `ai_generations_per_month` on the tenant's `control.plans` row (012; formerly a constant in the now-deleted `lib/utils/planGating.ts`). |
| `control-plane/008_ai_usage_atomic_increment.sql` | Project A | ⏳ **apply now** — creates `control.record_ai_usage(...)`, a SECURITY DEFINER `INSERT ... ON CONFLICT DO UPDATE` that increments a `control.tenant_ai_usage` row atomically and returns the new `calls`. `recordUsage()` (`src/lib/ai/quota.ts`) calls it instead of the old read-then-upsert, which lost increments under ordinary concurrency (a double-clicked AI button billed N Anthropic calls but moved the meter by one). Requires `007` first. |
| `control-plane/009_tenants_referral.sql` | `control.tenants` (Project A) | ✅ **applied** — adds nullable `referral` text column, free-text attribution for who referred this tenant (captured at self-serve signup via `?ref=`, or set later by a platform admin), so the business can identify and pay a referral share manually. No format enforcement, no relationship to `plan`/Stripe. See `docs/superpowers/specs/2026-09-04-tenant-referral-attribution-design.md`. |
| `control-plane/010_tenant_shipping_labels.sql` | `control.tenants` (Project A) | ⏳ **pending** — adds `shipping_labels_enabled` boolean (default false), the per-tenant EasyPost purchasing switch. Not yet applied to the live database — apply manually via the Supabase SQL editor for Project A, or the `supabase-control` MCP tool, before Task 2's `dashboard/layout.tsx` query or Task 4 (the server-side guard) can work correctly — until then, `dashboard/layout.tsx`'s combined `select("plan, ai_enabled, shipping_labels_enabled")` will error on the missing column and silently fall back `tenantPlan`/`aiEnabled` to their defaults too, not just the new flag. See `docs/superpowers/specs/2026-09-07-shipping-label-gating-and-detail-layout-design.md`. |
| `control-plane/012_plans.sql` | `control` (Project A) | ⏳ **apply** — creates `control.plans` (subscription plan catalog: key, pricing, features, connected accounts per platform (`max_accounts_per_platform`, seeded starter 0 / pro 2 / business+trial unlimited — replaces the multi-account cap from #124's `planGating.ts`) — the column is added by a guarded `do $$` block, so re-running 012 on a database that already has an earlier version adds it and backfills the caps once; a `plans_accounts_shape` CHECK requires ≥ 1/unlimited with integrations and 0 without, trial length, visibility) and `control.plan_prices` (price history for grandfathered subscriptions), replaces hardcoded `PLAN_LIMITS`/`STRIPE_PRICE_*` env vars. Seeds the four live plans (trial, starter, pro, business) with the values previously hardcoded in `src/lib/utils/planGating.ts` (since deleted) and `src/lib/utils/pricing.ts`. **After applying: run `npm run plans:seed-stripe`** once per environment to populate `stripe_price_id`/`stripe_product_id` from env vars. Until then checkout/change-plan answer "Plan not available" (gating already works from the seeded rows). Managed from `/admin/plans` in later tasks. See `docs/superpowers/specs/2026-10-03-plan-management-design.md`. |

**`dropship_listings` is still missing from four of the five tenant
schemas** (`tenant_hochkauf`, `tenant_k2_textil`, `tenant_testing`,
`tenant_waqasmumtaz` — only `tenant_kaufnest` has it, via 019/020/024's
documented KaufNest-only exception to the 2-places rule). This is
**deliberately out of scope for the notifications branch** — reconciling it
would mean deciding whether dropshipping becomes a normal multi-tenant
feature or stays KaufNest-only, which risks the dropshipping feature itself
and needs its own task, not a drive-by fix here.

`tenant_kaufnest` already exists in Project B with all data migrated, RLS +
grants in place, and Phase 3 client routing verified (see
`SAAS_MIGRATION.md` Phase 2/3 checklists). With 005 applied, Phase 4 dynamic
provisioning (`/api/admin/provision-tenant`) is code-complete — see
`src/app/admin/SKILL.md`.

**The table above (not this paragraph) is the authoritative apply-status
list** — every migration marked ⏳ is outstanding, not just 004/007/008 (an
earlier version of this paragraph named only those three, which drifted out
of sync as later migrations were added; see AUDIT_2026-07-24.md §3.3). That
table is itself unverified against the live databases — this repo has no
migration ledger, so "applied" here reflects what *should* have been run,
not a confirmed live check. Confirm on the actual Project A/B databases
before treating any specific migration as safely skippable. All ⏳ entries
are additive/idempotent and safe to run anytime, in file-number order.

**Confirming apply-status is no longer guesswork** — `.mcp.json`'s
`supabase-data`/`supabase-control` servers (read-only) can query
`information_schema.columns`/`information_schema.tables` directly against
both live projects. E.g. to confirm migration 025 is applied to a given
tenant schema, check whether `<schema>.profiles` has a `status` column.
Prefer this over updating this table from memory/assumption.

## Apply order (for a fresh Project B, disaster recovery)

1. `001_init.sql`
2. `002_inventory_and_vat.sql`
3. `003_add_order_status.sql`
4. `005_tenant_provisioning.sql` (defines `provision_tenant_schema`, `set_user_tenant`)
5. `006_bootstrap_tenant_kaufnest.sql` (provisions `tenant_kaufnest`, migrates data)
6. `004_performance_indexes.sql` (adds the 6 growth indexes — also baked into
   `provision_tenant_schema()` for any tenant provisioned by step 4/5, but
   `tenant_kaufnest` was provisioned by 006 *before* 004 existed, so it needs
   this run separately)

For new tenants created via Phase 4 (`/api/admin/provision-tenant` →
`provision_tenant_schema(schema_name)`), steps 4/5/6 above are all baked into
one function call — no separate migration needed.

## The "2 places" rule for schema changes

Any change to `sales`/`purchases`/`expenses`/`products`/etc. that should apply
to **every** tenant (existing and future) touches **exactly two places**:

1. **`provision_tenant_schema()`** in `005_tenant_provisioning.sql` — so every
   *future* tenant gets the change from schema creation.
2. **A new migration that calls `run_on_all_tenant_schemas`** — applies the
   same DDL to every already-provisioned `tenant_%` schema automatically:

```sql
SELECT public.run_on_all_tenant_schemas($$
  ALTER TABLE {{schema}}.sales
    ADD COLUMN IF NOT EXISTS my_col numeric(12,2) CHECK (my_col >= 0);
$$);
```

**Never write `ALTER TABLE tenant_kaufnest.*` directly in a new migration.**
With multiple live tenants (see the named list at the top of this file —
that's the source of truth; don't repeat a specific count here, it drifts),
hardcoding one schema name leaves all others stale.
`run_on_all_tenant_schemas` discovers every `tenant_%` schema at runtime, so
adding a new tenant (via `/api/admin/provision-tenant`) is automatically
included in all future migrations.

## Using `run_on_all_tenant_schemas`

Install once by applying `012_tenant_migration_helper.sql`. Then every
subsequent migration that touches tenant tables uses the helper:

```sql
-- Good — applies to all live tenants
SELECT public.run_on_all_tenant_schemas($$
  ALTER TABLE {{schema}}.company_profile
    ADD COLUMN IF NOT EXISTS new_field text;
  CREATE INDEX IF NOT EXISTS idx_{{schema}}_sales_new
    ON {{schema}}.sales (new_field);
$$);

-- Bad — only updates one tenant
ALTER TABLE tenant_kaufnest.company_profile ADD COLUMN IF NOT EXISTS new_field text;
```

**Rules for the SQL string you pass:**
- Use `{{schema}}` as the placeholder — substituted with the raw schema name
  (e.g. `tenant_kaufnest`), unquoted, so it works in both table references
  and object names (index names, trigger names).
- Every statement must be idempotent (`IF NOT EXISTS`, `CREATE OR REPLACE`,
  `DROP … IF EXISTS`) — migrations can be re-run safely.
- For `CREATE TABLE` with FK references, use `{{schema}}.profiles(id)`.
- For RLS policy names: use `DROP POLICY IF EXISTS "…" ON {{schema}}.table`
  before `CREATE POLICY`, since `CREATE POLICY` has no `IF NOT EXISTS`.

## Index rationale (004_performance_indexes.sql)

`sales` (orders), `purchases`, and `expenses` are the fastest-growing tables.
`src/app/dashboard/layout.tsx` fetches each with
`.order("date", { ascending: false }).limit(100)`, and
`src/lib/utils/filters.ts` (`SalesFilters`/`ExpenseFilters`/`PurchaseFilters`)
already define `status`/`category`/`vendor`/`created_by`-style filters applied
client-side. The new indexes prepare for pushing those filters server-side
once `select("*")` over the full table stops being viable:

- `idx_sales_created_by`, `idx_purchases_created_by` — per-user audit/report queries
- `idx_sales_date_status` `(date desc, status)` — "orders in a date range,
  excluding returns" (Overview's `effectiveSales`, Orders' Status filter)
- `idx_purchases_vendor` — Vendor filter in `PurchaseFilters`
- `idx_expenses_category` / `idx_expenses_date_category` `(date desc, category)`
  — Category filter + Overview's Expenses-by-Category breakdown

## Gotchas

- **060's `get_account_ledger` is SECURITY DEFINER, so it masks by section**: amounts and rows always come back (balances must be right), but a row from a section the caller can't View (`current_user_access(<section>) < 1`; expense→expenses, purchase→purchases, payout→payouts, sales→orders) returns the generic label ('Expense'/'Purchase'/'Payout'/'Sales earned') with NULL counterparty/notes/created_by. Movement rows are never masked. Any new source added to `money_account_entries` needs a branch in that mask CASE. `assign_payout_bank(uuid, text)` needs accounts ≥ 2 AND payouts ≥ 2 (it bypasses `platform_payouts` RLS) and only touches payouts in `p_currency` dated on/after the bank's `opening_date` (the 1-arg version is dropped first). `validate_paid_from_account` also requires accounts ≥ 2 to set/clear `paid_from_account_id` (`MONEY_ACCOUNTS_ACCESS`), except when `auth.uid()` is NULL or for the eBay-balance default on an `ebay:` expense. Platform accounts can't be archived (`MONEY_PLATFORM_ARCHIVE_LOCKED`). `get_account_balances` also returns `contributed`/`withdrawn` (movement out/in) for the partner split.
- **`money_account_entries`, `get_platform_running_balance`, `get_account_ledger` and `get_account_balances` are owned by 062's installer (`install_sale_shipping_paid_from`).** 061 added the direct-sale branch, 062 copies that body and adds the shipping rule/branch. Re-running `install_money_accounts` or `install_sale_paid_into` alone silently drops those changes (direct sales vanish from bank balances, self-paid shipping comes back off the platform balance), so always run them in order 060 → 061 → 062 — 005 does. A future change to any of the four goes in a new installer step that copies 062's bodies.
- **`get_expenses_overview` is owned by 060's installer (`get_platform_running_balance` moved to 062's, see above)** — a future change to either goes in a new installer step, not in 045/054. `money_accounts.kind`/`platform` are immutable after insert (trigger raises `MONEY_ACCOUNT_KIND_LOCKED`); a column GRANT can't enforce this because 005's default privileges grant full table UPDATE.
- **`get_sales_overview`, `sales_validate_paid_into` and `sales_validate_shipping_paid_from` are owned by 063's installer (`install_shipping_paid_from_fixes`).** Re-running 053, 061 or 062 alone drops 063's fixes; run 063 after them (005 does). A future change to any of the three goes in a new installer step that copies 063's bodies.
- **Totals RPCs are wrapped (055).** Edit `<name>__impl`, not `<name>`. A
  migration that `CREATE OR REPLACE`s `<name>` replaces the guarded wrapper
  with an unguarded invoker function — re-run
  `SELECT public.install_section_permissions('<schema>')` via
  `run_on_all_tenant_schemas` in the same migration. **Any new tenant table
  needs a policy block in `install_section_permissions`**, or it keeps
  whatever policy its own migration created.
- **057 needs 056 applied first** — 057's redefined `get_sales_summary`
  references `s.connection_id`, which 056 adds; applying 057 to a tenant
  without it fails. The per-user level rule lives ONCE, in 055's
  `user_access_base(p_user, p_section)` (service-role/definer only, no
  tenant-member check); 055's `current_user_access_base` calls it with
  `auth.uid()` behind `is_tenant_member()`, and 057's
  `user_section_level(p_user, p_section)` is a plpgsql wrapper over it
  (without the listings/messages dependency rule). Being plpgsql, the wrapper
  can be created before 055's objects exist (`provision_tenant_schema()` runs
  057's installer before 055's) and fails closed (0) while
  `user_access_base` is missing — i.e. until 055 is re-applied, no dispatcher
  is ever notified.
  The only percent sign inside 057's `format()` bodies is the doubled one in
  `sales_dispatch_notify`'s `RAISE WARNING` (format() collapses it).
- **Summary RPC `p_pattern` arrives pre-wrapped in wildcards from
  `ilikePattern()`.** Never put a literal `%` in a function body that is
  mirrored into `005` via `format()` — `format()` treats any `%` outside the
  `%1$I` placeholder as its own substitution and errors or corrupts the SQL.
  `050_table_summary_functions.sql`'s three functions rely on this: the
  caller (`ilikePattern()` in `src/lib/utils/filters.ts`) already wraps the
  search term in `%...%` and backslash-escapes any literal `%`/`_`/`\`/`"`
  in it, so the SQL itself only ever does a plain `ILIKE p_pattern` with no
  `%` of its own.
- **`company_profile` needs an INSERT policy for upsert**: the settings page
  uses `.upsert()` which fires INSERT when no row exists. `company_profile`
  originally only had SELECT + UPDATE policies — the INSERT policy was missing,
  causing "new row violates row-level security". Fixed in
  `014_company_profile_insert_policy.sql` and baked into
  `provision_tenant_schema()`. Any table that accepts `.upsert()` from the
  client needs both UPDATE and INSERT policies.
- **`run_on_all_tenant_schemas` must exist before you call it**: apply
  `012_tenant_migration_helper.sql` first, then run any migration that uses
  it. If you paste both in one SQL editor session, put the function definition
  before the `SELECT … run_on_all_tenant_schemas(…)` call.
- **`run_on_all_tenant_schemas` only covers existing schemas**: it reads
  `information_schema.schemata` at call time. New tenants provisioned
  *after* the migration runs already get the change because it's baked into
  `provision_tenant_schema()` (place #1 of the 2-places rule). No manual
  follow-up is needed for new tenants.
- **`run_on_all_tenant_schemas` is `SECURITY DEFINER`**: it runs as the
  function owner (`postgres` / `supabase_admin`), which can ALTER tables in
  all tenant schemas. Do not use it for DML (INSERT/UPDATE/DELETE) — DDL only.
- **PostgREST 42501 "permission denied for schema"**: `CREATE SCHEMA` grants
  nothing by default. Every new schema needs `GRANT USAGE ON SCHEMA ...` +
  table/sequence grants + `ALTER DEFAULT PRIVILEGES` for
  `anon, authenticated, service_role` — this check happens *before* RLS, so
  correct RLS policies alone aren't enough. `provision_tenant_schema()`
  section 7 does this for every tenant. **Project A's `control` schema
  (001_schema.sql) had the same gap** — `control-plane/002_grants.sql` fixes
  the `42501 permission denied for schema control` error
  `createControlClient()` hits in `src/app/admin/layout.tsx` and
  `src/app/api/admin/*` until it's applied.
- **"Exposed schemas" allowlist**: any schema accessed via `db.schema`/`.schema()`
  must also be listed in Project B's Project Settings → API → Data API
  Settings → Exposed schemas, or PostgREST rejects the request with 404/406.
  `tenant_kaufnest` is already listed; new tenants get added automatically by
  `/api/admin/provision-tenant` via `addExposedSchema()`
  (`src/lib/supabase/managementApi.ts`, Management API) — see
  `src/lib/supabase/SKILL.md`.
- **JWT refresh after `tenant_schema` stamp**: `set_user_tenant()` writes
  `app_metadata.tenant_schema`, but existing sessions only pick it up on their
  next JWT refresh (log out/in). Until then `is_tenant_member()` denies them.
- **`is_tenant_member()`**: every per-schema RLS policy requires
  `<schema>.is_tenant_member()` (checks
  `auth.jwt() -> 'app_metadata' ->> 'tenant_schema' = '<schema>'`) — without
  it, an authenticated user from a *different* tenant could read this schema's
  tables via `db: { schema: <other_schema> }`.
- **`CREATE INDEX CONCURRENTLY`**: cannot run inside a transaction block. The
  Supabase SQL editor wraps multi-statement pastes in a transaction, so for
  tables that have already grown large, paste each `CREATE INDEX CONCURRENTLY`
  statement individually instead of running the whole file.
- **`provision_tenant_schema()` is safely re-runnable for the same
  `schema_name`**: tables/indexes use `IF NOT EXISTS`, functions use
  `CREATE OR REPLACE`, triggers use `CREATE OR REPLACE TRIGGER` (PG14+), and
  section 5 now drops any existing policies on `schema_name` (via
  `pg_policies`) before recreating them — `CREATE POLICY` itself has no
  `IF NOT EXISTS`/`OR REPLACE`. This means retrying `/admin` → "Add Tenant"
  with the same slug after a partial failure (e.g. erroring at the
  invite/exposed-schema step) won't hit `policy ... already exists`. Step 2's
  `company_profile` seed in `provision-tenant/route.ts` is also retry-safe — it
  checks for an existing row before inserting, so a retry that got past step 2
  last time won't create a duplicate.
- **`set_tenant_search_path` was removed** — never used by app code (every
  client passes `db.schema`/`.schema()` instead, see
  `src/lib/supabase/SKILL.md`). Don't recreate it.
- **`notifications_select` (028) has NO automatic super_admin bypass.**
  Unlike some other tables in this schema, the policy is a flat
  `current_user_role() = any(visible_to_roles) OR (required_permission ...
  has_override)` — there is no `OR current_user_role() = 'super_admin'`
  fallback. Every trigger that inserts into `notifications` (029) must list
  `'super_admin'` in its own `visible_to_roles` array explicitly, or a
  platform owner sees nothing for that notification type. All three current
  triggers (`notify_sale_created`, `notify_purchase_created`,
  `notify_message_received`) do this correctly — check it again if you add a
  fourth.
- **Notification trigger inserts swallow ALL errors, silently.** Every
  function in `029_notification_triggers.sql` wraps its `insert into
  notifications` in `exception when others then null;`. This is deliberate —
  a broken notification write must never abort the `sales`/`purchases`/
  `ebay_messages` insert that triggered it — but it also means a
  misconfigured trigger (bad column, RLS regression, etc.) fails completely
  invisibly: no error in the client, no row in `notifications`, nothing in
  Postgres logs beyond what `get_logs` would show if you went looking. If
  notifications mysteriously stop appearing for one event type, check the
  trigger function directly (e.g. via `supabase-data`'s `get_logs`) rather
  than assuming the client-side code is at fault.
- **Advanced inventory uses a shared installer, not duplicated DDL.** `047`
  defines `public.install_advanced_inventory(schema)`; `048` and
  `provision_tenant_schema()` both call it. To change the feature, edit the
  installer and re-run it on every tenant with
  `SELECT public.run_on_all_tenant_schemas($$ SELECT public.install_advanced_inventory('{{schema}}'); $$);`
  — never copy its SQL into 005. Inside its `format($sql$ … $sql$)` strings a
  literal `%` breaks `format()`; build messages with `||`. It is not an RPC —
  EXECUTE is revoked from PUBLIC/anon/authenticated.
- **Changing an installer RPC's `RETURNS TABLE` shape needs `DROP FUNCTION
  IF EXISTS` first — `CREATE OR REPLACE FUNCTION` cannot change a function's
  return type.** `install_advanced_inventory` is re-run idempotently on
  every tenant (above), so if a future change alters one of its RPCs'
  `RETURNS TABLE (...)` column list/types (e.g. `inventory_stock_by_location`
  gaining a column), the installer body must `DROP FUNCTION IF EXISTS
  {{schema}}.the_function(arg_types...)` before the `CREATE OR REPLACE` —
  otherwise re-running the installer on an already-provisioned tenant errors
  instead of silently updating the function.
- **A bare `%` anywhere inside a `format($sql$ … $sql$)` body breaks it —
  including in `LIKE`/`ILIKE` patterns and in SQL comments.** `005`'s
  `provision_tenant_schema()` builds almost everything with `format()`, so
  mirrored code copied from a `run_on_all_tenant_schemas` migration (which
  uses `replace()` and tolerates `%`) must have every `%` doubled to `%%`
  (`'%%ebay%%'`). The failure only shows when a tenant is provisioned, not
  when `005` is applied — this is how #105 silently broke every signup.
- **Trigger/SQL tests run against live Project B safely**: execute 047 (only
  defines the installer), then `supabase/tests/advanced_inventory.test.sql`.
  It provisions `tenant_zz_invtest`, asserts, and raises `INV_TESTS_PASSED`
  to roll everything back — that error is the pass signal.
- **`notifications_select` is owned by 055** — any new visibility rule goes in 055's installer, never in a later migration, because 055 drops and recreates every notifications policy each run.
