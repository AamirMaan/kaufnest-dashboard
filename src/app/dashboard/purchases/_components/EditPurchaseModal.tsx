"use client";

import { accountErrorMessage } from "@/app/dashboard/accounts/_lib/accountErrors";
import { useState } from "react";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { Field, Input, Select, Textarea, Checkbox, Row } from "@/components/ui/FormFields";
import { useAppDispatch, useAppSelector } from "@/store/hooks";
import { useAccess } from "@/store/useAccess";
import { updatePurchase } from "../_store/purchasesSlice";
import { updateProduct } from "@/app/dashboard/inventory/_store/inventorySlice";
import { addAuditLog } from "@/store/slices/auditLogsSlice";
import { createTenantClient } from "@/lib/supabase/client";
import { writeAuditLog } from "@/lib/utils/audit";
import { vatAmountFromGross } from "@/lib/utils/currency";
import { useAdvancedInventory } from "@/app/dashboard/inventory/_store/useAdvancedInventory";
import { inventoryErrorMessage } from "@/lib/inventory/inventoryErrors";
import { isTrackedByLedger } from "@/app/dashboard/inventory/_lib/advancedInventory";
import { PaidFromField } from "@/components/accounts/PaidFromField";
import { PurchaseInventoryFields } from "./PurchaseInventoryFields";
import {
  isPurchaseInventoryFieldsValid,
  purchaseInventoryFieldsFrom,
  purchaseInventoryPayload,
} from "../_lib/purchaseInventoryFields";
import { purchaseAmounts } from "../_lib/purchaseAmounts";
import type { Currency, Purchase, Product } from "@/types";

const CURRENCIES: Currency[] = ["EUR", "USD", "GBP"];

interface Props {
  purchase: Purchase | null;
  onClose: () => void;
  onSuccess?: () => void;
}

interface FormState {
  product_name: string;
  product_id: string;
  quantity: string;
  total_amount: string;
  currency: Currency;
  vendor: string;
  date: string;
  description: string;
  vat_included: boolean;
  vat_rate: string;
  reason: string;
  paid_from_account_id: string;
}

function purchaseToForm(p: Purchase, defaultVatRate: number): FormState {
  return {
    product_name: p.product_name,
    product_id: p.product_id ?? "",
    quantity: String(p.quantity),
    total_amount: String(p.total_amount),
    currency: p.currency,
    vendor: p.vendor ?? "",
    date: p.date,
    description: p.description ?? "",
    vat_included: p.vat_rate != null,
    vat_rate: p.vat_rate != null ? String(p.vat_rate) : String(defaultVatRate),
    reason: "",
    paid_from_account_id: p.paid_from_account_id ?? "",
  };
}

const blankForm: FormState = {
  product_name: "", product_id: "", quantity: "1", total_amount: "", currency: "EUR",
  vendor: "", date: "", description: "", vat_included: false, vat_rate: "0", reason: "",
  paid_from_account_id: "",
};

export function EditPurchaseModal({ purchase, onClose, onSuccess }: Props) {
  const dispatch = useAppDispatch();
  const { can } = useAccess();
  const products = useAppSelector((s) => s.inventory.selectorItems);
  const defaultVatRate = useAppSelector((s) => s.companyProfile.profile?.vat_rate ?? 19);
  const [form, setForm] = useState<FormState>(() => (purchase ? purchaseToForm(purchase, defaultVatRate) : blankForm));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const advanced = useAdvancedInventory();
  const [inv, setInv] = useState(() => purchaseInventoryFieldsFrom(purchase ?? {}));

  function set<K extends keyof FormState>(key: K, value: FormState[K]) {
    setForm((prev) => ({ ...prev, [key]: value }));
  }

  function selectProduct(id: string) {
    const product = products.find((p) => p.id === id);
    setForm((prev) => ({
      ...prev,
      product_id: id,
      product_name: product ? product.name : prev.product_name,
    }));
  }

  const { quantity: qty, total, unitPrice: derivedPrice } = purchaseAmounts(form.total_amount, form.quantity);
  // Keep the stored unit price unless an amount actually changed, so editing
  // e.g. the vendor never rewrites unit_price on rows where it isn't total/qty.
  const amountsChanged = !purchase || qty !== purchase.quantity || total !== Number(purchase.total_amount);
  const price = amountsChanged ? derivedPrice : Number(purchase.unit_price);
  const qtyChanged = !!purchase && qty !== purchase.quantity;
  const vatRate = parseFloat(form.vat_rate) || 0;
  const vatAmount = form.vat_included ? vatAmountFromGross(total, vatRate) : 0;

  // The ledger triggers ignore UPDATEs of rows created before advanced
  // inventory was enabled, so a legacy purchase gets a note, not the fields.
  const linkedWhileActive = advanced.active && !!form.product_id;
  const tracksStock = linkedWhileActive && !!purchase && isTrackedByLedger(purchase.created_at, advanced.settings);
  const defaultLocationName = advanced.locations.find((l) => l.id === advanced.settings?.default_location_id)?.name ?? null;

  // Mirrors exactly what handleSubmit rejects, so Save is never clickable when it can't succeed.
  const isFormValid =
    !!form.product_name.trim() &&
    (!amountsChanged || derivedPrice > 0) &&
    !!form.reason.trim() &&
    (!tracksStock || isPurchaseInventoryFieldsValid(inv));

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!purchase) return;
    if (!form.product_name.trim()) return setError("Product name is required.");
    if (total <= 0) return setError("Total must be greater than 0.");
    if (amountsChanged && derivedPrice <= 0) return setError("Total is too small for this quantity — the unit price would round to 0.00.");
    if (!form.reason.trim()) return setError("Reason for edit is required.");
    if (tracksStock && !isPurchaseInventoryFieldsValid(inv)) return setError("Landed costs must be zero or a positive number.");
    setError(null);
    setSaving(true);

    try {
      const supabase = await createTenantClient();
      const { data: { user } } = await supabase.auth.getUser();

      const { data, error: dbError } = await supabase
        .from("purchases")
        .update({
          product_name: form.product_name.trim(),
          product_id: form.product_id || null,
          quantity: qty,
          unit_price: price,
          total_amount: total,
          currency: form.currency,
          vendor: form.vendor.trim() || null,
          date: form.date,
          description: form.description.trim() || null,
          vat_rate: form.vat_included ? vatRate : null,
          vat_amount: form.vat_included ? vatAmount : null,
          paid_from_account_id: form.paid_from_account_id || null,
          ...(tracksStock ? purchaseInventoryPayload(inv) : {}),
        })
        .eq("id", purchase.id)
        .select()
        .single<Purchase>();

      if (dbError) {
        setError(dbError.message?.includes("MONEY_") ? accountErrorMessage(dbError, "Could not save the purchase.") : inventoryErrorMessage(dbError, "Could not save the purchase."));
        return;
      }

      dispatch(updatePurchase(data));

      // Re-fetch product(s) whose stock the trigger may have changed.
      // product_id could have changed, so refresh both old and new if they differ.
      const productIdsToRefresh = new Set(
        [purchase.product_id, data.product_id].filter((id): id is string => !!id)
      );
      for (const pid of productIdsToRefresh) {
        const { data: fresh } = await supabase.from("products").select("*").eq("id", pid).single<Product>();
        if (fresh) dispatch(updateProduct(fresh));
      }

      // An audit-write failure must never turn an already-saved purchase into a failure toast.
      try {
        const log = await writeAuditLog(supabase, {
          userId: user!.id,
          userEmail: user!.email ?? "",
          action: "update",
          entityType: "purchase",
          entityId: purchase.id,
          metadata: {
            before: {
              product_name: purchase.product_name, product_id: purchase.product_id, quantity: purchase.quantity,
              unit_price: purchase.unit_price, total_amount: purchase.total_amount, vendor: purchase.vendor, currency: purchase.currency, date: purchase.date,
              vat_rate: purchase.vat_rate, vat_amount: purchase.vat_amount,
              location_id: purchase.location_id ?? null, freight_cost: purchase.freight_cost ?? null,
              customs_cost: purchase.customs_cost ?? null, other_cost: purchase.other_cost ?? null,
            },
            after: {
              product_name: data.product_name, product_id: data.product_id, quantity: data.quantity,
              unit_price: data.unit_price, total_amount: data.total_amount, vendor: data.vendor, currency: data.currency, date: data.date,
              vat_rate: data.vat_rate, vat_amount: data.vat_amount,
              location_id: data.location_id ?? null, freight_cost: data.freight_cost ?? null,
              customs_cost: data.customs_cost ?? null, other_cost: data.other_cost ?? null,
            },
            reason: form.reason.trim(),
          },
        });
        if (log) dispatch(addAuditLog(log));
      } catch {
        // swallow — the purchase itself already saved successfully
      }

      onSuccess?.();
      onClose();
    } catch (err) {
      setError(inventoryErrorMessage(err, "Could not save the purchase. Please check your connection and try again."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      title="Edit Purchase"
      open={!!purchase}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" type="button" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button type="submit" form="edit-purchase-form" disabled={saving || !isFormValid}>
            {saving ? "Saving…" : "Save Changes"}
          </Button>
        </>
      }
    >
      <form id="edit-purchase-form" onSubmit={handleSubmit} className="space-y-4">
        {error && (
          <div className="rounded-[var(--radius-btn)] bg-[var(--color-danger-bg)] border border-red-200 px-4 py-3 text-sm text-[var(--color-danger-text)]">
            {error}
          </div>
        )}

        <Field label="Product Name" required>
          <Input value={form.product_name} onChange={(e) => set("product_name", e.target.value)} required />
        </Field>

        {can("inventory", 1) && (
          <Field label="Inventory Product">
            <Select value={form.product_id} onChange={(e) => selectProduct(e.target.value)}>
              <option value="">— Not tracked —</option>
              {products.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}{p.sku ? ` (${p.sku})` : ""}
                </option>
              ))}
            </Select>
          </Field>
        )}

        <Row>
          <Field label="Vendor">
            <Input value={form.vendor} onChange={(e) => set("vendor", e.target.value)} placeholder="Optional" />
          </Field>
          <Field label="Date" required>
            <Input type="date" value={form.date} onChange={(e) => set("date", e.target.value)} required />
          </Field>
        </Row>

        <PaidFromField
          value={form.paid_from_account_id}
          onChange={(id) => set("paid_from_account_id", id)}
          excludePlatform
          currentId={purchase?.paid_from_account_id ?? null}
        />

        <Row>
          <Field label="Quantity" required>
            <Input type="number" min="1" step="1" value={form.quantity} onChange={(e) => set("quantity", e.target.value)} required />
          </Field>
          <Field label="Currency" required>
            <Select value={form.currency} onChange={(e) => set("currency", e.target.value as Currency)}>
              {CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}
            </Select>
          </Field>
        </Row>

        <Field label="Total Paid" required>
          <Input type="number" step="any" value={form.total_amount} onChange={(e) => set("total_amount", e.target.value)} required />
        </Field>

        {total > 0 && (
          <p className="text-xs text-[var(--color-text-muted)]">
            Unit price: <span className="font-semibold text-[var(--color-warning)]">{form.currency} {price.toFixed(2)}</span>
            {/* Unchanged amounts show the stored price, which may not be total ÷ qty. */}
            {amountsChanged && qty > 1 && ` (${form.currency} ${total.toFixed(2)} ÷ ${qty})`}
          </p>
        )}

        {amountsChanged && total > 0 && derivedPrice <= 0 && (
          <p className="text-xs text-[var(--color-danger-text)]">
            Total is too small for this quantity — the unit price would round to {form.currency} 0.00.
          </p>
        )}

        {qtyChanged && total === Number(purchase.total_amount) && (
          <p className="text-xs text-[var(--color-warning)]">
            Quantity changed but Total Paid didn&apos;t — update the total if you paid a different amount.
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

        {tracksStock && (
          <PurchaseInventoryFields
            value={inv}
            onChange={setInv}
            locations={advanced.locations}
            defaultLocationName={defaultLocationName}
            quantity={qty}
            totalAmount={total}
            vatAmount={vatAmount}
            currency={form.currency}
            disabled={saving}
          />
        )}
        {linkedWhileActive && !tracksStock && (
          <p className="text-xs text-[var(--color-text-muted)]">
            This purchase predates batch tracking, so its location and landed costs aren&apos;t tracked.
          </p>
        )}

        <Field label="Description">
          <Textarea value={form.description} onChange={(e) => set("description", e.target.value)} placeholder="Optional notes…" />
        </Field>

        <Field label="Reason for Edit" required>
          <Textarea
            value={form.reason}
            onChange={(e) => set("reason", e.target.value)}
            placeholder="Briefly explain why this record is being edited…"
            required
          />
        </Field>
      </form>
    </Modal>
  );
}
