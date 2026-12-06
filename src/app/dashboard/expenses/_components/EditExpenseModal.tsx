"use client";

import { accountErrorMessage } from "@/app/dashboard/accounts/_lib/accountErrors";
import { useState } from "react";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { Field, Input, Select, Textarea, Checkbox, Row } from "@/components/ui/FormFields";
import { useAppDispatch, useAppSelector } from "@/store/hooks";
import { updateExpense } from "../_store/expensesSlice";
import { addAuditLog } from "@/store/slices/auditLogsSlice";
import { createTenantClient } from "@/lib/supabase/client";
import { writeAuditLog } from "@/lib/utils/audit";
import { resolveVatAmount } from "../_lib/vatPreservation";
import { PaidFromField } from "@/components/accounts/PaidFromField";
import { ReceiptUploader } from "./ReceiptUploader";
import { useReceiptAutofill } from "./useReceiptAutofill";
import type { ExpenseCategory, Currency, Expense, ExpenseReceipt } from "@/types";
import { EXPENSE_CATEGORIES, expenseCategoryLabel } from "@/lib/utils/expenseCategories";

const CATEGORIES = EXPENSE_CATEGORIES;
const CURRENCIES: Currency[] = ["EUR", "USD", "GBP"];

interface Props {
  expense: Expense | null;
  onClose: () => void;
  onSuccess?: () => void;
}

interface FormState {
  title: string;
  amount: string;
  currency: Currency;
  category: ExpenseCategory;
  vendor: string;
  date: string;
  description: string;
  vat_included: boolean;
  vat_rate: string;
  vendor_vat_number: string;
  invoice_number: string;
  reason: string;
  receipts: ExpenseReceipt[];
  paid_from_account_id: string;
}

function expenseToForm(e: Expense, defaultVatRate: number): FormState {
  return {
    title: e.title,
    amount: String(e.amount),
    currency: e.currency,
    category: e.category,
    vendor: e.vendor ?? "",
    date: e.date,
    description: e.description ?? "",
    vat_included: e.vat_rate != null || e.vat_amount != null,
    vat_rate: e.vat_rate != null ? String(e.vat_rate) : String(defaultVatRate),
    vendor_vat_number: e.vendor_vat_number ?? "",
    invoice_number: e.invoice_number ?? "",
    reason: "",
    receipts: e.receipts ?? [],
    paid_from_account_id: e.paid_from_account_id ?? "",
  };
}

const blankForm: FormState = {
  title: "", amount: "", currency: "EUR", category: "other", vendor: "", date: "",
  description: "", vat_included: false, vat_rate: "0",
  vendor_vat_number: "", invoice_number: "", reason: "", receipts: [], paid_from_account_id: "",
};

// A saved expense has no "untouched defaults" the way the Add modal's fresh
// form does — only genuinely blank fields fill.
const EDIT_AUTOFILL_BASELINE = {} as const;

export function EditExpenseModal({ expense, onClose, onSuccess }: Props) {
  const dispatch = useAppDispatch();
  const defaultVatRate = useAppSelector((s) => s.companyProfile.profile?.vat_rate ?? 19);
  const [form, setForm] = useState<FormState>(() => (expense ? expenseToForm(expense, defaultVatRate) : blankForm));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [receiptsBusy, setReceiptsBusy] = useState(false);
  const autofill = useReceiptAutofill(form, setForm, EDIT_AUTOFILL_BASELINE);

  // Snapshot of the form exactly as it was populated from `expense`, used to
  // decide whether the user has touched any VAT-relevant input at all — see
  // `resolveVatAmount` for why this must be the form's OWN initial values
  // and not the expense's raw fields. Re-derived during render (the React-
  // documented "adjusting state when a prop changes" pattern, not an effect)
  // whenever `expense.id` differs from the id it was last captured for, so a
  // second edit never compares against the first row's values — `page.tsx`
  // also remounts this modal per row via `key={editTarget?.id}`, but this
  // doesn't rely on that.
  const [loadedExpenseId, setLoadedExpenseId] = useState<string | null>(expense?.id ?? null);
  const [initialForm, setInitialForm] = useState<FormState>(form);
  if ((expense?.id ?? null) !== loadedExpenseId) {
    setLoadedExpenseId(expense?.id ?? null);
    setInitialForm(expense ? expenseToForm(expense, defaultVatRate) : blankForm);
  }

  function set<K extends keyof FormState>(key: K, value: FormState[K]) {
    autofill.clearHighlight(key);
    setForm((prev) => ({ ...prev, [key]: value }));
  }

  // An expense amount may be NEGATIVE (a credit note — "Erstattung von
  // Verkäufergebühren", −123.81) or ZERO, and the importer creates exactly
  // those rows. `expenses_amount_check` was dropped in migration 032 for this
  // reason, so only a NON-NUMERIC entry is invalid — mirroring
  // `validateExpenseRow`'s `Number.isFinite` rule in `expenseImportFormats.ts`.
  // Do not reintroduce an `amount > 0` guard: it makes every imported credit
  // note permanently uneditable through this form.
  const parsedAmount = parseFloat(form.amount);
  const amountIsValid = Number.isFinite(parsedAmount);
  const amount = amountIsValid ? parsedAmount : 0;
  const vatRate = parseFloat(form.vat_rate) || 0;

  const vatAmount = resolveVatAmount({
    current: form,
    initial: initialForm,
    storedVatAmount: expense?.vat_amount ?? null,
    amount,
    vatRate,
  });
  // Display-only: the preview line always shows a figure, even for a stored
  // `null` (rate with no known amount) — the write below keeps the real value.
  const displayVatAmount = vatAmount ?? 0;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!expense) return;
    if (!form.title.trim()) return setError("Title is required.");
    if (!amountIsValid) return setError("Amount must be a number.");
    if (!form.reason.trim()) return setError("Reason for edit is required.");
    setError(null);
    setSaving(true);

    const supabase = await createTenantClient();
    const { data: { user } } = await supabase.auth.getUser();

    const { data, error: dbError } = await supabase
      .from("expenses")
      .update({
        title: form.title.trim(),
        amount,
        currency: form.currency,
        category: form.category,
        vendor: form.vendor.trim() || null,
        date: form.date,
        description: form.description.trim() || null,
        vat_rate: form.vat_included ? vatRate : null,
        vat_amount: vatAmount,
        vendor_vat_number: form.vendor_vat_number.trim() || null,
        invoice_number: form.invoice_number.trim() || null,
        receipts: form.receipts,
        paid_from_account_id: form.paid_from_account_id || null,
      })
      .eq("id", expense.id)
      .select()
      .single<Expense>();

    if (dbError) {
      setError(dbError.message.includes("MONEY_") ? accountErrorMessage(dbError, dbError.message) : dbError.message);
      setSaving(false);
      return;
    }

    dispatch(updateExpense(data));
    autofill.reset();

    const log = await writeAuditLog(supabase, {
      userId: user!.id,
      userEmail: user!.email ?? "",
      action: "update",
      entityType: "expense",
      entityId: expense.id,
      metadata: {
        before: { title: expense.title, amount: expense.amount, category: expense.category, vendor: expense.vendor, currency: expense.currency, date: expense.date, vat_rate: expense.vat_rate, vat_amount: expense.vat_amount, vendor_vat_number: expense.vendor_vat_number, invoice_number: expense.invoice_number, receipts: expense.receipts },
        after:  { title: data.title, amount: data.amount, category: data.category, vendor: data.vendor, currency: data.currency, date: data.date, vat_rate: data.vat_rate, vat_amount: data.vat_amount, vendor_vat_number: data.vendor_vat_number, invoice_number: data.invoice_number, receipts: data.receipts },
        reason: form.reason.trim(),
      },
    });
    if (log) dispatch(addAuditLog(log));

    setSaving(false);
    onSuccess?.();
    onClose();
  }

  function handleClose() {
    autofill.reset();
    onClose();
  }

  return (
    <Modal
      title="Edit Expense"
      open={!!expense}
      onClose={handleClose}
      footer={
        <>
          <Button variant="secondary" type="button" onClick={handleClose} disabled={saving}>Cancel</Button>
          <Button type="submit" form="edit-expense-form" disabled={saving || receiptsBusy || autofill.fillingPath !== null}>
            {saving ? "Saving…" : receiptsBusy ? "Uploading…" : autofill.fillingPath ? "Reading receipt…" : "Save Changes"}
          </Button>
        </>
      }
    >
      <form id="edit-expense-form" onSubmit={handleSubmit} className="space-y-4">
        {error && (
          <div className="rounded-[var(--radius-btn)] bg-[var(--color-danger-bg)] border border-red-200 px-4 py-3 text-sm text-[var(--color-danger-text)]">
            {error}
          </div>
        )}

        <Field label="Title" required>
          <Input value={form.title} onChange={(e) => set("title", e.target.value)} required />
        </Field>

        <Row>
          <Field label="Category" required>
            <Select
              value={form.category}
              onChange={(e) => set("category", e.target.value as ExpenseCategory)}
              className={autofill.highlight("category")}
            >
              {CATEGORIES.map((c) => (
                <option key={c} value={c}>{expenseCategoryLabel(c)}</option>
              ))}
            </Select>
          </Field>
          <Field label="Date" required>
            <Input
              type="date"
              value={form.date}
              onChange={(e) => set("date", e.target.value)}
              required
              className={autofill.highlight("date")}
            />
          </Field>
        </Row>

        <Row>
          <Field label="Amount" required>
            {/* No `min` — a credit note is a negative expense, and the browser's
                own constraint validation would otherwise block Save before
                `handleSubmit` ever runs. See the amount comment above. */}
            <Input
              type="number"
              step="0.01"
              value={form.amount}
              onChange={(e) => set("amount", e.target.value)}
              required
              className={autofill.highlight("amount")}
            />
          </Field>
          <Field label="Currency" required>
            <Select
              value={form.currency}
              onChange={(e) => set("currency", e.target.value as Currency)}
              className={autofill.highlight("currency")}
            >
              {CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}
            </Select>
          </Field>
        </Row>

        {expense?.original_currency && expense.original_total_amount !== null && expense.fx_rate !== null && (
          <p className="text-xs text-[var(--color-text-faint)]">
            Originally {expense.original_currency} {expense.original_total_amount.toFixed(2)} @{" "}
            {expense.fx_rate.toFixed(5)}
            {expense.fx_rate_date ? ` (ECB ${expense.fx_rate_date})` : ""}
          </p>
        )}

        <Field label="Vendor">
          <Input
            value={form.vendor}
            onChange={(e) => set("vendor", e.target.value)}
            placeholder="Optional"
            className={autofill.highlight("vendor")}
          />
        </Field>

        <PaidFromField
          value={form.paid_from_account_id}
          onChange={(id) => set("paid_from_account_id", id)}
          currentId={expense?.paid_from_account_id ?? null}
        />

        <Row>
          <Field label="Invoice Number">
            <Input
              value={form.invoice_number}
              onChange={(e) => set("invoice_number", e.target.value)}
              placeholder="e.g. RE-2024-001"
              className={autofill.highlight("invoice_number")}
            />
          </Field>
          <Field label="Vendor VAT Number">
            <Input
              value={form.vendor_vat_number}
              onChange={(e) => set("vendor_vat_number", e.target.value)}
              placeholder="e.g. DE123456789"
              className={autofill.highlight("vendor_vat_number")}
            />
          </Field>
        </Row>

        <div className="space-y-3 rounded-[var(--radius-card)] border border-[var(--color-border)] p-4">
          <Checkbox
            label="Amount includes VAT"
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
                  className={autofill.highlight("vat_rate")}
                />
              </Field>
              {/* Gated on "is a number", not "> 0" — a credit note's breakdown
                  is exactly the one a user needs to see. */}
              {amountIsValid && (
                <p className="text-xs text-[var(--color-text-muted)]">
                  Net {form.currency} {(amount - displayVatAmount).toFixed(2)} · VAT {form.currency} {displayVatAmount.toFixed(2)} · Gross {form.currency} {amount.toFixed(2)}
                </p>
              )}
            </>
          )}
        </div>

        <Field label="Receipts">
          <ReceiptUploader
            receipts={form.receipts}
            setReceipts={(receipts) => set("receipts", receipts)}
            expenseId={expense?.id ?? null}
            onExpenseCreated={async () => expense!.id}
            onBusyChange={setReceiptsBusy}
            disabled={saving}
            onFillFromReceipt={autofill.fillFromReceipt}
            fillingPath={autofill.fillingPath}
          />
        </Field>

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
