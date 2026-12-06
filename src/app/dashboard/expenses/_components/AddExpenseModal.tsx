"use client";

import { accountErrorMessage } from "@/app/dashboard/accounts/_lib/accountErrors";
import { useMemo, useState } from "react";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { Field, Input, Select, Textarea, Checkbox, Row } from "@/components/ui/FormFields";
import { useAppDispatch, useAppSelector } from "@/store/hooks";
import { useAccess } from "@/store/useAccess";
import { addExpense } from "../_store/expensesSlice";
import { addAuditLog } from "@/store/slices/auditLogsSlice";
import { createTenantClient } from "@/lib/supabase/client";
import { writeAuditLog } from "@/lib/utils/audit";
import { vatAmountFromGross } from "@/lib/utils/currency";
import { PaidFromField } from "@/components/accounts/PaidFromField";
import { useMoneyAccounts } from "@/components/accounts/useMoneyAccounts";
import { pickDefaultPaidFrom, readLastPaidFrom, rememberPaidFrom } from "@/lib/utils/moneyAccounts";
import { ReceiptUploader } from "./ReceiptUploader";
import { useReceiptAutofill } from "./useReceiptAutofill";
import type { ExpenseCategory, Currency, Expense, ExpenseReceipt } from "@/types";
import { EXPENSE_CATEGORIES, expenseCategoryLabel } from "@/lib/utils/expenseCategories";

const CATEGORIES = EXPENSE_CATEGORIES;
const CURRENCIES: Currency[] = ["EUR", "USD", "GBP"];

interface Props {
  open: boolean;
  onClose: () => void;
  onSuccess?: (title: string) => void;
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
  receipts: ExpenseReceipt[];
  paid_from_account_id: string;
}

const today = () => new Date().toISOString().slice(0, 10);

function makeDefaults(defaultVatRate: number): FormState {
  return {
    title: "",
    amount: "",
    currency: "EUR",
    category: "other",
    vendor: "",
    date: today(),
    description: "",
    vat_included: false,
    vat_rate: String(defaultVatRate),
    vendor_vat_number: "",
    invoice_number: "",
    receipts: [],
    paid_from_account_id: "",
  };
}

export function AddExpenseModal({ open, onClose, onSuccess }: Props) {
  const dispatch = useAppDispatch();
  const { can } = useAccess();
  const canEditPaidFrom = can("accounts", 2);
  const defaultVatRate = useAppSelector((s) => s.companyProfile.profile?.vat_rate ?? 19);
  const [form, setForm] = useState<FormState>(() => makeDefaults(defaultVatRate));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [receiptsBusy, setReceiptsBusy] = useState(false);

  // Values that still count as "untouched" for autofill — a receipt may
  // replace today's date, EUR and "other", never anything typed.
  const autofillBaseline = useMemo(() => {
    const d = makeDefaults(defaultVatRate);
    return { currency: d.currency, category: d.category, date: d.date };
  }, [defaultVatRate]);
  const autofill = useReceiptAutofill(form, setForm, autofillBaseline);

  // Client-generated id for a not-yet-saved expense — lets ReceiptUploader
  // build a real Storage path immediately with NO early row insert, so
  // there's nothing to clean up if the user cancels. (An earlier version of
  // this modal inserted the row early and deleted it on cancel — that
  // cleanup DELETE silently no-ops under RLS for any tenant member who
  // isn't admin/super_admin or `delete_expense`-override, since
  // `expenses_delete` is far stricter than `expenses_insert`. Generating
  // the id client-side avoids the problem instead of working around it: a
  // cancelled attachment just orphans a Storage file, the same accepted
  // tradeoff `ImageGrid.tsx` already has for an abandoned listing draft.)
  const [pendingId, setPendingId] = useState(() => crypto.randomUUID());

  // The modal never unmounts (page.tsx only toggles `open`) — a fresh id is
  // needed every time it reopens, or a second Add session would try to
  // reuse an id already consumed by the first session's successful submit.
  // Adjusted during render off an `open` transition (the same
  // React-documented "adjusting state when a prop changes" pattern
  // `EditExpenseModal` uses for `loadedExpenseId`/`initialForm`), not an
  // effect — this repo's `react-hooks/set-state-in-effect` lint rule
  // forbids a synchronous `setState` inside a `useEffect` body.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setPendingId(crypto.randomUUID());
  }

  // Remembered "Paid from" default, applied once per open during render
  // (no effect — `react-hooks/set-state-in-effect`).
  const { accounts, loaded: accountsLoaded } = useMoneyAccounts();
  const [paidFromDefaulted, setPaidFromDefaulted] = useState(false);
  if (!open && paidFromDefaulted) setPaidFromDefaulted(false);
  if (open && accountsLoaded && canEditPaidFrom && !paidFromDefaulted) {
    setPaidFromDefaulted(true);
    const def = pickDefaultPaidFrom(readLastPaidFrom("expenses"), accounts, {});
    if (def) setForm((f) => (f.paid_from_account_id ? f : { ...f, paid_from_account_id: def }));
  }

  function set<K extends keyof FormState>(key: K, value: FormState[K]) {
    autofill.clearHighlight(key);
    setForm((prev) => ({ ...prev, [key]: value }));
  }

  // An expense amount may be NEGATIVE (a credit note) or ZERO — only a
  // NON-NUMERIC entry is invalid. The importer creates negative expenses from
  // a German VAT ledger's credit-note lines (migration 032 dropped
  // `expenses_amount_check`), and it would be incoherent for the app to import
  // a shape it refuses to let a user type by hand. Do not reintroduce an
  // `amount > 0` guard here or in `EditExpenseModal`.
  const parsedAmount = parseFloat(form.amount);
  const amountIsValid = Number.isFinite(parsedAmount);
  const amount = amountIsValid ? parsedAmount : 0;
  const vatRate = parseFloat(form.vat_rate) || 0;
  // `vatAmountFromGross` is linear in `gross`, so a negative gross yields
  // negative input tax — the correct sign for a credit note.
  const vatAmount = form.vat_included ? vatAmountFromGross(amount, vatRate) : 0;

  function buildRow() {
    return {
      title: form.title.trim(),
      amount,
      currency: form.currency,
      category: form.category,
      vendor: form.vendor.trim() || null,
      date: form.date,
      description: form.description.trim() || null,
      vat_rate: form.vat_included ? vatRate : null,
      vat_amount: form.vat_included ? vatAmount : null,
      vendor_vat_number: form.vendor_vat_number.trim() || null,
      invoice_number: form.invoice_number.trim() || null,
      receipts: form.receipts,
      paid_from_account_id: form.paid_from_account_id || null,
    };
  }

  // Kept only so ReceiptUploader's prop contract is satisfied — `expenseId`
  // is never null now (see `pendingId` above), so this is never actually
  // called. Mirrors EditExpenseModal's own trivial `async () => expense!.id`.
  async function handleExpenseCreated(): Promise<string> {
    return pendingId;
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!form.title.trim()) return setError("Title is required.");
    if (!amountIsValid) return setError("Amount must be a number.");
    setError(null);
    setSaving(true);

    const supabase = await createTenantClient();
    const { data: { user } } = await supabase.auth.getUser();

    const { data, error: dbError } = await supabase
      .from("expenses")
      .insert({ id: pendingId, ...buildRow(), created_by: user!.id })
      .select()
      .single<Expense>();

    if (dbError) {
      setError(accountErrorMessage(dbError, "Could not save the expense."));
      setSaving(false);
      return;
    }

    dispatch(addExpense(data));
    if (canEditPaidFrom) rememberPaidFrom("expenses", form.paid_from_account_id);

    const log = await writeAuditLog(supabase, {
      userId: user!.id,
      userEmail: user!.email ?? "",
      action: "create",
      entityType: "expense",
      entityId: data.id,
      metadata: { title: data.title, category: data.category, amount: data.amount },
    });
    if (log) dispatch(addAuditLog(log));

    setForm(makeDefaults(defaultVatRate));
    autofill.reset();
    setSaving(false);
    onSuccess?.(data.title);
    onClose();
  }

  function handleClose() {
    setForm(makeDefaults(defaultVatRate));
    autofill.reset();
    setError(null);
    onClose();
  }

  return (
    <Modal
      title="Add Expense"
      open={open}
      onClose={handleClose}
      footer={
        <>
          <Button variant="secondary" type="button" onClick={handleClose} disabled={saving || receiptsBusy}>
            Cancel
          </Button>
          <Button type="submit" form="add-expense-form" disabled={saving || receiptsBusy || autofill.fillingPath !== null}>
            {saving ? "Saving…" : receiptsBusy ? "Uploading…" : autofill.fillingPath ? "Reading receipt…" : "Add Expense"}
          </Button>
        </>
      }
    >
      <form id="add-expense-form" onSubmit={handleSubmit} className="space-y-4">
        {error && (
          <div className="rounded-[var(--radius-btn)] bg-[var(--color-danger-bg)] border border-red-200 px-4 py-3 text-sm text-[var(--color-danger-text)]">
            {error}
          </div>
        )}

        <Field label="Title" required>
          <Input
            value={form.title}
            onChange={(e) => set("title", e.target.value)}
            placeholder="e.g. Amazon Shipping Fee"
            required
          />
        </Field>

        <Row>
          <Field label="Category" required>
            <Select
              value={form.category}
              onChange={(e) => set("category", e.target.value as ExpenseCategory)}
              className={autofill.highlight("category")}
            >
              {CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {expenseCategoryLabel(c)}
                </option>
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
            {/* No `min` — a credit note is a negative expense, and the
                browser's own constraint validation would otherwise block
                submit before `handleSubmit` ever runs. See the amount comment
                above. */}
            <Input
              type="number"
              step="0.01"
              value={form.amount}
              onChange={(e) => set("amount", e.target.value)}
              placeholder="0.00"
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
              {CURRENCIES.map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </Select>
          </Field>
        </Row>

        <Field label="Vendor">
          <Input
            value={form.vendor}
            onChange={(e) => set("vendor", e.target.value)}
            placeholder="e.g. DHL, Google Ads…"
            className={autofill.highlight("vendor")}
          />
        </Field>

        <PaidFromField value={form.paid_from_account_id} onChange={(id) => set("paid_from_account_id", id)} />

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
                  Net {form.currency} {(amount - vatAmount).toFixed(2)} · VAT {form.currency} {vatAmount.toFixed(2)} · Gross {form.currency} {amount.toFixed(2)}
                </p>
              )}
            </>
          )}
        </div>

        <Field label="Receipts">
          <ReceiptUploader
            receipts={form.receipts}
            setReceipts={(receipts) => set("receipts", receipts)}
            expenseId={pendingId}
            onExpenseCreated={handleExpenseCreated}
            onBusyChange={setReceiptsBusy}
            disabled={saving}
            onFillFromReceipt={autofill.fillFromReceipt}
            fillingPath={autofill.fillingPath}
          />
        </Field>

        <Field label="Description">
          <Textarea
            value={form.description}
            onChange={(e) => set("description", e.target.value)}
            placeholder="Optional notes…"
          />
        </Field>
      </form>
    </Modal>
  );
}
