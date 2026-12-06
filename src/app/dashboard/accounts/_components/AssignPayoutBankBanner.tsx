"use client";

import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Select } from "@/components/ui/FormFields";
import { useToast } from "@/components/ui/Toast";
import { createTenantClient } from "@/lib/supabase/client";
import { writeAuditLog } from "@/lib/utils/audit";
import { useAppDispatch } from "@/store/hooks";
import { addAuditLog } from "@/store/slices/auditLogsSlice";
import type { MoneyAccount } from "@/types";
import { accountErrorMessage } from "../_lib/accountErrors";

export function AssignPayoutBankBanner({ count, banks, currency, onAssigned }: { count: number; banks: MoneyAccount[]; currency: string; onAssigned: () => void }) {
  const dispatch = useAppDispatch();
  const { success, error: toastError } = useToast();
  const [bankId, setBankId] = useState("");
  const [saving, setSaving] = useState(false);

  async function assign() {
    if (!bankId) return;
    setSaving(true);
    try {
      const supabase = await createTenantClient();
      const { data, error } = await supabase.rpc("assign_payout_bank", { p_account_id: bankId, p_currency: currency });
      if (error) {
        toastError("Couldn't assign the bank", accountErrorMessage(error, "Please try again."));
        return;
      }
      try {
        const { data: { user } } = await supabase.auth.getUser();
        if (user) {
          const log = await writeAuditLog(supabase, {
            userId: user.id, userEmail: user.email ?? "", action: "update",
            entityType: "money_account", entityId: bankId, metadata: { action: "assign_payout_bank", count: data },
          });
          if (log) dispatch(addAuditLog(log));
        }
      } catch {
        // audit trail is secondary
      }
      success("Payouts assigned", `${data ?? count} payouts now go to ${banks.find((b) => b.id === bankId)?.name}.`);
      onAssigned();
    } catch {
      toastError("Couldn't assign the bank", "Please check your connection and try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-3 rounded-[var(--radius-card)] border border-[var(--color-border)] bg-[var(--color-surface-subtle)] p-4">
      <p className="text-sm text-(--color-text-base) flex-1 min-w-[16rem]">
        {count} recorded {count === 1 ? "payout has" : "payouts have"} no bank. Choose the bank they went to so your bank balance includes them. Payouts dated before the bank&rsquo;s opening date are left as they are, since its opening balance already covers them.
      </p>
      {banks.length === 0 ? (
        <p className="text-sm text-(--color-text-faint)">Add a bank account first.</p>
      ) : (
        <>
          <Select value={bankId} onChange={(e) => setBankId(e.target.value)} aria-label="Bank for old payouts">
            <option value="">Select bank…</option>
            {banks.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </Select>
          <Button variant="secondary" onClick={assign} disabled={!bankId || saving}>
            {saving ? "Assigning…" : "Assign"}
          </Button>
        </>
      )}
    </div>
  );
}
