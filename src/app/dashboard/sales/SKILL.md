---
name: sales-feature
description: Work on the Sales dashboard feature (list, add/edit/delete sales records, invoices) at src/app/dashboard/sales — use when the task mentions sales, sale records, or the /dashboard/sales route.
---

# Working on the Sales feature

This feature is fully colocated under `src/app/dashboard/sales/`. Read
`CLAUDE.md` in this folder first — it explains the file map and the
Supabase-write → slice-update → audit-log data flow every mutation follows.

## Minimal file set for common changes

- **Move an Orders column between the main row and the expanded panel**:
  `page.tsx` only. Toggle `detail: true` on the column object (and drop its
  `sortValue` when it becomes detail, because detail columns aren't sortable).
  Fee breakdown copy and maths: `_lib/feeBreakdown.ts` (+ test).
  Don't give a detail column's `render` its own text color/size — the
  shared panel (`DataTable.tsx`) styles labels strong and values muted, and
  a hardcoded `text-(--color-text-base)` overrides that. Only exception: a
  multi-line breakdown's total (Fees' "Total" amount) may use `text-strong`.
- **Add/change order-detail page content**: `[id]/page.tsx` only. For net-proceeds
  or gross-profit formula changes also touch `_components/orderMath.ts` + its test.
- **Change the Cost of Goods / Gross Profit / "Fulfilled from" block**
  (Phase 3 Task 6, 2026-09-26): the FIFO-vs-linked-purchase precedence rule is
  `resolveOrderCogs`/`grossProfitFromCogs` in `_components/orderMath.ts` (+
  its colocated test) — change the precedence there, TDD (test first). The
  rendering itself (which label, whether the "View purchase record →" link
  shows, the "Fulfilled from" row) lives in `[id]/page.tsx` only. See
  "Gotchas — FIFO cost of goods" below before touching either.
- **Wire the Download Invoice button** (Phase 5 — DONE): `[id]/page.tsx` — the
  button now calls `handleDownloadInvoice()` which calls `generateOrderInvoice(sale,
  companyProfile)` from `@/lib/utils/generateInvoice`. `companyProfile` is read from
  `useAppSelector((s) => s.companyProfile.profile)` (hydrated by the dashboard
  layout). Button stays disabled only while `companyProfile` is null.
  - Per-order invoice recipe lives in `generateInvoice.ts → generateOrderInvoice`.
    Uses `invoiceNumberFor` (deterministic, id-based) and `computeOrderInvoiceTotals`
    from `invoiceMath.ts`. Logo is fetched async before `addHeader` is called and
    passed as a pre-resolved `logoDataUrl` string parameter.

- **Add/change a field on a sale**: `_components/AddSaleModal.tsx` (create form),
  `_components/EditSaleModal.tsx` (edit form + before/after audit diff),
  `_store/salesSlice.ts` only if the shape stored in Redux changes, and
  `src/types/index.ts` for the `Sale` type. Also check `page.tsx` if the field
  needs to render in the table or be filterable (`lib/utils/filters.ts`).
  **Also update `_components/importFormats.ts`** if the new field should be
  importable — add an `ALIASES` entry (EN + German header names), a `col(...)`
  to each format's `columns`, template headers/example, and validation in
  `validateRowForFormat()`. The modal itself rarely needs to change.
- **Add/change an order status**: `_components/orderStatus.ts` (`ORDER_STATUSES`
  preset list + `statusLabel`/`isPresetStatus`) and its colocated test. Also
  check `StatusBadge` in `src/components/ui/Badge.tsx` for a variant mapping if
  you add a new preset that should render with a non-default color.
- **Change the shipping-label-generation modal (rates/buy flow)**:
  `_components/GenerateLabelModal.tsx` only — it's a self-contained
  fetch-driven two-step modal (`POST /api/shipping/rates` then `POST
  /api/shipping/buy`, both under `src/app/api/shipping/`), no Redux slice of
  its own. Package-dimension/weight fields live in step 1's `<form
  id="generate-label-form">`; rate list rendering lives in step 2. Types
  (`EasyPostRate`, `Shipment`) and the EasyPost wrapper live in
  `src/lib/shipping/` — not this folder. As of 2026-09-06 (Task 6) the
  component is wired into `[id]/page.tsx`'s Shipping card (Task 7,
  2026-09-06) — see "Gotchas — detail page" below for the role-gate
  selector's hooks-ordering constraint. As of 2026-09-07 this modal/flow is
  reachable only when `state.currentUser.shippingLabelsEnabled` is true —
  the plain-label fallback (`src/lib/shipping/generatePlainLabel.ts`) has
  no modal at all, it's a direct `onClick` call, same shape as "Download
  Invoice".
- **Change the plain PDF shipping label** (shown while a tenant's
  `shipping_labels_enabled` flag is off): `src/lib/shipping/generatePlainLabel.ts`
  only — a self-contained `jsPDF` renderer, no modal, no Redux slice, no API
  route. Reuses `addressFromCompanyProfile`/`addressFromSale` from
  `src/lib/shipping/addressMappers.ts` unchanged; do not duplicate their
  validation logic here.
- **Add/change an Orders summary tile**: `_lib/salesSummaryTiles.ts` (+ its
  colocated test) — plus SQL in `050_table_summary_functions.sql` **and**
  `005_tenant_provisioning.sql` if the tile needs a new aggregate column
  from `get_sales_summary`. A new filter must also be added to
  `_store/salesFilterParams.ts` AND the 050/005 SQL, or the tiles and the
  table will silently disagree about which rows are included.
- **Change list/filter/table behavior**: `page.tsx` only.
- **Change server-side filter pushdown logic**: `_store/salesSlice.ts` →
  `fetchSalesPage` thunk. Filters map: `preset`/`dateFrom`/`dateTo` →
  `gte/lte("date", ...)`, `platform` → `eq("platform", ...)`,
  `currency` → `eq("currency", ...)`, `status` → `eq("status", ...)`,
  `account` → `eq("connection_id", ...)` or `.is("connection_id", null)` for
  `UNASSIGNED_ACCOUNT`.
- **Add/change a filter dimension**: `SalesFilters`/`DEFAULT_SALES_FILTERS`/
  `isDefaultFilters`/`filterSales` (`lib/utils/filters.ts`) +
  `_store/salesFilterParams.ts` (+ test) + BOTH pushdown sites
  (`fetchSalesPage` and `handleExport`) + `get_sales_summary`'s matching
  trailing arg in a migration. Missing one makes the table, tiles and export disagree.
- **Change pagination defaults** (page size, etc.): `src/lib/utils/pagedQuery.ts`
  (`DEFAULT_PAGE_SIZE`) — affects all features once they adopt this pattern.
- **Change reducer logic**: `_store/salesSlice.ts` + its test.
- **Change export columns**: `handleExport()` in `page.tsx` — edit the `headers`
  array and the row-mapping lambda. Its filter predicates come from
  `salesFilterParams(filters)` (2026-09-27 final-review fix — it used to
  hand-roll its own `.gte/.lte/.eq/.or` block, including an invalid
  `"0000-00-00"`/`"9999-99-99"` custom-range fallback, which could drift from
  `fetchSalesPage`); don't reintroduce a second filter-building block here —
  change `_store/salesFilterParams.ts` instead.
- **Change import validation / accepted columns / header aliases / add a new
  import format**: `_components/importFormats.ts` only (pure registry —
  `IMPORT_FORMATS`, `ALIASES`, `validateRowForFormat`). Extend
  `importFormats.test.ts` in the same commit. Locale parsing primitives
  (decimal commas, German dates, delimiter detection) live in
  `src/lib/utils/localeParse.ts` and `src/lib/utils/csv.ts`.

- **Add or change a shipping-address field**: `supabase/migrations/041_sales_shipping_address.sql` +
  `supabase/migrations/005_tenant_provisioning.sql` (schema), `src/types/index.ts`
  (the `Sale` type), `src/lib/integrations/mapToSale.ts` (eBay sync mapping),
  `_components/AddSaleModal.tsx` + `EditSaleModal.tsx` (manual entry),
  `[id]/page.tsx` (display).
- **Change eBay order status push-back** (shipped/cancelled → eBay): the four
  touch points are `_components/EditSaleModal.tsx` (the trigger + the
  Carrier/Tracking fields), `[id]/page.tsx` (the Retry row),
  `src/app/api/integrations/ebay/orders/[saleId]/sync-status/route.ts` (the
  server side), and `src/lib/utils/filters.ts` →
  `isEbayIntegrationSyncedSale` (the eligibility predicate both ends share).
  Full contract in `src/lib/integrations/SKILL.md`'s "eBay order status
  push-back" section; see the gotchas below before changing any of it.
- **Change the "Fulfilled from" location field or its shortage/dropship
  warning** (advanced inventory, Business plan, Phase 3 Task 5): pure logic
  in `_components/fulfillmentLocation.ts` + its colocated test
  (`suggestedFulfillmentLocationId`, `fulfillmentStockWarning`,
  `fulfillmentWarningText`); the field itself in
  `_components/FulfillmentLocationField.tsx`; wiring in
  `_components/AddSaleModal.tsx`/`EditSaleModal.tsx` (`tracksStock` +
  `fulfillment` state). See "Gotchas — advanced inventory fulfillment
  location" below before touching any of it.

## Test command

`npx jest dashboard/sales` — runs `_store/salesSlice.test.ts` and
`_components/orderMath.test.ts` (and any other `*.test.ts` colocated here,
including `_components/fulfillmentLocation.test.ts`).
The push-back eligibility predicate is tested with the shared filters:
`npx jest lib/utils/filters`.

## Gotchas — eBay order status push-back

Four traps, all found in the 2026-09-04 final review of the feature and all
fixed — don't reintroduce them:

- **Reconcile Redux after the sync, or the Retry row is invisible.** The
  sync-status route writes `ebay_sync_error`/`ebay_fulfillment_id`/
  `ebay_synced_at` server-side, *after* `EditSaleModal`'s own
  `.update().select()` has already returned the pre-sync row. `[id]/page.tsx`
  renders `storeVersion ?? fetchedSale` and never re-fetches once a store
  version exists, so whatever Redux holds is what the user sees. Both call
  sites therefore end with `const fresh = await fetchSaleById(sale.id); if
  (fresh) dispatch(updateSale(fresh));` — unconditionally, success and
  failure. Failure is what makes the Retry row appear; success is what clears
  a stale error from a previous attempt.
- **Never re-inline `platform === "ebay" && external_order_id`.** Use
  `isEbayIntegrationSyncedSale` (`lib/utils/filters.ts`). A CSV-imported eBay
  row passes the naive check but has no `":"` line-item suffix, so the route
  would use the whole id as both `orderId` and `lineItemId` and eBay would
  reject it every single time — while the user was still forced through the
  required Carrier/Tracking fields. The predicate is in `lib/utils/` and not
  `lib/integrations/` on purpose: `EditSaleModal` is a Client Component and
  the project verifier BLOCKS `@/lib/integrations/*` imports from `"use
  client"` files (the existing `ebay/carriers` import there only survives via
  a `// verifier:allow server-module-in-client` comment on the line above it).
- **A 403 writes nothing server-side.** `requireIntegrationAdmin()`
  (= `requireSectionAccess("integrations", 2)`, 055) runs before the route
  touches the row, and an accountant's default Integrations level is 0 while
  Orders: Edit (which opens the modal) is their default. So
  `EditSaleModal` writes `ebay_sync_error` from the client on *any* sync
  failure — otherwise an accountant's status change silently never reaches
  eBay and leaves no trace for an admin to retry.
- **`createShippingFulfillment` is not idempotent on eBay's side.** eBay
  allows several fulfillments per order (partial shipments), so a retry after
  "eBay call succeeded, local DB write failed" double-ships the order with no
  error. The route short-circuits on `status === "shipped" &&
  sale.ebay_fulfillment_id` and only re-runs the local write. The `cancelled`
  branch has no equivalent key and deliberately no guard.
- Related: `tracking_number`/`shipping_carrier` are only overwritten by a save
  that sets the order TO `"shipped"`. Any other status passes the existing
  values through — nulling them on the normal shipped → delivered step erased
  the record of what was pushed to eBay while `ebay_fulfillment_id` survived.

## Gotchas — buyer shipping address

- **Pre-existing eBay orders never backfill their address on a later
  re-sync.** `mergeImportedSale`'s ownership rule for these nine fields is
  inverted from most others: existing wins over incoming, always — it can't
  tell "user cleared it" from "never captured", so an existing `NULL` beats
  an incoming real value every time. An order imported/synced before
  migration `041_sales_shipping_address.sql` landed has `NULL` in all nine
  columns and will keep it forever, no matter how many times it's re-synced.
  Only orders synced AFTER 041 landed get an auto-captured address; older
  ones need the address filled in by hand via Edit Order.
- **Editing a sale writes these nine fields into the audit log's before/after
  snapshot whenever they're set** — same full-snapshot pattern
  `EditSaleModal` already used for every other field before this feature, not
  a new pattern. The consequence is new, though: a buyer's name, address,
  phone, and email now accumulate in `audit_logs.metadata` on *every* edit of
  that order, not just edits that touch the shipping section. This changes
  the audit table's data-protection profile — a GDPR erasure request against
  a buyer now needs to consider audit rows too, not just the `sales` row.

## Gotchas — fee fields

- `shipping_cost`, `shipping_charged`, `advertising_fee`, `platform_fee` are
  all `number | null`. Empty string in form state → `null` before the DB
  write (never `0`). This is the same pattern as `vat_rate`/`vat_amount`.
- `EditSaleModal` auto-opens the "Fees & shipping" section when the existing sale has
  at least one fee non-null (checked in the `showFees` initializer).
- Import validation lives in `validateRowForFormat()` in the pure
  `_components/importFormats.ts` (unit-tested in `importFormats.test.ts` and
  `ImportSalesModal.test.ts`); the modal only orchestrates file reading, the
  dedup query, and inserts.
- The Orders expanded-row "Fees" field (`_lib/feeBreakdown.ts`) lists
  `shipping_cost`, `advertising_fee` and `platform_fee` separately, plus their
  sum (seller costs). `shipping_charged` is not in the sum. It's the
  buyer-facing amount and appears only in the CSV export.
- **`005_tenant_provisioning.sql`'s `sales` CREATE TABLE was missing all four
  fee columns until 2026-08-27, despite all four being live on every existing
  tenant.** `010_order_fees.sql` added the first three via
  `run_on_all_tenant_schemas` (after `027_reconcile_tenant_drift.sql` fixed
  `010`'s own original bug — it had hardcoded `tenant_kaufnest` instead of
  using `run_on_all_tenant_schemas`), but nobody updated `005`'s CREATE TABLE
  template alongside either fix, so a tenant provisioned any time between
  `010` and this fix would have been provisioned WITHOUT them. Found while
  adding `platform_fee` (035) — checking `005` before adding a new fee column
  is what surfaced it. Confirmed live via direct query that all 5 tenants
  already had the first three (so `010`/`027` themselves were fine, just
  `005`'s template was stale) before fixing `005` alongside `035`. **If you
  add a 5th fee column, add it to BOTH the new migration's
  `run_on_all_tenant_schemas` call AND `005`'s `sales` CREATE TABLE — this is
  exactly the gap that bit this column family twice.**
- `_components/FeeAmountOrPercentField.tsx` computes the percent-mode amount
  via `computeFeeFromPercent(itemTotal, pct)` (`lib/utils/currency.ts`),
  where `itemTotal` is `qty × unit_price` — confirmed with the user
  explicitly rather than assumed, since "% of the order" is genuinely
  ambiguous (item total only, vs. item + shipping). If a future request
  wants the shipping-inclusive base, that's a one-line change to what gets
  passed as `itemTotal` in both modals, not a change to the component or
  `computeFeeFromPercent` itself.

## Gotchas — CSV import formats (German support)

- **Marketplace (2026-09-28, migration 052).** `normalizeMarketplace`
  (`lib/utils/marketplace.ts`) is the only way a marketplace is written.
  Amazon's VAT report column is `MARKETPLACE`; do **not** alias
  `SALES_CHANNEL` — it holds `AFN`/`MFN`. The generic format keeps folding
  `platform: amazon.de` → `amazon` but now ALSO stores `amazon.de` as the
  marketplace; an explicit `marketplace` column wins.
- **Re-import backfills marketplace (2026-09-28).** The duplicate
  pre-check now reads `id, marketplace` and `markExistingOrders`
  (`_components/marketplaceBackfill.ts`) plans a `backfill` for matched
  sales whose marketplace is null. Those rows stay "order already exists"
  but count toward `canImport`, so an all-duplicates re-import is still
  importable. The UPDATE carries `.is("marketplace", null)` — a stored
  value is never overwritten.
- **`Versandkosten` maps to `shipping_charged`** (what the buyer paid — I6), NOT
  `shipping_cost`. Seller-side shipping needs an explicit `shipping_cost` /
  `versandkosten_bezahlt` header. Don't "fix" this mapping without reading
  IMPORT_PLAN.md decision I6.
- **Encoding fallback**: `readFileText()` in `ImportSalesModal` reads UTF-8 first
  and re-reads as `windows-1252` when the decode contains `�`. German Excel CSVs
  are usually windows-1252; don't remove the fallback.
- **Duplicate pre-check chunks `.in()` at 200 ids** (`IN_CHUNK`) — Supabase/
  PostgREST URLs break on very long `in()` lists. Keep chunking if you touch it.
- **Skipped ≠ error**: rows marked `skipped` (order already exists / duplicate in
  file) don't block the import; rows with `error` do. `canImport` requires zero
  errors AND at least one *actionable* row — `importable.length > 0 ||
  refundCount > 0`, since a refunds-only file has no importable rows at all
  (see the refunds-only gotcha below).
- **Never derive numbers with `parseFloat` in import code** — always
  `parseLocaleNumber` (`"9,99"` would silently become `9`). Same for dates:
  `parseFlexibleDate`, never a bare regex.
- The delimiter is auto-detected per file (`detectDelimiter` in
  `lib/utils/csv.ts`) — affects the purchases/expenses imports too, since they
  share `parseCsvText`.

## Gotchas — date-order detection

- `10-04-2026` is ambiguous. The importer used to assume day-first for every
  `N-N-YYYY` string; a month-first file therefore imported every date whose
  day was 1–12 wrongly, with no error. That mis-dated 145 live orders in
  `tenant_k2_textil` — they landed on the 4th of twelve different months.
  `detectDateOrder` now decides from file evidence instead.
- **The 145-row incident was a PARTIAL rewrite, and per-value evidence alone
  cannot catch it.** Excel converted the cells it could read as US dates (both
  fields ≤ 12) to `04/09/2026` and left the rest as `30-04-2026` text. The
  flipped cells have both fields ≤ 12 by construction, so they never produce
  month-first evidence — `detectDateOrder`'s evidence-only conflict check is
  structurally blind to this shape of corruption. The tell is that the
  surviving and flipped cells use **different separators**. `detectDateOrder`
  therefore also refuses the file outright when the date column mixes `/` and
  `-` (`conflict.kind === "separator"`), independent of what the per-value
  evidence says. Don't remove or weaken this check thinking the evidence
  conflict already covers it — it doesn't, that's the whole reason it exists.
- `conflict` is now `{ kind: "evidence" | "separator"; sampleA: string;
  sampleB: string }` (was `{ dayFirstSample, monthFirstSample }`). For
  `"evidence"`, `sampleA`/`sampleB` are the day-first/month-first samples
  respectively (same meaning as before, renamed). For `"separator"`, they're
  just two real values using the two different separators found.
  `ImportSalesModal.tsx` builds a different error message per `kind` — the
  separator one explicitly says a spreadsheet tool likely rewrote part of the
  file. Both callers of `detectDateOrder().conflict` were audited (grep
  confirms `ImportSalesModal.tsx` is the only one outside the module) when
  this shape changed.
- A dot-separated date (`15.01.2024`) is ALWAYS day-first, even when the
  detected order is `mdy`. `DD.MM.YYYY` is the German convention and
  `MM.DD.YYYY` does not occur, so `parseFlexibleDate` deliberately ignores
  `order` for them. Because of this, `hasOrderSensitiveDate` (`localeParse.ts`)
  returns `false` for a file whose dates are ALL dot-separated — in that case
  `ImportSalesModal` disables the whole Date-format `<select>` (rather than
  leave "Month first" as a silent no-op) and shows a one-line explanation.
- **The ambiguous-case hint shows a real, parsed example, not a "check the
  preview" pointer** — the modal has no row preview to check. `firstAmbiguousDate`
  (`localeParse.ts`) returns the first file value that is genuinely
  order-ambiguous; the modal parses it with whatever order will actually be
  applied and renders `"<value>" will be imported as <D Month YYYY>.` If you
  add a real preview table to the modal later, this hint can point at it
  instead, but don't reintroduce a pointer to a UI element that doesn't exist.
- **`parseAndValidate` is guarded against races with a run-id ref**
  (`requestIdRef` in `ImportSalesModal.tsx`). Two rapid format/date-order
  changes each call `parseAndValidate`, and the two results differ ONLY in
  date interpretation — a naive `await` chain can let the slower (now stale)
  call's `setParsed`/`setChecking(false)` land last, silently importing rows
  under the wrong date order while the dropdown shows the newer one. Every
  `setParsed` call after an `await`, and both `setChecking` calls inside
  `markDuplicates` (which now takes the caller's `requestId`), check
  `requestIdRef.current === requestId` first. Keep this guard if you touch
  either function — it's easy to "simplify" away and silently reintroduce the
  race.
- Importing the `.xlsx` directly sidesteps ambiguity entirely **when the
  sheet's date column holds real dates** — `excel.ts` converts those to ISO
  before parsing. It does not help when the cells hold date-formatted text,
  which marketplace exports often do.

## Gotchas — Amazon VAT-report import (`priceColumnsAreLineTotals`/`vatRateIsFraction`)

- **`total_amount` stores the ITEM line total, never the sheet's `total`.**
  `app/dashboard/_lib/aggregateSales.ts:25` computes revenue as `total_amount
  + shipping_charged`, so storing the shipping-inclusive sheet total there
  double-counts shipping. `total` is used only to validate `total ≈
  total_amount + shipping_charged`, then discarded.
- **Amazon's `unit_price` column is optional; when it's absent, back the item
  total OUT of the sheet total** (`sheetTotal - shippingCharged`) — using the
  sheet total raw reopens the same double-count as above. See
  `validateRowForFormat`'s `priceColumnsAreLineTotals` branch in
  `importFormats.ts`.
- **Amazon writes VAT rates as fractions (`0.19`), not percentages.** Scaling
  is driven by the `vatRateIsFraction` format flag, never by the value's
  magnitude — an `if (rate < 1)` check would silently mishandle a genuine
  100% rate.
- **In `classifySkip` the format guard (`if
  (!format.priceColumnsAreLineTotals) return null`) must be the FIRST
  statement.** Putting the blank-row check above it makes `generic` and
  `ebay` silently skip blank rows instead of erroring them — those two
  formats must keep their pre-existing all-or-nothing validation behaviour.
- **`RETURN`/`FC_TRANSFER` are skipped as noise BEFORE field validation**,
  because they legitimately have an EMPTY `date` column (and every other
  required field) — Amazon leaves them blank on those row types. Moving the
  `classifySkip` call after date parsing reintroduces a `Row N: invalid or
  missing "date"` failure on every one of them.
- **`INBOUND` (FBA warehouse shipment) is also in `NON_SALE_STATUSES`**
  (fixed 2026-09-15, real k2_textil report), but unlike `RETURN`/`FC_TRANSFER`
  it DOES carry a `date` and a `quantity`/`unit_price` pair — those describe
  inventory value being shipped in, not a sale. Before this fix the row fell
  through `classifySkip` into full validation, where those columns don't
  reconcile like a real SALE row's do, and failed with `Row N: "unit_price"
  (item line total) or "total" must be a positive number` — blocking the
  whole file until the user manually deleted every INBOUND row.
- **`REFUND` rows are exempt from BOTH duplicate pre-check passes**
  (file-level dupes and the DB `.in()` check in `markDuplicates`) — they
  carry the `external_order_id` of an existing sale by definition, so
  without the carve-out every refund is dropped as "order already exists"
  and the matching path in `handleImport` never runs, making the whole
  feature unreachable.
- **`REFUND` rows have an EMPTY `date` column, exactly like `RETURN` rows
  do** (confirmed against a real April 2026 report row, see
  `importFormats.test.ts`'s "Amazon REFUND rows" describe block). The refund
  parse branch in `validateRowForFormat` therefore runs BEFORE the date
  parse — neither the date parse nor the amazon price branch could run on a
  refund row anyway. Moving the refund check after the date parse
  reintroduces a `Row N: invalid or missing "date"` failure on every REFUND
  line.
- **A refund never becomes a row — it deducts from its matched sale.**
  `data: null` on a `ParsedRow` with `isRefund: true`; two DB constraints
  make a standalone negative row impossible anyway:
  `sales_unit_price_check (unit_price >= 0)` and a non-partial UNIQUE index
  on `(platform, external_order_id)` (every refund shares its order id with
  its own sale).
- **A refund is split across two columns because a SALE's `total_amount`
  holds the item total only** (shipping lives in `shipping_charged`). The
  parsed `refund` carries `amount` (full), `itemAmount`, and
  `shippingAmount`; `itemAmount` is deducted from `total_amount`,
  `shippingAmount` from `shipping_charged`. When `unit_price` is blank on the
  sheet, `itemAmount` is backed out of `amount` using the row's
  `shipping_charged`, mirroring the SALE branch. A row whose parts don't sum
  to the whole (`itemAmount < 0 || itemAmount > amount`) is a row error, not
  reconciled — writing a mismatched deduction would make `refunded_amount`
  unauditable against what was actually subtracted.
- **A refund's reported VAT is usually 0, so VAT is SCALED, not subtracted.**
  Amazon writes `TOTAL_ACTIVITY_VALUE_VAT_AMT = 0` on REFUND lines. Naively
  subtracting it leaves a fully-refunded order at `total_amount 0.06` with
  its original `vat_amount 1.28` — Net renders as −1.22 and €1.28 of VAT on
  €0.06 of goods reaches the Overview VAT Position and the invoice PDF. The
  loop subtracts only a **non-zero** `target.vatAmount` (Amazon's own figure
  is authoritative); otherwise it scales:
  `previous.vat_amount × (nextGross / prevGross)`, gross being
  `total_amount + (shipping_charged ?? 0)`. Guard on `prevGross > 0`, floor
  at 0, leave `null` as `null`. Do NOT "simplify" this into a recomputation
  from `vat_rate`: `vat_amount` is the combined item+shipping figure and the
  two rates can differ (Swedish shipping at 25%), so a single-rate
  recomputation is wrong on mixed-rate orders — scaling preserves the
  blended effective rate.
- **A refunded order's `unit_price` keeps its pre-refund value on purpose.**
  The update touches `total_amount`/`shipping_charged`/`vat_amount`/`status`/
  `refunded_amount` only, so invoices and CSV export show e.g. `8.05 | 0.06`
  on one line. Totals come from `total_amount` and are correct; `unit_price`
  is the price the item sold at. Not a bug — don't back-derive it.
- **A REFUND row must never reach the summary-row heuristic.** `classifySkip`
  detects the trailing "Total" row structurally
  (`!date && !product_name && !quantity`), and a refund has no `date` by
  design — so an export that also blanks product_name/quantity on refund
  lines would classify every refund as `"summary row"` and refunds would
  silently stop working. The `status === "refund"` check is scoped to skip
  *that one heuristic*, deliberately not an early `return null`, so a refund
  in an unsupported currency is still caught by the currency guard below it.
- **Amazon order ids are NOT unique in the sheet** — a multi-line order (one
  line per SKU) repeats the same `order_id`. Refund matching keys on platform
  + `external_order_id` + resolved `product_id`, never `external_order_id`
  alone. **UPDATED 2026-09-17** (`dedupeImportRows.ts`): before this date,
  only ONE line of a multi-line order could ever reach `sales` —
  `idx_sales_platform_external_order_id` is non-partial, and the in-file
  dedupe dropped every line after the first as `"duplicate in file"`. Now
  EVERY distinct-SKU line survives, each stored under a composite
  `external_order_id` of `"${orderId}:${sku}"` (mirroring the composite key
  eBay sync already uses) so none collide on the unique index. This is
  scoped to `platform === "amazon"` ONLY — see that file's doc comment for
  why (a composited eBay row would falsely satisfy
  `isEbayIntegrationSyncedSale`'s `.includes(":")` check). The refund
  matcher composes the identical key from its own `sku` field
  (`ImportSalesModal.tsx`'s refund loop) before querying — a refund against
  the wrong SKU of a multi-line order still correctly resolves nothing
  (product_id mismatch), reported as `refundsSkipped`.
- **Unmatched refunds are skipped, not inserted, AND (2026-09-17) block the
  success toast.** A non-partial UNIQUE index on `(platform,
  external_order_id)` exists in every tenant schema (verified live) — a
  standalone insert for an order id with no matching line raises a unique
  violation and fails the *whole* batch, not just that row, so an unmatched
  refund is never inserted on its own. Unlike the file-level skip reasons,
  this is NOT surfaced as a `ParsedRow.skipped` reason in the pre-import
  preview — matching happens only inside `handleImport`, after the sales
  insert (see "The insert runs BEFORE the refund loop" below) — and any
  unmatched refund now sets `pendingUnmatchedRefunds` state instead of
  immediately finalizing: the modal renders a blocking list of the
  unmatched order ids with an "Import anyway" button
  (`finalizeImportAfterUnmatchedRefunds`) before `onSuccess`/`onClose` fire.
  The sales insert and any matched refunds are already committed by this
  point either way — this is a post-hoc acknowledgement gate, not a
  pre-write block.
- **Refund matching requires a non-null `product_id`** — it's part of the
  match key (see above). Every integrations-synced Amazon order has
  `product_id: null` by design (see `src/lib/integrations/`'s SKILL.md), and
  so does any CSV row whose SKU isn't in inventory. In a tenant that uses the
  eBay/Amazon platform sync, this means **100% of REFUND rows in a CSV
  import skip** as unmatched — not a bug, just a consequence of the match
  key. Before 2026-09-17 this read to a user as "refunds don't work" with
  no explanation; now the blocking "unmatched refunds" dialog at least
  surfaces it, even though it can't explain WHY (the dialog only lists
  order ids, not match-key details).
- **The insert runs BEFORE the refund loop, not after.** An Amazon monthly
  report routinely contains both the SALE and its REFUND in the same file
  (sold 3 April, refunded 24 April). `handleImport` inserts `insertRows`
  first so a same-file refund can match a row that was just committed —
  matching refunds first would silently skip same-period refunds as
  unmatched, since the query would run before the SALE existed.
- **`refunded_amount` is the re-import idempotency marker** — see the
  dedicated gotcha below for what that implies for a second refund on the
  same order.
- **The already-refunded check is a LOOSE `!= null`, not `!==`, on
  purpose.** Migration `031_sales_refunded_amount.sql` is not yet applied to
  any tenant schema — until it is, `previous.refunded_amount` reads as
  `undefined`, and `undefined !== null` is `true`. A strict check would
  silently classify EVERY refund as already-applied and deduct nothing while
  the import still reports success. The loose check falls through to the
  `update` instead, which Supabase rejects for the missing column, surfacing
  a real error on the `updErr` path. **Do not "tighten" this** — it looks
  like a bug fix and is actually the thing preventing a silent no-op.
- **The already-refunded check runs BEFORE the over-refund check.** A fully
  refunded order has `total_amount = 0`; checking the over-refund condition
  first would misreport a harmless re-import as "exceeds the order" instead
  of the correct "already applied".
- **Over-refund is a per-row skip (`refundsExceeded`), not an import abort**,
  using the same `0.02` tolerance the SALE branch reconciles
  `total ≈ items + shipping` with. `total_amount`/`shipping_charged`/
  `vat_amount` are floored at `0` on the write, so a within-tolerance
  overshoot can leave `refunded_amount` up to 2c above what was actually
  deducted — a deliberate, bounded trade against ever writing a negative
  total, which would corrupt every revenue aggregate.
- **On `matchErr`/`updErr` the modal calls `blockRetry()`, clearing
  `parsed`** so the Import button cannot be re-clicked — a retry would
  re-insert the SALE rows already committed earlier in the same run and trip
  the unique index.
- **A refunds-only file is importable.** A REFUND row's `data` is `null`, so
  it's never in `importable` — `canImport` and the Import button's row count
  add `refundCount` (rows with `isRefund && !skipped`) to `importable.length`
  so a refunds-only file doesn't read as "Import 0 rows".
- **The refund loop has no transaction.** It runs after the insert, so by
  the time it starts the insert has already committed. A mid-loop Supabase
  failure (the `matchErr`/`updErr` branches) leaves earlier refunds in the
  *same* loop already committed too, but bails via `blockRetry()` before
  reaching the second batch audit-log write — so the visible state is
  "insert + some refunds applied, no refund-outcomes audit row for any of
  it." Known limitation, not handled.

## Gotchas — FX rate review (currency conversion, 2026-09-17)

- **Import is blocked until every foreign row is converted
  (`hasPendingFxConversion`, `lib/fx/convert.ts`).** Gate on the ROWS, not
  on `fxReviewOpen`: the review step only opens after `/api/fx/rates`
  resolves, and before 2026-11-11 the Import button was live in that window
  — two k2_textil imports (Aug/Sep 2026) inserted SEK amounts as EUR
  (~€12k overstated). The button reads "Fetching exchange rates…" meanwhile.
  Purchases and Expenses use the same gate.
- **`applyRate` converts every money field the row carries** —
  `unit_price`, `shipping_charged`, `shipping_cost`, `advertising_fee`,
  `platform_fee` as well as `total_amount`/`vat_amount`. It used to convert
  only the last two, leaving converted SEK sales with shipping in kronor
  (49.00 SEK summed as €49.00). Add any new money column to
  `EXTRA_MONEY_FIELDS`.
- **The button label reads `fetchingRates`, not `fxPending`.** `fxPending`
  still gates Import, but rows can stay pending for other reasons (e.g.
  `markDuplicates` threw), and the label used to stick on "Fetching
  exchange rates…" then. A row `handleConfirmRates` can't resolve becomes a
  visible row error instead of staying silently unconverted. Skipped rows
  are excluded from that, since the review never listed their currency.
  Every new parse run resets `fetchingRates`, because a superseded run
  returns without clearing it. Same in Purchases/Expenses.
- **`applyRate` derives `unit_price` = converted total ÷ `quantity`** when
  the row has both, so quantity × unit_price stays on total_amount.
- **Amazon gift wrap (`gift_wrap` column, alias
  `total_gift_wrap_amt_vat_incl`) is folded into `shipping_charged`** — only
  when `total` exceeds items + shipping by exactly the gift wrap (±0.02). A
  sheet that already put it into shipping reconciles without it, so it is
  never added twice. With `unit_price` blank, the item total is backed out
  as total − shipping − gift wrap. **Known limit:** with no `unit_price`
  there's nothing to reconcile against, so a sheet that already put the
  gift wrap into shipping gets it counted on the shipping side twice
  (revenue still equals `total`; only the item/shipping split shifts —
  pinned by a test). A bad `gift_wrap` value is a row error. Only the Amazon
  format declares the column (eBay/generic would map it and drop it).
  k2_textil Sep 2026 row 324 (16.39 + 2.99 = 19.38) used to fail "does not
  reconcile".
- **`parseLocaleNumber("0.255")` is 0.255, not 255.** A leading `0.` is
  never a German thousands group — Amazon writes Finland's 25.5 % VAT that
  way and it failed "vat_rate must be between 0 and 100". Other dotted
  3-decimal strings ("1.255") are still read as thousands — that is the
  German rule, not fixed here. Don't "fix" it in `parseExcelBuffer` by
  rewriting number cells: that runs on every column and would change a SKU
  stored as a number (12.345 → "12.3450").
- **`mergeRefundRows` keys by order line only** (platform + order + sku);
  a blank-currency row merges into the line's SEK refund. Two different
  non-blank currencies on one line stay separate.
- **In-file SALE merges round total/vat and re-derive `unit_price`.**
- **In-file SALE merges sum `shipping_charged` too** (`dedupeImportRows`) —
  the second line's shipping used to be dropped.
- **Two-pass row lifecycle — parse recognizes, `applyRate` converts.**
  `validateRowForFormat` (`importFormats.ts`) calls `resolveSheetCurrency`
  (`@/lib/fx/convert.ts`) but does NOT convert a foreign-currency row's
  money fields at parse time — it only sets `ParsedRow.sheetCurrency` to
  the raw ISO code and leaves `data.currency` as the tenant's BASE currency
  with the sheet's UNCONVERTED figures. Conversion happens only in
  `handleConfirmRates` (`ImportSalesModal.tsx`), after the user confirms a
  rate in `<FxRateReview>`. Do not "helpfully" convert earlier — a row
  whose currency matches the base currency must never enter this pipeline
  at all (`sheetCurrency` stays `null`), preserving every existing
  base-currency import byte-for-byte.
- **A recognized ISO code no longer skips or defaults to EUR.**
  `classifySkip`'s currency guard changed from `VALID_CURRENCIES.includes`
  (hard EUR/USD/GBP allowlist) to `isPlausibleIsoCode` (any 3-letter
  shape) — this is the actual fix for the confirmed live bug where 24
  Swedish orders were booked as EUR instead of SEK. Only a genuinely
  garbled currency value (not 3 letters) still skips as "unsupported
  currency".
- **`validateRowForFormat`'s `baseCurrency` param defaults to `"EUR"`,
  not required.** Deliberate: ~69 pre-existing test call sites assumed no
  conversion and would otherwise all need a mechanical 4th argument added
  for zero behavioral change. `ImportSalesModal.tsx` (the real caller)
  always passes the tenant's actual base currency explicitly.
- **The FX rate fetch (`/api/fx/rates`) is a genuine async gap inside
  `parseAndValidate`** — a format/date-order change or a new file
  selection while it's in flight must be discarded, not applied. See the
  `isCurrent()` staleness guard at the top of that function.
- **Manual-mode rates have no per-row date** — `resolveRowRate` dates a
  manual entry as the ROW's own date, not "today" or an ECB date, since
  there is no ECB lookup involved. ECB mode falls back to the nearest
  resolved date for that currency if a specific row's exact date wasn't
  covered by the batch fetch (shouldn't happen if `init` covered every
  date in the file, but defensive).

## Gotchas — `refunded_amount` idempotency

- `refunded_amount` doubles as both the audit figure (what was refunded) and
  the guard that prevents re-deducting it — there is no separate "already
  processed" flag. This means **one refund per order** is a hard limit, not
  a v1 shortcut to relax later without a schema change: a second, genuinely
  separate refund against the same sale (e.g. two partial Amazon refunds)
  cannot be represented and is silently skipped as `refundsAlreadyApplied`.
  If partial/multiple refunds per order are ever needed, this needs a
  separate ledger table, not a second column on `sales`.
  **Exception (2026-11-11): rows in the SAME file are summed** by
  `mergeRefundRows` before matching, so Amazon's one-REFUND-row-per-unit
  output lands as one full deduction. Only a refund arriving in a later
  file is still skipped.

## Gotchas — "Specific period" date filter

`page.tsx`'s `FilterBar` gets `earliestYear`/`onPeriodChange` props, which
enable a "Specific Period" option (any month/quarter/full year) on top of the
existing date presets. `setPeriod` (the combined preset+dateFrom+dateTo
setter passed as `onPeriodChange`) MUST update all three fields in one atomic
call — see `components/ui/SKILL.md`'s FilterBar entry for why (closure
staleness in the `setFilter(key, value)` pattern this page already uses).

## Gotchas — filtered-summary state (2026-09-26)

- **`fetchSalesSummary`'s stale-response guard compares `requestId`, not
  request order.** `state.summaryRequestId` is set on `.pending` and checked
  on both `.fulfilled` and `.rejected` — a response whose `meta.requestId`
  doesn't match the latest one is silently dropped. This is what lets a page
  dispatch the thunk on every keystroke of a filter without a slower earlier
  response clobbering a faster later one. Don't "simplify" this to a plain
  loading boolean — that's exactly the race it exists to prevent.
- **`summaryVersion` is bumped by `addSale`/`updateSale`/`removeSale`, not by
  `fetchSalesPage`.** It exists so a page can `useEffect`-refetch
  `fetchSalesSummary` after a local mutation without re-running on every
  page/filter change already covered by its own effect. If you add a new
  mutation-shaped reducer to this slice, bump it there too.
- **`fetchSalesSummary` reuses `salesFilterParams`, the exact mapper
  `fetchSalesPage` uses** — this is deliberate, not incidental: it's what
  guarantees the summary tiles and the table rows can never disagree about
  which filter predicates apply. Don't hand-roll a second filter-to-RPC-args
  mapping for the summary thunk. **`page.tsx`'s `handleExport` (2026-09-27)
  reuses the same mapper too** — a generic `applySalesFilters(query, params)`
  helper was considered so all three call sites share one `.gte/.lte/.eq/.or`
  application block, but Supabase's `PostgrestFilterBuilder` types its filter
  methods' column/value arguments against the specific `Row` generic, so a
  structurally-typed wrapper would need `any` to stay generic across query
  shapes — not worth it for a 6-line block. Each call site inlines the same
  `if (p.p_x) query = query.eq(...)` pattern instead; keep all three in sync
  by changing `salesFilterParams` first, then copying its shape.
- **The thunk never forwards the raw Postgres `error`** — it throws
  `new Error("sales_summary_failed")` and the page (Task 5+) shows a generic
  message. Same rule as every other Supabase-touching route/thunk in this
  repo (see `AGENTS.md`'s New Supabase query checklist, point 6).
- **`summaryVersion` also bumps on hydration-only dispatches** (e.g.
  `updateSale`/`addSale` fired from `sales/[id]/page.tsx` just to sync Redux
  after a server-side write, not a user-initiated mutation on the list
  page) — harmless, because the refetch effect that reacts to it only runs
  while the list page (`page.tsx`) is mounted.
- **Tiles cover all filtered rows, not the page.** A new filter must be
  added to `salesFilterParams` (`_store/salesFilterParams.ts`) AND the
  050/005 SQL, or the tiles (`get_sales_summary`) and the table
  (`fetchSalesPage`) will silently disagree about which rows are included.

## Gotchas — server-side pagination

- **Do not call `filterSales()` in `page.tsx`** — filters are pushed to Supabase
  in `fetchSalesPage`. Calling the in-memory helper would silently double-filter
  and produce wrong counts.
- **`state.sales.items` is always one page** (up to `pageSize` rows). Any code
  that assumes `items` contains all records (e.g. the Overview page's
  `effectiveSales`) reads from its own copy of the data, not from here —
  but be careful when adding new aggregations.
- **DataTable column sorting is page-local** (v1 deliberate limitation). Users
  who want a globally sorted view should use the date ordering already applied
  server-side. If full sort pushdown is added later, extend `fetchSalesPage`
  with an `order` param. Detail (expanded-panel) columns — Qty, Unit Price,
  VAT, Fees, Account, Marketplace — aren't sortable at all.
- **`statusOptions` in `page.tsx`** is derived from the current page only.
  Custom statuses not on the current page won't appear in the filter dropdown
  until a matching page is loaded. This is an acceptable v1 trade-off.
- **`addSale` increments `total`** so the Pagination count stays accurate after
  a manual add without re-fetching. `removeSale` decrements it only when the
  item was actually found in `items` (prevents double-decrement on a no-op).
- **`StoreProvider` prop shape changed**: `sales` is now
  `{ data: Sale[], count: number }` (not `Sale[]`). Layout passes
  `{ data: salesData ?? [], count: salesCount ?? 0 }`. If you add a new
  feature prop with the same shape, follow this pattern.
- **CSV export** runs a separate Supabase query without `.range()` — it does
  NOT use the Redux items. This ensures the export always covers all matching
  records (up to the 5 000-row safety cap), even when the user is on page 3.
  Its filter predicates come from `salesFilterParams(filters)` (2026-09-27),
  the same mapper `fetchSalesPage`/`fetchSalesSummary` use — table, tiles, and
  export all read the exact same three sources of truth for what "matching"
  means.
- **`excludedCount` no longer exists in `page.tsx` (removed Task 5,
  2026-09-26)** — the "Excluded" summary tile now reads `excluded_count`
  straight off `get_sales_summary`'s per-currency rows (RPC 050), covering
  ALL matching orders, not just the current page. `refunded` orders are NOT
  counted here — they still count toward revenue, see `sales/CLAUDE.md` →
  "Order status + returns".
- **Invoice modal falls back to current page only when nothing is selected** —
  `InvoiceModal` receives the `selected` rows array. When `selected` is empty,
  it has no records to render; the Generate Invoice button is disabled until at
  least one row is checked. Selection is page-local (cleared on page navigation),
  so a user cannot span an invoice across multiple pages in v1.

## Gotchas — detail page

- `params` is a **Promise** in this Next.js version. Use React's `use(params)` (not
  `await`) in Client Components to unwrap it — see
  `node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/dynamic-routes.md`.
- Direct-URL hits to `/dashboard/sales/[id]` land before the layout hydrates Redux,
  so `state.sales.items` may be empty. The page falls through to a Supabase fetch via
  `createTenantClient` and then dispatches `addSale` to populate Redux.
- **Linked purchase on the detail page**: the Financials card shows Cost of Goods and
  Gross Profit rows when a `Purchase` with `sale_id === sale.id` exists. The page
  first checks `state.purchases.items` (fast path — already populated by the layout on
  normal navigation); if not found it fires a second `useEffect` that queries the
  `purchases` table with `.maybeSingle()` (won't throw on no-row), then dispatches
  `addPurchase` to hydrate Redux AND sets local `fetchedLinkedPurchase` state.
  Use `.maybeSingle()`, not `.single()` — the purchase may genuinely not exist.
  The guard `purchases.some((p) => p.sale_id === sale.id)` skips the Supabase fetch
  when Redux already has the row (avoids a redundant round-trip on list → detail nav).
- The `EditSaleModal` prop `sale` controls open/close: pass `null` to close, a
  `Sale` object to open. On the detail page, pass `editOpen ? sale : null` so closing
  the modal transitions back cleanly.
- Delete navigates to `/dashboard/sales` after removing the item from Redux — same
  audit-log + product-stock-refetch pattern as the list page.
- **Download Invoice** calls `generateOrderInvoice` (not `generateSalesInvoice`) —
  the per-order variant uses `invoiceNumberFor` (deterministic, id-based) and
  `computeOrderInvoiceTotals` from `src/lib/utils/invoiceMath.ts`. The button is
  transiently disabled on hard-refresh until `companyProfile` hydrates from Redux.
- **Shipping card / "Generate Shipping Label" role gate (Task 7,
  2026-09-06) — hooks-ordering trap.** The page has two early `return`s
  (loading, then not-found/`!sale`) before the main render. Every
  `useAppSelector`/`useState`/`useEffect` call must therefore sit **above**
  both returns, in the fixed block near the top of the component — React
  calls hooks by position, so a hook added below either `return` (e.g.
  inside the "Derived values" section, which only runs once `sale` is
  guaranteed non-null) changes how many hooks run between a loading render
  and a loaded render and throws "Rendered fewer hooks than expected." This
  is why the `useAccess()` call (Task 5 — backs `canEdit`/`canDelete`/
  `canGenerateLabel`) AND the newer `shippingLabelsEnabled` selector
  (2026-09-07 — reads `state.currentUser.shippingLabelsEnabled`, decides
  which Shipping-card body renders when no shipment exists yet) both live
  right next to each other at the top, and why `shipment`/
  `shipmentLoading`/`generateLabelOpen` state + the shipment-fetch
  `useEffect` sit right after the linked-purchase effect, both still above
  the loading/not-found returns — NOT next to `hasSenderAddress`/
  `hasBuyerAddress`/`addressesComplete`, which correctly live in "Derived
  values" since they only need `sale` and `companyProfile`, not a new hook.
  If you add another role gate or another on-demand fetch to this page,
  follow the same placement, not the Derived Values section.

## Gotchas — advanced inventory fulfillment location

- **`suggestedFulfillmentLocationId` must mirror the DB trigger exactly**
  (`inv_sale_before_write`, migration 047): platform default if that
  location is active, else the tenant's `inventory_settings.default_location_id`,
  else `""`. If the trigger's fallback logic ever changes, update this pure
  function (`_components/fulfillmentLocation.ts`) in the same commit — the
  suggestion shown in the UI and the location the DB actually assigns must
  never diverge, or a user could believe an order shipped from a location
  it didn't.
- **`FulfillmentLocationField`'s suggestion effect requires a stable
  `onChange`.** The effect's dependency array includes `onChange`; a
  caller that passes an inline arrow function re-runs the "follow the
  platform default" effect every render, which is harmless but wasteful —
  both modals memoize it with `useCallback(() => setFulfillment(...), [])`.
  Don't inline `onChange={(id, touched) => ...}` at the call site.
- **The shortage warning is advisory only — it never blocks the save.**
  `fetchStockByLocation`'s `.catch()` sets `available` back to `null`
  (silently) rather than surfacing an error, and `fulfillmentStockWarning`
  treats `available === null` as "don't warn." An order can always be saved
  with fewer units on hand than ordered — the missing units are costed at
  the last known price by the FIFO trigger once stock arrives (that's what
  the warning text says). Don't add a blocking validation here.
- **`tracksStock` gates the payload spread, not just the field's
  visibility** — `...(tracksStock ? { fulfillment_location_id: fulfillment.id || null } : {})`
  in both modals' insert/update. A Starter/Pro tenant, or a Business tenant
  with advanced inventory not yet enabled, or a sale with no linked
  product, sends byte-for-byte the same payload as before this feature —
  same pattern Purchases' Task 4 established (`purchaseInventoryPayload`).
- **`cogs_amount` is never sent** — it's written only by the FIFO
  consumption trigger; neither modal's payload includes it (same rule as
  `Purchase`'s trigger-owned columns).

## Gotchas — FIFO cost of goods (order page, Phase 3 Task 6)

- **`resolveOrderCogs`'s FIFO check is `sale.cogs_amount != null`, not
  truthiness.** A FIFO-costed lot that cost nothing (e.g. a restocked return
  re-entering stock at its original, already-fully-depreciated cost) books a
  real `cogs_amount` of `0` — treating that as falsy would silently fall
  through to a linked-purchase fallback (or hide the block entirely) for an
  order that genuinely has a FIFO cost of `0`. There's a dedicated test for
  this ("treats a FIFO cost of 0 as real") — don't "simplify" the guard to
  `if (sale.cogs_amount)`.
- **FIFO wins over the linked purchase unconditionally, even across
  currencies.** Unlike the linked-purchase fallback (currency-gated —
  a mismatch hides the block, see `CLAUDE.md`), a non-null `cogs_amount` is
  always shown as-is, labelled with `sale.currency`. **Known limitation —
  no FX in the ledger:** `cogs_amount` is summed from lot unit costs, which
  carry the *purchases'* currency, but the order page labels it with the
  *order's* currency. A USD order fulfilled from EUR-bought stock shows the
  EUR amount under a USD label, and lots bought in several currencies are
  blended without conversion. The row just shows what the ledger booked;
  fixing it needs currency on lots + conversion in the trigger, not UI math.
- **The "Fulfilled from" row needs `advanced.active`, not just
  `advanced.entitled`.** A Business tenant that's entitled but hasn't run
  the one-way "Enable" flow yet (`view === "enable"`, see
  `inventory/CLAUDE.md`) has no real locations and `sale.fulfillment_location_id`
  will be null on every order — but checking `entitled` alone would still be
  wrong once they *do* enable it for orders placed before that point, since
  `active` is the state that actually governs whether `fulfillment_location_id`
  gets populated going forward. Follow `useAdvancedInventory()`'s own `active`
  field, not a hand-rolled plan check.
- **Non-advanced tenants must see byte-for-byte the pre-Task-6 behaviour.**
  For a Starter/Pro tenant (or a Business tenant with advanced inventory not
  enabled), `sale.cogs_amount` is always `null` (the FIFO trigger never
  runs), so `resolveOrderCogs` falls straight through to the linked-purchase
  branch — identical output to the old `computeGrossProfit`/`hasCurrencyMatch`
  logic it replaced. If you change `resolveOrderCogs`'s precedence, re-run
  the "falls back to a linked purchase" and "returns null" test cases to
  confirm this hasn't drifted.
- **`EditSaleModal`'s state (`form`, `fulfillment`, `showFees`, …) is seeded
  only in `useState` initialisers, so every open must REMOUNT it with a
  non-null `sale`.** `page.tsx` gets that for free (`key={editTarget?.id ??
  "edit-sale"}` — the key changes on every open). `[id]/page.tsx` renders
  the modal permanently with `sale={editOpen ? sale : null}`, so it first
  mounts with `sale === null` (blank form); its key is therefore
  `` `${sale.id}:${editOpen}` `` (final-review F6, 2026-09-26) — a plain
  `key={sale.id}` never remounted, leaving the form (incl. the fulfillment
  location) seeded from `null`. Keep `editOpen` in that key.
- **The shortage warning adds the order's own consumption back
  (final-review I2).** `available` comes from `fetchStockByLocation`, i.e.
  AFTER this saved order already took its units, so comparing it with the
  order's full quantity made an unchanged order read short ("3 in stock,
  order of 3 → Only 0 in stock"). `fulfillmentStockWarning(location,
  available, quantity, ownConsumption = 0)` compares `available +
  ownConsumption`; `EditSaleModal` passes `ownConsumption = sale.quantity`
  only when the location AND product are unchanged from the saved row, the
  saved location is non-empty, and the saved order consumed (not `returned`
  + `restock`). It also passes `consumes={false}` (no warning at all) when
  the form's current status is `returned` with restock ticked. `AddSaleModal`
  passes neither (defaults 0/true).
- **Orders created before advanced inventory was enabled are read-only to
  the ledger (final-review I3).** 047's sale trigger skips UPDATEs of rows
  with `created_at < inventory_settings.enabled_at`, so `EditSaleModal`'s
  `tracksStock` also requires `isTrackedByLedger(sale.created_at,
  advanced.settings)` (`inventory/_lib/advancedInventory.ts`). A legacy
  order with a linked product shows a muted "This order predates batch
  tracking…" note instead of the field, and nothing is added to the
  payload — before this, merely saving a legacy order wrote the suggested
  platform default and the order page then claimed "Fulfilled from X"
  although no stock was taken.
- Both modals wrap the whole `handleSubmit` body in
  `try { … } catch (err) { setError(inventoryErrorMessage(err, …)) } finally
  { setSaving(false) }` (added by this feature — `AddSaleModal`'s submit had
  no such wrapper before) so a thrown error (network/auth failure, not just
  a returned `{ error }`) can't leave the button stuck on "Saving…" forever.
  DB errors from the `sales` insert/update are mapped with
  `inventoryErrorMessage(dbError, "Could not save the order.")` instead of
  the raw Postgres message — this is what surfaces `INV_INSUFFICIENT`/
  `INV_DROPSHIP_LOCATION`-style trigger errors as user-safe copy. The
  post-success `writeAuditLog` calls (sale + linked purchase) each have
  their own inner swallowing try/catch, matching Purchases' pattern — an
  audit-write failure must never turn an already-saved order into a failure
  toast.

## Gotchas

- `salesSlice` is registered centrally in `src/store/store.ts` and hydrated in
  `src/store/StoreProvider.tsx` — those two files import it via the `@/app/dashboard/sales/_store/salesSlice`
  alias. If you rename the slice file, update those imports too.
- `DeleteConfirmModal` and `InvoiceModal` are shared with Expenses and Purchases
  (`src/components/modals/`) — modify them carefully, changes ripple to those
  features.
- Every create/update must call `writeAuditLog` + `dispatch(addAuditLog(...))` —
  the audit log is the compliance trail for this bookkeeping app, don't skip it.
- `Sale.product_id` is optional and FK's to `products` (Inventory feature) —
  the modals just set it via a `Select`; a DB trigger keeps `current_stock` in
  sync. Never write to `products.current_stock` from here.
- The "Inventory Product" dropdown's filter/auto-fill logic lives in the
  colocated `productOptions.ts` (`selectableProducts`, `productNameFor`) —
  pure functions, unit-tested in `productOptions.test.ts`. Edit *that* file if
  the selection rules change, not the inline JSX in the modals.
  `EditSaleModal` passes its `form.product_id` as the second arg so the
  sale's existing link stays visible even at 0 stock — keep that "don't drop
  the existing link on edit" guard. Selecting a product also auto-fills
  `product_name` — don't remove that or the free-text name and the link can
  drift apart again.
- `Sale.vat_rate`/`vat_amount` are populated only when "Total includes VAT" is
  checked (`Checkbox` + `vatAmountFromGross`); send `null` for both when it's
  off — see `CLAUDE.md` → "Inventory link + VAT" for the full pattern, which is
  identical across Sales/Purchases/Expenses modals.
- `writeAuditLog` `entityId` param is `string | undefined` — **not nullable**.
  For bulk-import audit entries (one log per batch), simply omit `entityId`
  rather than passing `null`. Passing `null` is a TypeScript error.
- **Returned orders are excluded from revenue/profit everywhere.** The stock
  delta formula in `apply_sale_stock_change()` (migration
  `003_add_order_status.sql` for `public`; baked into
  `provision_tenant_schema()` in `005_tenant_provisioning.sql` for every
  tenant schema including `tenant_kaufnest`) is
  `(status = 'returned' AND restock) ? 0 : -quantity`. If you add a new
  revenue/profit aggregation (in this feature's summary tiles or in
  `app/dashboard/page.tsx`'s StatCards/charts), filter out
  `status === "returned"` rows first (this feature's tiles get that
  exclusion from `get_sales_summary`'s SQL, migration 050 — see "Add/change
  an Orders summary tile" above; Overview uses an `effectiveSales` array)
  — otherwise
  written-off/returned orders will inflate those figures.
- The UI says "Orders" everywhere (page title, Sidebar, modal titles, toast
  messages) but the route, table, type, and slice all stay "sales" — don't
  rename files/exports when making more "Orders"-flavored UI tweaks.
- The "Search" box in `FilterBar` matches `product_name`, `external_order_id`,
  and `description` via a Supabase `.or()`/`ilike` clause (see
  `fetchSalesPage` in `_store/salesSlice.ts`), sanitized with
  `sanitizeIlikeSearchTerm` (`@/lib/utils/filters`, applied inside
  `salesFilterParams`'s `p_pattern`) before being embedded — don't build the
  `.or()` string from a raw, unsanitized value. `handleExport` (2026-09-27)
  applies the identical `p.p_pattern`-based `.or()` string from the same
  `salesFilterParams` call, so the column set can't drift between table and
  export without both call sites failing their tests.
- **VAT base includes shipping.** `get_sales_summary.vat_base` =
  `total_amount + shipping_charged − vat_amount` over VAT-bearing rows.
  Amazon's `total_amount` is items only and its `vat_amount` is item +
  shipping VAT — `total_amount − vat_amount` would understate the base.
  Marketplace filtering lives in two query builders (`fetchSalesPage` and
  `page.tsx`'s `handleExport`) plus the RPC — change all three together.
  - **Known limitation — the base overstates for a non-Amazon row that has
    `shipping_charged` (final review, 2026-09-28).** For manual Add/Edit,
    generic imports, and eBay imports, `vat_amount` is derived via
    `vatAmountFromGross(total_amount, rate)` — VAT on the ITEMS only, since
    those sources have no separate shipping-VAT figure. But `vat_base` still
    adds `shipping_charged` unconditionally (`total_amount + shipping_charged
    − vat_amount`), so on such a row the base ends up including shipping's
    gross without ever having had shipping's VAT subtracted out of it — e.g.
    a row with €4.99 shipping at 19% overstates the base by ≈€0.80
    (`4.99 × 19/119`). Amazon rows are exact: Amazon's `vat_amount` genuinely
    is the combined item+shipping VAT, so the same formula nets it out
    correctly there. This is **not** fixed in SQL because a row doesn't
    record whether its stored `vat_amount` covered shipping or not — there's
    no column to branch on — and changing the derivation (e.g. computing
    `vat_amount` from `total_amount + shipping_charged` for non-Amazon rows
    too) would change the VAT figures themselves, not just the base, which is
    a product decision pending with the user, not a bug fix to make
    unilaterally.

## Gotchas — marketplace accounts (056)

- **Account picker resets on platform change** (Add/Edit modals set `connection_id: ""` in the same `setForm` as `platform`) — an account id from another platform must never be saved. The CSV import's assign-to-account never touches refund-matched rows or existing sales.
- **The account UI is conditional.** `hasMultipleAccounts` gates the filter, column and (Task 12) modal picker; single-account tenants see nothing new. The CSV export's `account` column is always present.
- **`UNASSIGNED_ACCOUNT` (`__unassigned__`) must match the literal in 056's `get_sales_summary`** — the summary tiles get it straight through `salesFilterParams`, the table/export via `.is("connection_id", null)`.
- **`state.integrations.accounts` is read by members, not `connections`** — `connections` is admin-only (RLS) and would be `[]` for an accountant. Before 056 is applied `accounts` is `[]`, so every account UI stays hidden.

## Gotchas — Paid into bank (061)

- `paid_into_account_id` is only for direct sales: the DB rejects it on an eBay/Amazon sale (`MONEY_SALE_PLATFORM_PAID`) because that money already reaches the bank via a payout. The trigger also fires on platform/date changes, so switching a sale with a bank to eBay fails — the modals clear the field when Platform changes to eBay/Amazon (`keepPaidInto`).
- Never send the key unconditionally: Edit sends it only when it differs from the saved value, so an Orders editor without Accounts edit can still save other fields (`MONEY_ACCOUNTS_ACCESS` fires only when it changes), and a tenant without 061 isn't hit by an unknown column.
- Minimal file set: `_components/{Add,Edit}SaleModal.tsx`, `src/components/accounts/PaidIntoField.tsx`, `lib/utils/moneyAccounts.ts` (+ test), `accounts/_lib/accountErrors.ts` (+ test), migration 061.

## Gotchas — Shipping paid from (062)

- `shipping_paid_from_account_id` says who paid `shipping_cost`. NULL keeps the old rule (eBay/Amazon balance pays it). Set, the platform's net skips the cost and the chosen bank/card/partner gets a `shipping` ledger entry, whatever the order's status. A platform account is refused (`MONEY_SHIPPING_FROM_PLATFORM`) — empty already means that.
- Same send rule as Paid into: Add only when chosen, Edit only when it changed, so editors without Accounts edit and tenants without 062 aren't hit. The trigger also fires on a date change (opening-date check).
- Home's eBay/Amazon card period "balance" (`get_sales_overview` `shippingFees`) skips self-paid shipping since 063, matching "still in account" and the Accounts ledger. The headline `fees` (Net Profit) still counts it.
- The Paid into / Shipping paid from opening-date checks run only when the account changes, or when a date change moves an entry the ledger shows to before the opening date (063). The eBay review/import upsert always SETs `date` (with the user's own login, so `auth.uid()` can't tell it apart), so an always-on check made re-imports of rows already before a later-moved opening date fail the batch.
- Switching Platform keeps Paid into between direct platforms and clears it only for eBay/Amazon (`keepPaidInto`). Clearing on every switch made Edit send `null`, which needs Accounts edit, so a user without it got MONEY_ACCOUNTS_ACCESS for a field they never touched.
- Minimal file set: `_components/{Add,Edit}SaleModal.tsx`, `src/components/accounts/ShippingPaidFromField.tsx`, `lib/utils/moneyAccounts.ts` (+ test), `accounts/_lib/accountErrors.ts` (+ test), `accounts/_lib/ledgerRows.ts`, `types/index.ts` (`LedgerSource`), migration 062.

## Gotchas — location filter (057)

- **`SalesFilters.location`** (`"all"` default) → `p_location_id` in `salesFilterParams` → `.eq("fulfillment_location_id", …)` in `fetchSalesPage` and `handleExport`. The Location select renders when `useAdvancedInventory().active` and the tenant has locations, **or whenever `filters.location !== "all"`** (a `?location=` filter must stay visible and clearable even before/without advanced-inventory hydration). Its options come from `locationFilterOptions(locations, selected)` (`_components/fulfillmentLocation.ts`): active, non-dropship locations, plus the selected one even if inactive/dropship (suffixed "(inactive)"), plus an "Unknown location" placeholder for an id that matches nothing.
- **`get_sales_summary`'s `p_location_id` must be omitted when unset** — `salesSummaryRpcArgs` drops it, same as `p_connection_id`. Sending it to a tenant not yet on 057 (8-arg function) 404s with PGRST202.
- **CSV imports never notify dispatchers** (user decision, PR-gate review 2026-10-20). `ImportSalesModal` ALWAYS spreads `IMPORT_DISPATCH_FIELDS` (`_lib/importDispatch.ts`) into each inserted row → `dispatch_suppressed: true`, which 057's `sales_dispatch_flag` honours on INSERT only (a later location change on the imported order does notify). On a pre-057 tenant the unknown column fails the insert with PGRST204; `isMissingDispatchColumn(error)` detects exactly that and the modal retries once with `withoutDispatchFields(payload)`. Do not gate the key on client state again — the first version sent it only when loaded locations showed a dispatcher, which failed open (empty/slow location load → hundreds of emails).
- **`?location=<id>` (from `DispatchBanner`) is applied by `_components/LocationParamSync.tsx`**, rendered inside `<Suspense fallback={null}>` in `page.tsx` — Next requires a Suspense boundary around `useSearchParams`. Keep `useSearchParams` out of `page.tsx` itself.
