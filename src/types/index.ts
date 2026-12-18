// ─── Core Business Types ─────────────────────────────────────────────────────

export type UserRole = "super_admin" | "admin" | "accountant";

export type UserStatus = "active" | "deactivated";

export interface Profile {
  id: string;
  email: string;
  full_name: string;
  role: UserRole;
  // Legacy per-user permission-override keys. Superseded by the Section
  // Permissions feature (`lib/permissions/sections.ts`, `user_section_access`
  // table, the `/dashboard/users/[id]/permissions` screen) — the column
  // still exists and this type still mirrors it, but nothing in the app
  // reads or writes it any more; `lib/utils/permissions.ts` (the module that
  // defined these keys) and its `PermissionsModal.tsx` UI were both removed
  // (Task 7, 2026-09-30).
  permission_overrides: string[];
  // Deactivating a user only revokes dashboard access (gated in src/proxy.ts)
  // — never a hard delete, since created_by FKs on sales/expenses/purchases/
  // etc. would block deleting any profile that's ever created a record.
  status: UserStatus;
  /**
   * Bulk "mark all as read" watermark. Notifications created at or before this
   * timestamp are read. Individual dismissals after it live in
   * `notification_reads`. Null = nothing has ever been marked read.
   */
  notifications_read_through: string | null;
  created_at: string;
}

// ─── Financial Records ────────────────────────────────────────────────────────

export type Currency = "EUR" | "USD" | "GBP";

export type ExpenseCategory =
  | "shipping"
  | "advertising"
  | "software"
  | "office"
  | "inventory"
  | "tax"
  | "salary"
  | "platform_fees"
  | "other";

/** One uploaded receipt image. `path` is a bare Storage object path — the
 * `expense-receipts` bucket is private, so there is no public URL to store;
 * display goes through a signed URL instead. See
 * `src/app/dashboard/expenses/_lib/receiptPath.ts`. */
export interface ExpenseReceipt {
  path: string;
  name: string;
  mime: string;
  size: number;
  uploaded_at: string; // ISO timestamp
}

export interface Expense {
  id: string;
  paid_from_account_id?: string | null; // 060 money_accounts.id
  title: string;
  amount: number;
  currency: Currency;
  category: ExpenseCategory;
  vendor: string | null;
  date: string; // ISO date
  description: string | null;
  created_by: string; // profile.id
  created_at: string;
  vat_rate: number | null;
  vat_amount: number | null;
  vendor_vat_number: string | null;
  invoice_number: string | null;
  // Set when this row was imported in a non-base currency and converted at
  // import time. All four null means no conversion happened (the normal
  // case) — see docs/superpowers/specs/2026-09-15-multicurrency-receipts-date-filters-design.md.
  original_currency: string | null;
  original_total_amount: number | null;
  fx_rate: number | null;
  fx_rate_date: string | null; // ISO date
  receipts: ExpenseReceipt[];
  // Platform-imported charges (058): 'ebay:<transactionId>', and the account it came from.
  external_ref: string | null;
  connection_id: string | null;
}

/**
 * One row per currency from get_sales_summary (050, extended by 052 with
 * `p_marketplace`/`vat_base` — see the `vat_base` field below). Money
 * excludes returned/cancelled unless a status filter is set.
 */
export interface SalesSummaryRow {
  currency: Currency;
  order_count: number;
  gross: number;
  vat: number;
  fees: number;
  shipping_charged: number;
  excluded_count: number;
  /** Net taxable base: total + shipping_charged − VAT over VAT-bearing orders (052). */
  vat_base: number;
}

/** One row per currency from get_purchases_summary (050). */
export interface PurchasesSummaryRow {
  currency: Currency;
  purchase_count: number;
  units: number;
  gross: number;
  vat: number;
}

/** One row per currency from get_expenses_summary (050). */
export interface ExpensesSummaryRow {
  currency: Currency;
  expense_count: number;
  gross: number;
  vat: number;
  top_category: ExpenseCategory | null;
  top_category_amount: number | null;
}

export interface PlatformPayout {
  id: string;
  platform: "ebay" | "amazon";
  amount: number;
  currency: Currency;
  date: string; // ISO date
  notes: string | null;
  created_by: string;
  created_at: string;
  to_account_id?: string | null; // 060
}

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
  /** Movements out of this account (partner: "money paid in"). */
  contributed: number;
  /** Movements into this account (partner: "taken out"). */
  withdrawn: number;
}

export interface AccountBalancesResult {
  accounts: AccountBalance[];
  unassigned_expenses: number;
  unassigned_purchases: number;
  unassigned_payouts: number;
}

export type LedgerSource = "movement" | "payout" | "expense" | "purchase" | "sales" | "shipping";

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

export type Platform = "amazon" | "ebay" | "etsy" | "shopify" | "other";

export interface Purchase {
  id: string;
  paid_from_account_id?: string | null; // 060 money_accounts.id
  product_name: string;
  product_id: string | null; // products.id — links to Inventory, optional
  quantity: number;
  unit_price: number;
  total_amount: number;
  currency: Currency;
  vendor: string | null;
  date: string;
  description: string | null;
  created_by: string;
  created_at: string;
  vat_rate: number | null;
  vat_amount: number | null;
  sale_id: string | null; // FK to sales.id — set when purchase is a cost-of-goods for a specific order
  // Set when this row was imported in a non-base currency and converted at
  // import time. All four null means no conversion happened (the normal
  // case) — see docs/superpowers/specs/2026-09-15-multicurrency-receipts-date-filters-design.md.
  original_currency: string | null;
  original_total_amount: number | null;
  fx_rate: number | null;
  fx_rate_date: string | null; // ISO date
  // Advanced inventory (migration 047). Optional: Starter/Pro tenants never
  // send them, and the DB fills location_id from inventory_settings when
  // advanced inventory is on. Landed unit cost =
  // (total_amount − vat_amount + freight + customs + other) / quantity.
  location_id?: string | null;
  freight_cost?: number | null;
  customs_cost?: number | null;
  other_cost?: number | null;
}

export interface Sale {
  id: string;
  platform: Platform;
  product_name: string;
  product_id: string | null; // products.id — links to Inventory, optional
  quantity: number;
  unit_price: number;
  total_amount: number;
  currency: Currency;
  date: string;
  description: string | null;
  created_by: string;
  created_at: string;
  vat_rate: number | null;
  vat_amount: number | null;
  shipping_cost: number | null;
  shipping_charged: number | null;
  advertising_fee: number | null;
  platform_fee: number | null; // e.g. eBay/Amazon's own commission — distinct from advertising_fee
  status: string; // "pending" | "processing" | "shipped" | "delivered" | "returned" | "cancelled" | "refunded" | custom
  restock: boolean; // only meaningful when status === "returned" — true = item went back to sellable stock
  /**
   * Total refunded against this order, set by the Amazon REFUND import path.
   * Non-null means a refund has already been deducted from `total_amount` —
   * the importer treats such a sale as a no-op so a re-import cannot deduct
   * twice. Null means no refund has been applied.
   */
  refunded_amount: number | null;
  external_order_id: string | null; // set for orders synced from a platform integration; dedup key with `platform`
  /**
   * Regional storefront, e.g. "amazon.de", "ebay.co.uk" (migration 052).
   * Lower-case domain via `normalizeMarketplace` (lib/utils/marketplace.ts);
   * null/absent = unknown. Optional like `fulfillment_location_id` so
   * existing Sale literals stay valid.
   */
  marketplace?: string | null;
  /** platform_connections.id the order came from (056). null/absent = Unassigned. */
  connection_id?: string | null;
  /** Bank a direct (non-eBay/Amazon) sale was paid into (061 money_accounts.id). null/absent = none. */
  paid_into_account_id?: string | null;
  /** Bank/card/partner that paid shipping_cost (062 money_accounts.id). null/absent = paid through the platform. */
  shipping_paid_from_account_id?: string | null;
  /** Seller SKU / variation text from the platform order (059). null/absent = none. */
  sku?: string | null;
  variant_text?: string | null;
  // ─── Buyer shipping address (migration 041) ──────────────────────────────
  // Captured automatically on eBay sync (ebay.ts's fetchOrders), or entered/
  // corrected by hand via AddSaleModal/EditSaleModal's "Shipping Address
  // (optional)" section, on any platform. All nine are user-owned in the
  // re-import merge rule (mergeImportedSale.ts) — a manual correction
  // survives a later re-sync of the same order.
  buyer_name: string | null;
  shipping_address_line1: string | null;
  shipping_address_line2: string | null;
  shipping_city: string | null;
  shipping_state: string | null;
  shipping_postal_code: string | null;
  /** ISO 3166-1 alpha-2, e.g. "DE". Free text — no format enforcement, matches `referral`'s precedent. */
  shipping_country: string | null;
  buyer_phone: string | null;
  buyer_email: string | null;
  /**
   * Carrier + tracking number captured when an eBay-sourced order's status
   * is set to "shipped" — required by eBay's Fulfillment API. Null for
   * every non-eBay sale, and for an eBay sale not currently "shipped".
   */
  tracking_number: string | null;
  shipping_carrier: string | null;
  /** eBay's fulfillmentId for this order's shipment, once synced. */
  ebay_fulfillment_id: string | null;
  /** Last eBay push-back error, if the most recent attempt failed. Cleared on the next successful sync. */
  ebay_sync_error: string | null;
  ebay_synced_at: string | null;
  // Set when this row was imported in a non-base currency and converted at
  // import time. All four null means no conversion happened (the normal
  // case) — see docs/superpowers/specs/2026-09-15-multicurrency-receipts-date-filters-design.md.
  original_currency: string | null;
  original_total_amount: number | null;
  fx_rate: number | null;
  fx_rate_date: string | null; // ISO date
  // Advanced inventory (migration 047). fulfillment_location_id is filled
  // from the platform default by a DB trigger when omitted. cogs_amount is
  // written ONLY by the FIFO trigger — never send it (the trigger discards
  // client-supplied values).
  fulfillment_location_id?: string | null;
  /** 057: set once by the sales_dispatch_flag trigger when the dispatcher was notified. Read-only. */
  dispatch_notified_at?: string | null;
  cogs_amount?: number | null;
}

// ─── Inventory ────────────────────────────────────────────────────────────────

export interface Product {
  id: string;
  name: string;
  sku: string | null;
  current_stock: number;
  reorder_threshold: number | null;
  created_by: string;
  created_at: string;
  updated_at: string;
}

// ─── Advanced inventory (Business plan) ───────────────────────────────────────
// Batches (lots), locations and transfers — see
// docs/superpowers/specs/2026-09-25-advanced-inventory-batches-locations-design.md.
// stock_lots / stock_movements / inventory_settings are written only by
// Postgres triggers and RPCs; the client writes stock_locations,
// platform_location_defaults and stock_transfers.

export type StockLocationType = "own" | "fba" | "3pl" | "dropship";

export interface StockLocation {
  id: string;
  name: string;
  type: StockLocationType;
  is_active: boolean;
  /** 057: the user emailed/notified when an order lands here. Null = nobody. */
  dispatcher_id: string | null;
  created_by: string | null;
  created_at: string;
}

export interface InventorySettings {
  advanced_enabled: boolean;
  enabled_at: string | null;
  default_location_id: string | null;
}

export type StockLotKind = "purchase" | "opening" | "transfer" | "shortfall";

export interface StockLot {
  id: string;
  product_id: string;
  location_id: string;
  purchase_id: string | null;
  source_lot_id: string | null;
  kind: StockLotKind;
  received_at: string;
  cost_addon: number;
  unit_cost: number;
  qty_received: number;
  qty_remaining: number; // negative only when kind === "shortfall"
  created_at: string;
}

export interface StockTransfer {
  id: string;
  product_id: string;
  from_location_id: string;
  to_location_id: string;
  quantity: number;
  transfer_cost: number | null;
  date: string;
  note: string | null;
  created_by: string;
  created_at: string;
}

export interface PlatformLocationDefault {
  platform: Platform;
  location_id: string;
}

// ─── Audit Log ────────────────────────────────────────────────────────────────

export type AuditAction =
  | "create"
  | "update"
  | "delete"
  | "login"
  | "logout"
  | "role_change"
  | "permission_change"
  | "status_change";

export type AuditEntity = "expense" | "purchase" | "sale" | "user" | "product" | "message" | "shipment" | "stock_location" | "stock_transfer" | "inventory_settings" | "payout" | "money_account" | "money_movement";

export interface AuditLog {
  id: string;
  user_id: string;
  user_email: string | null;
  action: AuditAction;
  entity_type: AuditEntity;
  entity_id: string | null;
  metadata: Record<string, unknown> | null;
  created_at: string;
}

// ─── Notifications ────────────────────────────────────────────────────────

export type NotificationType =
  | "sale.created"
  | "purchase.created"
  | "product.low_stock"
  | "message.received"
  | "support.status_changed"
  | "support.replied"
  | "inventory.dispatch_assigned";

export type NotificationCategory = "orders" | "purchases" | "inventory" | "messages" | "support";

export interface Notification {
  id: string;
  type: NotificationType;
  category: NotificationCategory;
  entity_type: string | null;
  entity_id: string | null;
  title: string;
  body: string | null;
  /** Dashboard-relative deep link, e.g. "/dashboard/sales/<id>". */
  link: string | null;
  /** Structured, channel-agnostic data. Email/push templating reads THIS, never title/body. */
  payload: Record<string, unknown> | null;
  /** Who caused the event. Null for externally-caused events (e.g. an inbound buyer message). */
  actor_id: string | null;
  visible_to_roles: UserRole[];
  /** 057: when set, only this user sees the row (plus visible_to_roles, normally empty for these). */
  recipient_user_id?: string | null;
  /** Permission-override key that also grants visibility, e.g. "manage_messages". */
  required_permission: string | null;
  created_at: string;
}

export interface NotificationRead {
  notification_id: string;
  user_id: string;
  read_at: string;
}

// ─── Support / Bug Tracker ────────────────────────────────────────────────────

export type BugReportType = "bug" | "feature" | "question";
export type BugSeverity = "low" | "normal" | "high" | "critical";
export type BugReportStatus = "reported" | "in_progress" | "fixed" | "wont_fix";

/** Trello attachment metadata. The file itself never touches our storage. */
export interface BugAttachment {
  id: string;
  name: string;
  mime: string;
  bytes: number;
}

export interface BugReportReply {
  id: string;
  report_id: string;
  body: string;
  author: string | null;
  created_at: string;
}

export interface BugReport {
  id: string;
  tenant_id: string;
  reporter_user_id: string;
  reporter_email: string;
  type: BugReportType;
  severity: BugSeverity;
  title: string;
  description: string;
  status: BugReportStatus;
  page_url: string | null;
  context: Record<string, unknown> | null;
  attachments: BugAttachment[];
  /** Null when the Trello card could not be created — see the orphan flow. */
  trello_card_id: string | null;
  trello_card_url: string | null;
  created_at: string;
  updated_at: string;
  last_synced_at: string | null;
  /** Joined by /api/support/reports; absent on optimistic client inserts. */
  replies?: BugReportReply[];
}

// ─── Dashboard Stats ──────────────────────────────────────────────────────────

export interface DashboardStats {
  totalRevenue: number;
  totalExpenses: number;
  totalPurchases: number;
  netProfit: number;
  currency: Currency;
}

// ─── Pagination ───────────────────────────────────────────────────────────────

export interface PaginatedResult<T> {
  data: T[];
  count: number;
  page: number;
  pageSize: number;
}

// ─── Company Profile (per-tenant) ─────────────────────────────────────────────

export interface CompanyProfile {
  id: string;
  name: string;
  logo_url: string | null;
  vat_number: string | null;
  tax_id: string | null;
  address: string | null;
  ship_from_street1: string | null;
  ship_from_street2: string | null;
  ship_from_city: string | null;
  ship_from_state: string | null;
  ship_from_postal_code: string | null;
  /** ISO 3166-1 alpha-2, e.g. "DE". Free text — validated at label-purchase time (a later shipping-label feature), not here. */
  ship_from_country: string | null;
  phone: string | null;
  email: string | null;
  currency: Currency;
  timezone: string;
  vat_rate: number;
  bank_name: string | null;
  iban: string | null;
  bic: string | null;
  invoice_prefix: string;
  payment_terms: string;
  footer_notes: string | null;
  updated_at: string;
}

// ─── SaaS / Multi-Tenant ──────────────────────────────────────────────────────

export type TenantPlan = string; // a control.plans key (see src/lib/plans/)
// "provisioning" is a transient state written by /api/signup/provision before
// it creates the tenant schema, so a crash mid-provision leaves a visible row
// in /admin rather than an invisible half-tenant. It flips to "active" on
// success. Self-serve signups never pass through "invited" — that state
// belongs to the admin invite flow, where the tenant exists before the
// person accepts.
export type TenantStatus = "active" | "invited" | "deactivated" | "provisioning";

export interface Tenant {
  id: string;
  name: string;
  slug: string;
  schema_name: string;
  admin_email: string | null;
  /** Free-text attribution: who referred this tenant, for manual payout
   * tracking. Optional, no format enforcement (control-plane migration 009). */
  referral: string | null;
  stripe_customer_id: string | null;
  stripe_subscription_id: string | null;
  plan: TenantPlan;
  status: TenantStatus;
  /** Platform-admin visibility switch for AI features. The plan grants AI;
   * this revokes it per tenant. Defaults true (control-plane migration 007). */
  ai_enabled: boolean;
  /** Platform-admin per-tenant switch for EasyPost shipping-label
   * purchasing (src/lib/shipping/). No plan tie — every tenant currently
   * shares one platform EasyPost account. Defaults false (control-plane
   * migration 010); the order-detail page falls back to a free plain
   * sender/receiver PDF label while this is off. */
  shipping_labels_enabled: boolean;
  trial_ends_at: string | null;
  created_at: string;
  updated_at: string;
}

// ─── Platform Integrations (per-tenant) ───────────────────────────────────────

export type IntegrationPlatform = "ebay" | "amazon";
export type PlatformConnectionStatus = "connected" | "disconnected" | "error";

/**
 * Client-facing shape of a `platform_connections` row — deliberately omits
 * `access_token`/`refresh_token`/`token_expires_at`, which never leave the
 * server (see `src/lib/integrations/SKILL.md`).
 */
export interface PlatformConnection {
  id: string;
  platform: IntegrationPlatform;
  status: PlatformConnectionStatus;
  external_account_id: string | null;
  /** eBay username — used to match legacy rows in the account-deletion webhook (056). */
  external_username: string | null;
  /** Admin-editable label, e.g. "eBay – Main Store" (056). */
  display_name: string | null;
  /** false = paused by an admin. The plan cap applies on top — see lib/utils/activeAccounts.ts. */
  is_active: boolean;
  marketplace_id: string | null;
  last_synced_at: string | null;
  last_sync_status: string | null;
  last_sync_error: string | null;
  created_at: string;
  updated_at: string;
}

/** Token-free account row from get_platform_accounts() (056) — readable by every tenant member. */
export interface PlatformAccount {
  id: string;
  platform: IntegrationPlatform;
  display_name: string | null;
  status: PlatformConnectionStatus;
  is_active: boolean;
  created_at: string;
}

// ─── Dropshipping ─────────────────────────────────────────────────────────────

export type SourcePlatform = "amazon" | "aliexpress";

export interface DropshipListing {
  id: string;
  ebay_listing_id: string;
  title: string;
  image_url: string | null;
  ebay_url: string;
  current_price: number;
  currency: string;
  sku: string | null;
  source_url: string | null;
  source_platform: SourcePlatform | null;
  supplier_price: number | null;
  supplier_currency: string | null;
  supplier_price_checked_at: string | null;
  /** Flat EU customs handling fee for this listing, in supplier_currency. Defaults to 3 (DB column default) — editable per listing. */
  customs_tax_amount: number;
  last_synced_at: string;
  created_at: string;
}

// ─── eBay Listing Drafts ──────────────────────────────────────────────────────

export type ListingSourceType = "inventory" | "dropship";
export type ListingCondition = "new" | "used" | "refurbished";
export type ListingStatus = "draft" | "publishing" | "published" | "failed" | "inactive";

export interface EbayListingDraft {
  id: string;
  source_type: ListingSourceType;
  product_id: string | null;
  source_url: string | null;
  source_platform: SourcePlatform | null;
  title: string;
  description: string | null;
  price: number;
  currency: Currency;
  quantity: number;
  condition: ListingCondition;
  category_id: string | null;
  category_name: string | null;
  image_urls: string[];
  aspects: Record<string, string>;
  origin: "app" | "ebay_import";
  fulfillment_policy_id: string | null;
  payment_policy_id: string | null;
  return_policy_id: string | null;
  merchant_location_key: string | null;
  ebay_sku: string | null;
  status: ListingStatus;
  ebay_offer_id: string | null;
  ebay_listing_id: string | null;
  publish_error: string | null;
  /** VAT % sent as the offer's tax.vatPercentage; null = not sent. */
  vat_percentage: number | null;
  best_offer_enabled: boolean;
  best_offer_auto_accept: number | null;
  best_offer_auto_decline: number | null;
  /** Multi-buy tiers (whole %). multibuy_2_pct non-null = multi-buy on. */
  multibuy_2_pct: number | null;
  multibuy_3_pct: number | null;
  multibuy_4_pct: number | null;
  /** Promoted Listings ad rate %; null = not promoted. */
  ad_rate: number | null;
  /** Chosen campaign; null with ad_rate set = create one at publish. */
  ad_campaign_id: string | null;
  /** What eBay created after publish — retries skip a step whose id is set. */
  ebay_ad_id: string | null;
  ebay_promotion_id: string | null;
  /** Last post-publish marketing failure; the listing itself stays live. */
  marketing_error: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
}

// ─── eBay Messages ────────────────────────────────────────────────────────────

export type MessageDirection = "inbound" | "outbound";

export interface EbayMessage {
  id: string;
  external_message_id: string | null;
  item_id: string;
  buyer_username: string;
  direction: MessageDirection;
  subject: string | null;
  body: string;
  question_type: string | null;
  is_read: boolean;
  ebay_created_at: string;
  item_title: string | null;
  item_price: number | null;
  item_currency: string | null;
  item_url: string | null;
  created_at: string;
  updated_at: string;
}

// ─── Shipments ────────────────────────────────────────────────────────────

export interface Shipment {
  id: string;
  sale_id: string;
  carrier: string;
  service: string;
  tracking_number: string;
  label_url: string;
  label_format: string;
  cost: number | null;
  cost_currency: string | null;
  weight_oz: number;
  easypost_shipment_id: string;
  created_by: string;
  created_at: string;
}
