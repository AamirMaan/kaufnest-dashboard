"use client";

import { useCallback, useState } from "react";
import { ChevronDown } from "lucide-react";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { Field, Input, Select, Textarea, Checkbox, Row } from "@/components/ui/FormFields";
import { useToast } from "@/components/ui/Toast";
import { useAppDispatch, useAppSelector } from "@/store/hooks";
import { useAccess } from "@/store/useAccess";
import { addSale } from "../_store/salesSlice";
import { addAuditLog } from "@/store/slices/auditLogsSlice";
import { addPurchase } from "@/app/dashboard/purchases/_store/purchasesSlice";
import { createTenantClient } from "@/lib/supabase/client";
import { writeAuditLog } from "@/lib/utils/audit";
import { vatAmountFromGross } from "@/lib/utils/currency";
import { normalizeMarketplace } from "@/lib/utils/marketplace";
import { accountLabel, accountOptionsFor } from "@/lib/utils/platformAccounts";
import { selectableProducts, productNameFor } from "./productOptions";
import { ORDER_STATUSES, statusLabel } from "./orderStatus";
import { FeeAmountOrPercentField } from "./FeeAmountOrPercentField";
import { FulfillmentLocationField } from "./FulfillmentLocationField";
import { updateProduct } from "@/app/dashboard/inventory/_store/inventorySlice";
import { useAdvancedInventory } from "@/app/dashboard/inventory/_store/useAdvancedInventory";
import { inventoryErrorMessage } from "@/lib/inventory/inventoryErrors";
import { PaidIntoField } from "@/components/accounts/PaidIntoField";
import { ShippingPaidFromField } from "@/components/accounts/ShippingPaidFromField";
import { keepPaidInto, takesPaidInto } from "@/lib/utils/moneyAccounts";
import { accountErrorMessage } from "@/app/dashboard/accounts/_lib/accountErrors";
import type { Platform, Currency, Sale, Purchase, Product } from "@/types";

const PLATFORMS: Platform[] = ["amazon", "ebay", "etsy", "shopify", "other"];
const CURRENCIES: Currency[] = ["EUR", "USD", "GBP"];

interface Props {
  open: boolean;
  onClose: () => void;
  onSuccess?: (productName: string) => void;
}

interface FormState {
  platform: Platform;
  marketplace: string;
  /** Marketplace account (056); "" = unassigned. Reset when platform changes. */
  connection_id: string;
  /** Bank a direct sale was paid into (061); "" = none. Reset when platform changes. */
  paid_into: string;
  /** Account that paid the shipping cost (062); "" = through the platform. */
  shipping_paid_from: string;
  product_name: string;
  product_id: string;
  quantity: string;
  unit_price: string;
  currency: Currency;
  date: string;
  description: string;
  vat_included: boolean;
  vat_rate: string;
  status: string; // one of ORDER_STATUSES, or "other"
  customStatus: string;
  restock: boolean;
  shipping_cost: string;
  shipping_charged: string;
  advertising_fee: string;
  platform_fee: string;
  buyer_name: string;
  shipping_address_line1: string;
  shipping_address_line2: string;
  shipping_city: string;
  shipping_state: string;
  shipping_postal_code: string;
  shipping_country: string;
  buyer_phone: string;
  buyer_email: string;
}

const today = () => new Date().toISOString().slice(0, 10);

function makeDefaults(defaultVatRate: number): FormState {
  return {
    platform: "amazon",
    marketplace: "",
    connection_id: "",
    paid_into: "",
    shipping_paid_from: "",
    product_name: "",
    product_id: "",
    quantity: "1",
    unit_price: "",
    currency: "EUR",
    date: today(),
    description: "",
    vat_included: false,
    vat_rate: String(defaultVatRate),
    status: "pending",
    customStatus: "",
    restock: false,
    shipping_cost: "",
    shipping_charged: "",
    advertising_fee: "",
    platform_fee: "",
    buyer_name: "",
    shipping_address_line1: "",
    shipping_address_line2: "",
    shipping_city: "",
    shipping_state: "",
    shipping_postal_code: "",
    shipping_country: "",
    buyer_phone: "",
    buyer_email: "",
  };
}

export function AddSaleModal({ open, onClose, onSuccess }: Props) {
  const dispatch = useAppDispatch();
  const { can } = useAccess();
  const products = useAppSelector((s) => s.inventory.selectorItems);
  const defaultVatRate = useAppSelector((s) => s.companyProfile.profile?.vat_rate ?? 19);
  const accounts = useAppSelector((s) => s.integrations.accounts);
  const { error: toastError } = useToast();
  const [form, setForm] = useState<FormState>(() => makeDefaults(defaultVatRate));
  // Account picker only shows once this platform has 2+ accounts.
  const accountOptions = accountOptionsFor(accounts, form.platform);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showFees, setShowFees] = useState(false);
  const [showShipping, setShowShipping] = useState(false);
  const [showLinkedPurchase, setShowLinkedPurchase] = useState(false);
  const [purchasePrice, setPurchasePrice] = useState("");
  const [purchaseVendor, setPurchaseVendor] = useState("");
  const [purchaseDate, setPurchaseDate] = useState(
    new Date().toISOString().split("T")[0]
  );
  const advanced = useAdvancedInventory();
  const [fulfillment, setFulfillment] = useState({ id: "", touched: false });
  const onFulfillmentChange = useCallback(
    (id: string, touched: boolean) => setFulfillment({ id, touched }),
    []
  );

  function set<K extends keyof FormState>(key: K, value: FormState[K]) {
    setForm((prev) => ({ ...prev, [key]: value }));
  }

  const availableProducts = selectableProducts(products);

  function selectProduct(id: string) {
    const name = productNameFor(products, id);
    setForm((prev) => ({
      ...prev,
      product_id: id,
      product_name: name ?? prev.product_name,
    }));
  }

  const qty = Math.max(1, parseInt(form.quantity) || 1);
  const price = parseFloat(form.unit_price) || 0;
  const total = qty * price;
  const vatRate = parseFloat(form.vat_rate) || 0;
  const vatAmount = form.vat_included ? vatAmountFromGross(total, vatRate) : 0;

  const tracksStock = advanced.active && !!form.product_id;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!form.product_name.trim()) return setError("Product name is required.");
    if (price <= 0) return setError("Unit price must be greater than 0.");
    if (form.status === "other" && !form.customStatus.trim()) return setError("Custom status is required.");
    setError(null);
    setSaving(true);

    try {
      const status = form.status === "other" ? form.customStatus.trim() : form.status;
      const restock = status === "returned" ? form.restock : false;

      const supabase = await createTenantClient();
      const { data: { user } } = await supabase.auth.getUser();

      const shippingCost = form.shipping_cost !== "" ? parseFloat(form.shipping_cost) : null;
      const shippingCharged = form.shipping_charged !== "" ? parseFloat(form.shipping_charged) : null;
      const advertisingFee = form.advertising_fee !== "" ? parseFloat(form.advertising_fee) : null;
      const platformFee = form.platform_fee !== "" ? parseFloat(form.platform_fee) : null;
      const buyerName = form.buyer_name.trim() || null;
      const shippingAddressLine1 = form.shipping_address_line1.trim() || null;
      const shippingAddressLine2 = form.shipping_address_line2.trim() || null;
      const shippingCity = form.shipping_city.trim() || null;
      const shippingState = form.shipping_state.trim() || null;
      const shippingPostalCode = form.shipping_postal_code.trim() || null;
      const shippingCountry = form.shipping_country.trim() || null;
      const buyerPhone = form.buyer_phone.trim() || null;
      const buyerEmail = form.buyer_email.trim() || null;

      const { data, error: dbError } = await supabase
        .from("sales")
        .insert({
          platform: form.platform,
          marketplace: normalizeMarketplace(form.marketplace),
          connection_id: form.connection_id || null,
          product_name: form.product_name.trim(),
          product_id: form.product_id || null,
          quantity: qty,
          unit_price: price,
          total_amount: total,
          currency: form.currency,
          date: form.date,
          description: form.description.trim() || null,
          created_by: user!.id,
          vat_rate: form.vat_included ? vatRate : null,
          vat_amount: form.vat_included ? vatAmount : null,
          shipping_cost: shippingCost,
          shipping_charged: shippingCharged,
          advertising_fee: advertisingFee,
          platform_fee: platformFee,
          status,
          restock,
          buyer_name: buyerName,
          shipping_address_line1: shippingAddressLine1,
          shipping_address_line2: shippingAddressLine2,
          shipping_city: shippingCity,
          shipping_state: shippingState,
          shipping_postal_code: shippingPostalCode,
          shipping_country: shippingCountry,
          buyer_phone: buyerPhone,
          buyer_email: buyerEmail,
          ...(tracksStock ? { fulfillment_location_id: fulfillment.id || null } : {}),
          // Only sent when chosen: it needs Accounts edit and 061 applied.
          ...(takesPaidInto(form.platform) && form.paid_into ? { paid_into_account_id: form.paid_into } : {}),
          // Only sent when chosen: it needs Accounts edit and 062 applied.
          ...(form.shipping_paid_from ? { shipping_paid_from_account_id: form.shipping_paid_from } : {}),
        })
        .select()
        .single<Sale>();

      if (dbError) {
        setError(accountErrorMessage(dbError, inventoryErrorMessage(dbError, "Could not save the order.")));
        return;
      }

      dispatch(addSale(data));

      // Create linked purchase if price was provided — also requires
      // purchases access (defense in depth: the section is hidden from a
      // user without can("purchases", 2), but a stale form shouldn't act on
      // data that got there before an access change either).
      const rawPrice = parseFloat(purchasePrice);
      if (can("purchases", 2) && showLinkedPurchase && !isNaN(rawPrice) && rawPrice > 0) {
        const purchaseQty = parseInt(form.quantity, 10) || 1;
        const { data: newPurchase, error: purchaseError } = await supabase
          .from("purchases")
          .insert({
            product_name: form.product_name,
            product_id: form.product_id || null,
            quantity: purchaseQty,
            unit_price: rawPrice / purchaseQty,
            total_amount: rawPrice,
            currency: form.currency,
            vendor: purchaseVendor.trim() || null,
            date: purchaseDate,
            description: null,
            vat_rate: null,
            vat_amount: null,
            sale_id: data.id,
            created_by: user!.id,
          })
          .select()
          .single();

        if (!purchaseError && newPurchase) {
          dispatch(addPurchase(newPurchase as Purchase));
          try {
            const purchaseLog = await writeAuditLog(supabase, {
              userId: user!.id,
              userEmail: user!.email ?? "",
              action: "create",
              entityType: "purchase",
              entityId: newPurchase.id,
              metadata: { linked_to_sale: data.id },
            });
            if (purchaseLog) dispatch(addAuditLog(purchaseLog));
          } catch {
            // swallow — the linked purchase itself already saved successfully
          }
        } else if (purchaseError) {
          toastError("Linked purchase not saved", "Your order was saved but the linked purchase could not be created — add it manually from the Purchases page.");
        }
      }

      // Re-fetch only the linked product to reflect the stock-sync trigger result.
      if (data.product_id) {
        const { data: freshProduct } = await supabase
          .from("products").select("*").eq("id", data.product_id).single<Product>();
        if (freshProduct) dispatch(updateProduct(freshProduct));
      }

      try {
        const log = await writeAuditLog(supabase, {
          userId: user!.id,
          userEmail: user!.email ?? "",
          action: "create",
          entityType: "sale",
          entityId: data.id,
          metadata: { product_name: data.product_name, platform: data.platform, total_amount: data.total_amount, paid_into_account_id: data.paid_into_account_id ?? null, shipping_paid_from_account_id: data.shipping_paid_from_account_id ?? null },
        });
        if (log) dispatch(addAuditLog(log));
      } catch {
        // swallow — the sale itself already saved successfully
      }

      setForm(makeDefaults(defaultVatRate));
      setShowFees(false);
      setShowShipping(false);
      setShowLinkedPurchase(false);
      setPurchasePrice("");
      setPurchaseVendor("");
      setPurchaseDate(new Date().toISOString().split("T")[0]);
      setFulfillment({ id: "", touched: false });
      onSuccess?.(data.product_name);
      onClose();
    } catch (err) {
      setError(inventoryErrorMessage(err, "Could not save the order. Please check your connection and try again."));
    } finally {
      setSaving(false);
    }
  }

  function handleClose() {
    setForm(makeDefaults(defaultVatRate));
    setError(null);
    setShowFees(false);
    setShowShipping(false);
    setShowLinkedPurchase(false);
    setPurchasePrice("");
    setPurchaseVendor("");
    setPurchaseDate(new Date().toISOString().split("T")[0]);
    setFulfillment({ id: "", touched: false });
    onClose();
  }

  return (
    <Modal
      title="Add Order"
      open={open}
      onClose={handleClose}
      footer={
        <>
          <Button variant="secondary" type="button" onClick={handleClose} disabled={saving}>
            Cancel
          </Button>
          <Button type="submit" form="add-sale-form" disabled={saving}>
            {saving ? "Saving…" : "Add Order"}
          </Button>
        </>
      }
    >
      <form id="add-sale-form" onSubmit={handleSubmit} className="space-y-4">
        {error && (
          <div className="rounded-[var(--radius-btn)] bg-[var(--color-danger-bg)] border border-red-200 px-4 py-3 text-sm text-[var(--color-danger-text)]">
            {error}
          </div>
        )}

        <Field label="Product Name" required>
          <Input
            value={form.product_name}
            onChange={(e) => set("product_name", e.target.value)}
            placeholder="e.g. Wireless Headphones"
            required
          />
        </Field>

        {can("inventory", 1) && (
          <Field label="Inventory Product">
            <Select
              value={form.product_id}
              onChange={(e) => selectProduct(e.target.value)}
            >
              <option value="">— Not tracked —</option>
              {availableProducts.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}{p.sku ? ` (${p.sku})` : ""} — {p.current_stock} in stock
                </option>
              ))}
            </Select>
            {availableProducts.length === 0 && (
              <p className="mt-1 text-xs text-[var(--color-text-muted)]">
                No products currently have stock — record a purchase first to make one sellable here.
              </p>
            )}
          </Field>
        )}

        <Row>
          <Field label="Platform" required>
            <Select
              value={form.platform}
              onChange={(e) =>
                setForm((f) => ({ ...f, platform: e.target.value as Platform, connection_id: "", paid_into: keepPaidInto(f.paid_into, e.target.value) }))
              }
            >
              {PLATFORMS.map((p) => (
                <option key={p} value={p}>
                  {p.charAt(0).toUpperCase() + p.slice(1)}
                </option>
              ))}
            </Select>
          </Field>

          <Field label="Date" required>
            <Input
              type="date"
              value={form.date}
              onChange={(e) => {
                setForm((f) => ({ ...f, date: e.target.value }));
                setPurchaseDate(e.target.value); // keep purchase date in sync with sale date
              }}
              required
            />
          </Field>
        </Row>

        <Field label="Marketplace">
          <Input
            value={form.marketplace}
            onChange={(e) => set("marketplace", e.target.value)}
            placeholder="e.g. amazon.de, ebay.co.uk"
          />
        </Field>

        {accountOptions.length >= 2 && (
          <Field label="Account">
            <Select value={form.connection_id} onChange={(e) => set("connection_id", e.target.value)}>
              <option value="">Unassigned</option>
              {accountOptions.map((a) => (
                <option key={a.id} value={a.id}>{accountLabel(a)}</option>
              ))}
            </Select>
          </Field>
        )}

        <PaidIntoField
          platform={form.platform}
          date={form.date}
          value={form.paid_into}
          onChange={(id) => set("paid_into", id)}
        />

        {tracksStock && (
          <FulfillmentLocationField
            productId={form.product_id}
            platform={form.platform}
            quantity={qty}
            value={fulfillment.id}
            touched={fulfillment.touched}
            onChange={onFulfillmentChange}
            disabled={saving}
          />
        )}

        <Row>
          <Field label="Quantity" required>
            <Input
              type="number"
              min="1"
              step="1"
              value={form.quantity}
              onChange={(e) => set("quantity", e.target.value)}
              required
            />
          </Field>

          <Field label="Currency" required>
            <Select
              value={form.currency}
              onChange={(e) => set("currency", e.target.value as Currency)}
            >
              {CURRENCIES.map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </Select>
          </Field>
        </Row>

        <Field label="Unit Price" required>
          <Input
            type="number"
            min="0.01"
            step="0.01"
            value={form.unit_price}
            onChange={(e) => set("unit_price", e.target.value)}
            placeholder="0.00"
            required
          />
        </Field>

        {price > 0 && (
          <p className="text-xs text-[var(--color-text-muted)]">
            Total: <span className="font-semibold text-[var(--color-success)]">
              {form.currency} {total.toFixed(2)}
            </span>
          </p>
        )}

        <div className="space-y-3 rounded-[var(--radius-card)] border border-[var(--color-border)] p-4">
          <Checkbox
            label="Total includes VAT"
            checked={form.vat_included}
            onChange={(e) => set("vat_included", e.target.checked)}
          />
          {form.vat_included && (
            <>
              <Field label="VAT Rate (%)">
                <Input
                  type="number"
                  min="0"
                  max="100"
                  step="0.1"
                  value={form.vat_rate}
                  onChange={(e) => set("vat_rate", e.target.value)}
                />
              </Field>
              {total > 0 && (
                <p className="text-xs text-[var(--color-text-muted)]">
                  Net {form.currency} {(total - vatAmount).toFixed(2)} · VAT {form.currency} {vatAmount.toFixed(2)} · Gross {form.currency} {total.toFixed(2)}
                </p>
              )}
            </>
          )}
        </div>

        <div className="space-y-3 rounded-[var(--radius-card)] border border-[var(--color-border)] p-4">
          <Field label="Status" required>
            <Select
              value={form.status}
              onChange={(e) => set("status", e.target.value)}
            >
              {ORDER_STATUSES.map((s) => (
                <option key={s} value={s}>{statusLabel(s)}</option>
              ))}
              <option value="other">Other…</option>
            </Select>
          </Field>
          {form.status === "other" && (
            <Field label="Custom Status" required>
              <Input
                value={form.customStatus}
                onChange={(e) => set("customStatus", e.target.value)}
                placeholder="e.g. Awaiting customs"
                required
              />
            </Field>
          )}
          {form.status === "returned" && (
            <Checkbox
              label="Item can be resold (restock inventory)"
              checked={form.restock}
              onChange={(e) => set("restock", e.target.checked)}
            />
          )}
        </div>

        <Field label="Description">
          <Textarea
            value={form.description}
            onChange={(e) => set("description", e.target.value)}
            placeholder="Optional notes…"
          />
        </Field>

        <div className="rounded-[var(--radius-card)] border border-[var(--color-border)]">
          <button
            type="button"
            onClick={() => setShowFees((v) => !v)}
            className="flex w-full items-center justify-between px-4 py-3 text-sm font-medium text-[var(--color-text-strong)] hover:bg-[var(--color-surface-raised)] transition-colors rounded-[var(--radius-card)]"
          >
            <span>Fees &amp; shipping (optional)</span>
            <svg
              xmlns="http://www.w3.org/2000/svg"
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              className={`transition-transform text-[var(--color-text-muted)] ${showFees ? "rotate-180" : ""}`}
            >
              <polyline points="6 9 12 15 18 9" />
            </svg>
          </button>
          {showFees && (
            <div className="px-4 pb-4 space-y-3 border-t border-[var(--color-border)] pt-3">
              <Row>
                <Field label="Shipping Cost (paid by you)">
                  <Input
                    type="number"
                    min="0"
                    step="0.01"
                    value={form.shipping_cost}
                    onChange={(e) => set("shipping_cost", e.target.value)}
                    placeholder="0.00"
                  />
                </Field>
                <Field label="Shipping Charged (billed to buyer)">
                  <Input
                    type="number"
                    min="0"
                    step="0.01"
                    value={form.shipping_charged}
                    onChange={(e) => set("shipping_charged", e.target.value)}
                    placeholder="0.00"
                  />
                </Field>
              </Row>
              <ShippingPaidFromField
                date={form.date}
                value={form.shipping_paid_from}
                onChange={(id) => set("shipping_paid_from", id)}
              />
              <Row>
                <FeeAmountOrPercentField
                  label="Advertising Fee"
                  value={form.advertising_fee}
                  onChange={(v) => set("advertising_fee", v)}
                  itemTotal={total}
                  currency={form.currency}
                />
                <FeeAmountOrPercentField
                  label="Platform Fee"
                  value={form.platform_fee}
                  onChange={(v) => set("platform_fee", v)}
                  itemTotal={total}
                  currency={form.currency}
                />
              </Row>
            </div>
          )}
        </div>

        <div className="rounded-[var(--radius-card)] border border-[var(--color-border)]">
          <button
            type="button"
            onClick={() => setShowShipping((v) => !v)}
            className="flex w-full items-center justify-between px-4 py-3 text-sm font-medium text-[var(--color-text-strong)] hover:bg-[var(--color-surface-raised)] transition-colors rounded-[var(--radius-card)]"
          >
            <span>Shipping Address (optional)</span>
            <svg
              xmlns="http://www.w3.org/2000/svg"
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              className={`transition-transform text-[var(--color-text-muted)] ${showShipping ? "rotate-180" : ""}`}
            >
              <polyline points="6 9 12 15 18 9" />
            </svg>
          </button>
          {showShipping && (
            <div className="px-4 pb-4 space-y-3 border-t border-[var(--color-border)] pt-3">
              <Field label="Buyer Name">
                <Input
                  value={form.buyer_name}
                  onChange={(e) => set("buyer_name", e.target.value)}
                  placeholder="e.g. Jane Buyer"
                />
              </Field>
              <Row>
                <Field label="Address Line 1">
                  <Input
                    value={form.shipping_address_line1}
                    onChange={(e) => set("shipping_address_line1", e.target.value)}
                  />
                </Field>
                <Field label="Address Line 2">
                  <Input
                    value={form.shipping_address_line2}
                    onChange={(e) => set("shipping_address_line2", e.target.value)}
                  />
                </Field>
              </Row>
              <Row>
                <Field label="City">
                  <Input
                    value={form.shipping_city}
                    onChange={(e) => set("shipping_city", e.target.value)}
                  />
                </Field>
                <Field label="State">
                  <Input
                    value={form.shipping_state}
                    onChange={(e) => set("shipping_state", e.target.value)}
                  />
                </Field>
              </Row>
              <Row>
                <Field label="Postal Code">
                  <Input
                    value={form.shipping_postal_code}
                    onChange={(e) => set("shipping_postal_code", e.target.value)}
                  />
                </Field>
                <Field label="Country">
                  <Input
                    value={form.shipping_country}
                    onChange={(e) => set("shipping_country", e.target.value)}
                    placeholder="e.g. DE"
                  />
                </Field>
              </Row>
              <Row>
                <Field label="Phone">
                  <Input
                    type="tel"
                    value={form.buyer_phone}
                    onChange={(e) => set("buyer_phone", e.target.value)}
                  />
                </Field>
                <Field label="Email">
                  <Input
                    type="email"
                    value={form.buyer_email}
                    onChange={(e) => set("buyer_email", e.target.value)}
                  />
                </Field>
              </Row>
            </div>
          )}
        </div>

        {/* ── Purchase cost (optional) — requires purchases access ── */}
        {can("purchases", 2) && (
          <div className="rounded-(--radius-card) border border-(--color-border)">
            <button
              type="button"
              onClick={() => setShowLinkedPurchase((v) => !v)}
              className="flex w-full items-center justify-between px-4 py-3 text-sm font-medium text-(--color-text-strong) hover:bg-(--color-surface-raised) transition-colors rounded-(--radius-card)"
            >
              <span>Purchase cost (optional)</span>
              <ChevronDown
                size={16}
                className={`transition-transform text-(--color-text-muted) ${showLinkedPurchase ? "rotate-180" : ""}`}
              />
            </button>

            {showLinkedPurchase && (
              <div className="px-4 pb-4 space-y-3 border-t border-(--color-border) pt-3">
                <div>
                  <label className="block text-xs font-medium text-(--color-text-muted) mb-1">
                    Purchase Price (total paid)
                    <span className="text-(--color-danger-text) ml-0.5">*</span>
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={purchasePrice}
                    onChange={(e) => setPurchasePrice(e.target.value)}
                    placeholder="0.00"
                    className="w-full rounded-(--radius-btn) border border-(--color-border) bg-(--color-surface) px-3 py-1.5 text-sm text-(--color-text-base) placeholder:text-(--color-text-faint) focus:outline-none focus:ring-2 focus:ring-(--color-primary)"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-(--color-text-muted) mb-1">
                    Vendor
                  </label>
                  <input
                    type="text"
                    value={purchaseVendor}
                    onChange={(e) => setPurchaseVendor(e.target.value)}
                    placeholder="e.g. Alibaba, wholesaler name"
                    className="w-full rounded-(--radius-btn) border border-(--color-border) bg-(--color-surface) px-3 py-1.5 text-sm text-(--color-text-base) placeholder:text-(--color-text-faint) focus:outline-none focus:ring-2 focus:ring-(--color-primary)"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-(--color-text-muted) mb-1">
                    Purchase Date
                  </label>
                  <input
                    type="date"
                    value={purchaseDate}
                    onChange={(e) => setPurchaseDate(e.target.value)}
                    className="w-full rounded-(--radius-btn) border border-(--color-border) bg-(--color-surface) px-3 py-1.5 text-sm text-(--color-text-base) focus:outline-none focus:ring-2 focus:ring-(--color-primary)"
                  />
                </div>
              </div>
            )}
          </div>
        )}
      </form>
    </Modal>
  );
}
