"use client";

import { useState } from "react";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { Field, Input, Row, Select } from "@/components/ui/FormFields";
import { useToast } from "@/components/ui/Toast";
import { useAppDispatch } from "@/store/hooks";
import { addAuditLog } from "@/store/slices/auditLogsSlice";
import { createTenantClient } from "@/lib/supabase/client";
import { writeAuditLog } from "@/lib/utils/audit";
import { KIND_LABELS } from "@/lib/utils/moneyAccounts";
import { localDateISO } from "@/app/dashboard/_lib/recordTransfer";
import { accountErrorMessage } from "../_lib/accountErrors";
import type { MoneyAccount } from "@/types";
import {
  ACCOUNT_KINDS_CREATABLE, accountInsertPayload, accountUpdatePayloadFor, emptyAccountForm, formFromAccount,
  isAccountFormValid, type AccountForm,
} from "../_lib/accountForm";

interface Props {
  account?: MoneyAccount;
  onClose: () => void;
  onSaved: (a: MoneyAccount) => void;
}

export function AccountFormModal({ account, onClose, onSaved }: Props) {
  const dispatch = useAppDispatch();
  const { success, error: toastError } = useToast();
  const [form, setForm] = useState<AccountForm>(() => (account ? formFromAccount(account) : emptyAccountForm(localDateISO(new Date()))));
  const [saving, setSaving] = useState(false);
  const isFormValid = isAccountFormValid(form);
  const set = <K extends keyof AccountForm>(k: K, v: AccountForm[K]) => setForm((f) => ({ ...f, [k]: v }));
  const isPlatform = form.kind === "platform";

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
      const query = account
        ? supabase.from("money_accounts").update(accountUpdatePayloadFor(account.kind, form)).eq("id", account.id)
        : supabase.from("money_accounts").insert(accountInsertPayload(form, user.id));
      const { data, error } = await query.select().single<MoneyAccount>();
      if (error || !data) {
        toastError(account ? "Failed to save account" : "Failed to add account", accountErrorMessage(error, "Please try again."));
        return;
      }
      try {
        const log = await writeAuditLog(supabase, {
          userId: user.id, userEmail: user.email ?? "", action: account ? "update" : "create",
          entityType: "money_account", entityId: data.id, metadata: account ? { before: account, after: data } : { after: data },
        });
        if (log) dispatch(addAuditLog(log));
      } catch {
        // audit trail is secondary
      }
      success(account ? "Account saved" : "Account added", data.name);
      onSaved(data);
    } catch {
      toastError("Failed to save account", "Please check your connection and try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      title={account ? `Edit ${account.name}` : "Add Account"}
      open
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" type="button" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button type="submit" form="account-form" disabled={saving || !isFormValid}>
            {saving ? "Saving…" : account ? "Save Account" : "Add Account"}
          </Button>
        </>
      }
    >
      <form id="account-form" onSubmit={handleSubmit} className="space-y-4">
        <Row>
          <Field label="Name" required>
            <Input value={form.name} onChange={(e) => set("name", e.target.value)} maxLength={80} placeholder="e.g. Sparkasse, Visa, Aamir" required />
          </Field>
          <Field label="Type" required>
            <Select value={form.kind} onChange={(e) => set("kind", e.target.value as AccountForm["kind"])} disabled={!!account} required>
              {(account ? [account.kind] : ACCOUNT_KINDS_CREATABLE).map((k) => (
                <option key={k} value={k}>{KIND_LABELS[k]}</option>
              ))}
            </Select>
          </Field>
        </Row>
        {!(account && isPlatform) && (
          <>
        <Row>
          <Field label={form.kind === "credit_card" ? "Amount owed on opening date" : form.kind === "partner" ? "Already contributed (net)" : "Opening balance"} required>
            <Input type="number" step="0.01" value={form.openingBalance} onChange={(e) => set("openingBalance", e.target.value)} required />
          </Field>
          <Field label="Opening date" required={!isPlatform}>
            <Input type="date" value={form.openingDate} onChange={(e) => set("openingDate", e.target.value)} required={!isPlatform} />
          </Field>
        </Row>
        <p className="text-xs text-(--color-text-faint)">
          {isPlatform
            ? "Leave the date empty to count all history, like the Home balance card."
            : "Entries dated before the opening date are not counted in this account's balance."}
        </p>
          </>
        )}
      </form>
    </Modal>
  );
}
