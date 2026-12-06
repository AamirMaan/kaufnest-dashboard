"use client";

import { useState } from "react";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { Field, Input, Row, Select, Textarea } from "@/components/ui/FormFields";
import { useToast } from "@/components/ui/Toast";
import { useAppDispatch } from "@/store/hooks";
import { addAuditLog } from "@/store/slices/auditLogsSlice";
import { createTenantClient } from "@/lib/supabase/client";
import { writeAuditLog } from "@/lib/utils/audit";
import { formatCurrency } from "@/lib/utils/currency";
import { localDateISO } from "@/app/dashboard/_lib/recordTransfer";
import { useMoneyAccounts } from "@/components/accounts/useMoneyAccounts";
import type { Currency, MoneyMovement, MoneyMovementType } from "@/types";
import { accountErrorMessage } from "../_lib/accountErrors";
import {
  MOVEMENT_LABELS, MOVEMENT_TYPES, accountsFor, isMovementFormValid, movementInsertPayload, type MovementForm,
} from "../_lib/movementRules";

interface Props {
  initial?: Partial<MovementForm>;
  currency: Currency;
  onClose: () => void;
  onSaved: () => void;
}

export function RecordMovementModal({ initial, currency, onClose, onSaved }: Props) {
  const dispatch = useAppDispatch();
  const { success, error: toastError } = useToast();
  const { accounts } = useMoneyAccounts();
  const [form, setForm] = useState<MovementForm>({
    type: "card_payment", fromId: "", toId: "", amount: "", date: localDateISO(new Date()), notes: "", ...initial,
  });
  const [saving, setSaving] = useState(false);
  const fromOptions = accountsFor("from", form.type, accounts);
  const toOptions = accountsFor("to", form.type, accounts).filter((a) => a.id !== form.fromId);
  const isFormValid = isMovementFormValid(form, accounts);
  const set = <K extends keyof MovementForm>(k: K, v: MovementForm[K]) => setForm((f) => ({ ...f, [k]: v }));

  function setType(type: MoneyMovementType) {
    // Keep a side only if it is still allowed for the new type.
    setForm((f) => ({
      ...f,
      type,
      fromId: accountsFor("from", type, accounts).some((a) => a.id === f.fromId) ? f.fromId : "",
      toId: accountsFor("to", type, accounts).some((a) => a.id === f.toId) ? f.toId : "",
    }));
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!isFormValid) return;
    setSaving(true);
    try {
      const supabase = await createTenantClient();
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) {
        toastError("Session expired", "Please refresh and try again.");
        return;
      }
      const { data, error } = await supabase
        .from("money_movements")
        .insert(movementInsertPayload(form, accounts, user.id))
        .select()
        .single<MoneyMovement>();
      if (error || !data) {
        toastError("Failed to record movement", accountErrorMessage(error, "Please try again."));
        return; // keep the form so the user can fix and retry
      }
      try {
        const log = await writeAuditLog(supabase, {
          userId: user.id, userEmail: user.email ?? "", action: "create",
          entityType: "money_movement", entityId: data.id, metadata: { after: data },
        });
        if (log) dispatch(addAuditLog(log));
      } catch {
        // audit trail is secondary
      }
      success(`${MOVEMENT_LABELS[data.type]} recorded`, formatCurrency(data.amount, currency));
      onSaved();
    } catch {
      toastError("Failed to record movement", "Please check your connection and try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      title="Record Movement"
      open
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" type="button" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button type="submit" form="movement-form" disabled={saving || !isFormValid}>
            {saving ? "Saving…" : "Record Movement"}
          </Button>
        </>
      }
    >
      <form id="movement-form" onSubmit={handleSubmit} className="space-y-4">
        <Field label="Type" required>
          <Select value={form.type} onChange={(e) => setType(e.target.value as MoneyMovementType)} required>
            {MOVEMENT_TYPES.map((t) => <option key={t} value={t}>{MOVEMENT_LABELS[t]}</option>)}
          </Select>
        </Field>
        <Row>
          <Field label="From" required>
            <Select value={form.fromId} onChange={(e) => set("fromId", e.target.value)} required>
              <option value="">Select account…</option>
              {fromOptions.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </Select>
          </Field>
          <Field label="To" required>
            <Select value={form.toId} onChange={(e) => set("toId", e.target.value)} required>
              <option value="">Select account…</option>
              {toOptions.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </Select>
          </Field>
        </Row>
        {fromOptions.length === 0 || toOptions.length === 0 ? (
          <p className="text-xs text-[var(--color-warning-text)]">Add the accounts this movement needs first (e.g. a bank and a card for a card payment).</p>
        ) : null}
        <Row>
          <Field label="Amount" required>
            <Input type="number" min="0.01" step="0.01" value={form.amount} onChange={(e) => set("amount", e.target.value)} placeholder="0.00" required />
          </Field>
          <Field label="Date" required>
            <Input type="date" value={form.date} onChange={(e) => set("date", e.target.value)} required />
          </Field>
        </Row>
        <Field label="Notes">
          <Textarea value={form.notes} onChange={(e) => set("notes", e.target.value)} maxLength={500} placeholder="Optional reference…" />
        </Field>
      </form>
    </Modal>
  );
}
