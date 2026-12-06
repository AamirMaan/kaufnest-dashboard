"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ChevronLeft, RefreshCw, Trash2 } from "lucide-react";
import { useAppDispatch, useAppSelector } from "@/store/hooks";
import { useAccess } from "@/store/useAccess";
import { addAuditLog } from "@/store/slices/auditLogsSlice";
import { accountSaved, fetchAccountBalances, fetchMoneyAccounts } from "@/store/slices/moneyAccountsSlice";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { DataTable } from "@/components/ui/DataTable";
import { FilterBar } from "@/components/ui/FilterBar";
import { Pagination } from "@/components/ui/Pagination";
import { StatCard } from "@/components/ui/StatCard";
import { useToast } from "@/components/ui/Toast";
import { DeleteConfirmModal } from "@/components/modals/DeleteConfirmModal";
import { RecordTransferModal } from "@/app/dashboard/_components/RecordTransferModal";
import { createTenantClient } from "@/lib/supabase/client";
import { writeAuditLog } from "@/lib/utils/audit";
import { formatCurrency } from "@/lib/utils/currency";
import { formatDate } from "@/lib/utils/date";
import { KIND_LABELS } from "@/lib/utils/moneyAccounts";
import type { DatePreset } from "@/lib/utils/filters";
import type { LedgerRow } from "@/types";
import { AccountFormModal } from "../_components/AccountFormModal";
import { RecordMovementModal } from "../_components/RecordMovementModal";
import { PartnerSplit } from "../_components/PartnerSplit";
import { fetchAccountLedger } from "../_store/accountLedgerSlice";
import { accountErrorMessage } from "../_lib/accountErrors";
import { balanceCaption } from "../_lib/balanceDisplay";
import { ledgerDescription, SOURCE_LABELS } from "../_lib/ledgerRows";
import { DEFAULT_LEDGER_FILTERS, isDefaultLedgerFilters, type LedgerFilters } from "../_lib/ledgerFilters";
import type { MovementForm } from "../_lib/movementRules";

export default function AccountProfilePage() {
  const { id } = useParams<{ id: string }>();
  // Keyed by id so filters, open modals and other local state reset when navigating between accounts.
  return <AccountProfile key={id} id={id} />;
}

function AccountProfile({ id }: { id: string }) {
  const dispatch = useAppDispatch();
  const { success, error: toastError } = useToast();
  const currency = useAppSelector((s) => s.companyProfile.profile?.currency) ?? "EUR";
  const { items, balances, loaded: accountsLoaded } = useAppSelector((s) => s.moneyAccounts);
  const ledgerState = useAppSelector((s) => s.accountLedger);
  const users = useAppSelector((s) => s.users.items);
  const { can } = useAccess();
  const canCreate = can("accounts", 2);
  const canManage = can("accounts", 3);
  const canRecordPayout = can("payouts", 2);

  const account = items.find((a) => a.id === id);
  const partners = items.filter((a) => a.kind === "partner" && !a.archived);
  const ledger = ledgerState.accountId === id ? ledgerState.ledger : null;
  const [filters, setFilters] = useState<LedgerFilters>(DEFAULT_LEDGER_FILTERS);
  const [movementInitial, setMovementInitial] = useState<Partial<MovementForm> | null>(null);
  const [editOpen, setEditOpen] = useState(false);
  const [payoutOpen, setPayoutOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<LedgerRow | null>(null);
  const [archiving, setArchiving] = useState(false);

  const load = (page: number, pageSize = ledgerState.pageSize, f = filters) =>
    dispatch(fetchAccountLedger({ accountId: id, currency, page, pageSize, filters: f }));

  useEffect(() => {
    if (!accountsLoaded) dispatch(fetchMoneyAccounts());
    dispatch(fetchAccountBalances(currency));
    dispatch(fetchAccountLedger({ accountId: id, currency, page: 1, pageSize: ledgerState.pageSize, filters: DEFAULT_LEDGER_FILTERS }));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load once per account/currency
  }, [id, currency]);

  function afterChange() {
    dispatch(fetchAccountBalances(currency));
    load(1);
  }

  function applyFilters(next: LedgerFilters) {
    setFilters(next);
    load(1, ledgerState.pageSize, next);
  }

  const userName = useMemo(() => {
    const byId = new Map(users.map((u) => [u.id, u.full_name || u.email]));
    return (uid: string | null) => (uid ? byId.get(uid) ?? "—" : "—");
  }, [users]);

  async function toggleArchive() {
    if (!account) return;
    setArchiving(true);
    try {
      const supabase = await createTenantClient();
      const { data, error } = await supabase.from("money_accounts").update({ archived: !account.archived }).eq("id", account.id).select().single();
      if (error || !data) {
        toastError(account.archived ? "Couldn't unarchive" : "Couldn't archive", accountErrorMessage(error, "Please try again."));
        return;
      }
      dispatch(accountSaved(data));
      try {
        const { data: { user } } = await supabase.auth.getUser();
        if (user) {
          const log = await writeAuditLog(supabase, {
            userId: user.id, userEmail: user.email ?? "", action: "update",
            entityType: "money_account", entityId: account.id,
            metadata: { before: { archived: account.archived }, after: { archived: !account.archived } },
          });
          if (log) dispatch(addAuditLog(log));
        }
      } catch {
        // audit trail is secondary
      }
      success(account.archived ? "Account unarchived" : "Account archived", account.name);
    } catch {
      toastError("Couldn't update the account", "Please check your connection and try again.");
    } finally {
      setArchiving(false);
    }
  }

  async function handleDeleteMovement(reason: string) {
    if (!deleteTarget?.source_id) return;
    const target = deleteTarget;
    try {
      const supabase = await createTenantClient();
      const { data, error } = await supabase.from("money_movements").delete().eq("id", target.source_id).select("id");
      if (error || !data || data.length === 0) {
        toastError("Delete failed", "You don't have permission to delete this movement, or it no longer exists.");
        return;
      }
      try {
        const { data: { user } } = await supabase.auth.getUser();
        if (user) {
          const log = await writeAuditLog(supabase, {
            userId: user.id, userEmail: user.email ?? "", action: "delete",
            entityType: "money_movement", entityId: target.source_id ?? undefined, metadata: { before: target, reason },
          });
          if (log) dispatch(addAuditLog(log));
        }
      } catch {
        // Best-effort: the movement is already deleted.
      }
      success("Movement deleted", `${formatCurrency(target.amount_in || target.amount_out, currency)} on ${formatDate(target.date)}.`);
      setDeleteTarget(null);
      afterChange();
    } catch {
      toastError("Delete failed", "Please check your connection and try again.");
    }
  }

  if (accountsLoaded && !account) {
    return (
      <div className="space-y-4">
        <Link href="/dashboard/accounts" className="inline-flex items-center gap-1 text-sm text-(--color-text-muted) hover:text-(--color-text-strong)">
          <ChevronLeft size={16} /> Accounts
        </Link>
        <p className="text-sm text-(--color-text-muted)">This account doesn&apos;t exist or you can&apos;t see it.</p>
      </div>
    );
  }

  const money = (n: number) => formatCurrency(n, currency);
  const columns = [
    { header: "Date", render: (r: LedgerRow) => <span className="text-sm text-(--color-text-muted) whitespace-nowrap">{formatDate(r.date)}</span> },
    {
      header: "Description",
      render: (r: LedgerRow) => (
        <span className="flex items-center gap-2 text-sm text-(--color-text-base)">
          <Badge label={SOURCE_LABELS[r.source]} variant={r.source === "movement" ? "info" : "default"} />
          {ledgerDescription(r)}
        </span>
      ),
    },
    {
      header: "Counterparty",
      render: (r: LedgerRow) => (
        <span className="text-sm text-(--color-text-muted)">{r.counterparty ?? (r.source === "payout" ? "No bank chosen" : "—")}</span>
      ),
    },
    { header: "In", render: (r: LedgerRow) => <span className="text-sm tabular-nums text-(--color-text-strong)">{r.amount_in ? money(r.amount_in) : ""}</span> },
    { header: "Out", render: (r: LedgerRow) => <span className="text-sm tabular-nums text-(--color-text-strong)">{r.amount_out ? money(r.amount_out) : ""}</span> },
    { header: "Balance", render: (r: LedgerRow) => <span className="text-sm font-semibold tabular-nums text-(--color-text-strong)">{money(r.running_balance)}</span> },
    { header: "Notes", detail: true, render: (r: LedgerRow) => <span className="text-sm">{r.notes ?? "—"}</span> },
    { header: "Recorded by", detail: true, render: (r: LedgerRow) => <span className="text-sm">{userName(r.created_by)}</span> },
    ...(canManage
      ? [{
          header: "Actions",
          render: (r: LedgerRow) =>
            r.source === "movement" ? (
              <Button size="icon" variant="danger" onClick={() => setDeleteTarget(r)} title="Delete"
                aria-label={`Delete movement on ${formatDate(r.date)}`}>
                <Trash2 size={15} />
              </Button>
            ) : null,
        }]
      : []),
  ];

  const contextActions = account && canCreate && !account.archived ? (
    account.kind === "bank" ? (
      <Button onClick={() => setMovementInitial({ type: "card_payment", fromId: account.id })}>Transfer / Pay card</Button>
    ) : account.kind === "credit_card" ? (
      <Button onClick={() => setMovementInitial({ type: "card_payment", toId: account.id })}>Record payment</Button>
    ) : account.kind === "partner" ? (
      <>
        <Button variant="secondary" onClick={() => setMovementInitial({ type: "withdrawal", toId: account.id })}>Record withdrawal</Button>
        <Button onClick={() => setMovementInitial({ type: "contribution", fromId: account.id })}>Record contribution</Button>
      </>
    ) : canRecordPayout ? (
      <Button onClick={() => setPayoutOpen(true)}>Record payout</Button>
    ) : null
  ) : null;

  return (
    <div className="space-y-6">
      <Link href="/dashboard/accounts" className="inline-flex items-center gap-1 text-sm text-(--color-text-muted) hover:text-(--color-text-strong)">
        <ChevronLeft size={16} /> Accounts
      </Link>

      {account && (
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <h1 className="text-2xl font-bold text-(--color-text-strong)">{account.name}</h1>
              <Badge label={KIND_LABELS[account.kind]} />
              {account.archived && <Badge label="Archived" variant="warning" />}
            </div>
            <p className="text-xs text-(--color-text-faint)">{balanceCaption(account.kind)}</p>
            <p className="text-2xl font-bold tabular-nums text-(--color-text-strong)">
              {balances[account.id] ? money(balances[account.id].balance) : "—"}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {canManage && <Button variant="ghost" onClick={() => setEditOpen(true)}>Edit</Button>}
            {canManage && account.kind !== "platform" && (
              <Button variant="ghost" onClick={toggleArchive} disabled={archiving}>
                {archiving ? "Saving…" : account.archived ? "Unarchive" : "Archive"}
              </Button>
            )}
            {contextActions}
          </div>
        </div>
      )}

      {account?.kind === "partner" && (
        <PartnerSplit account={account} partners={partners} balances={balances} currency={currency} />
      )}

      <FilterBar
        preset={filters.preset}
        onPresetChange={(v) => applyFilters({ ...filters, preset: v as DatePreset })}
        dateFrom={filters.dateFrom}
        onDateFromChange={(v) => applyFilters({ ...filters, dateFrom: v })}
        dateTo={filters.dateTo}
        onDateToChange={(v) => applyFilters({ ...filters, dateTo: v })}
        onPeriodChange={(preset, dateFrom, dateTo) => applyFilters({ preset, dateFrom, dateTo })}
        hasActive={!isDefaultLedgerFilters(filters)}
        onClear={() => applyFilters(DEFAULT_LEDGER_FILTERS)}
      />

      {ledger && (
        <div className="grid gap-4 sm:grid-cols-3">
          <StatCard label="Money in" value={money(ledger.money_in)} />
          <StatCard label="Money out" value={money(ledger.money_out)} />
          <StatCard label="Balance" value={`${money(ledger.opening)} → ${money(ledger.closing)}`} subtext="start → end of period" />
        </div>
      )}

      {ledgerState.error && (
        <div className="flex items-center justify-between gap-3 rounded-(--radius-card) border border-(--color-border) bg-(--color-surface) p-4">
          <p className="text-sm text-(--color-text-muted)">{ledgerState.error}</p>
          <Button variant="secondary" onClick={() => load(ledgerState.page)}><RefreshCw size={15} aria-hidden /> Retry</Button>
        </div>
      )}

      <div className={ledgerState.isFetching ? "opacity-60 pointer-events-none transition-opacity" : ""}>
        <DataTable
          columns={columns}
          rows={ledger?.rows ?? []}
          keyField="key"
          emptyMessage={
            !ledger
              ? ledgerState.error ? "History couldn't be loaded." : "Loading history…"
              : isDefaultLedgerFilters(filters) ? "Nothing recorded on this account yet." : "Nothing in this period."
          }
        />
        <Pagination
          page={ledgerState.page}
          pageSize={ledgerState.pageSize}
          total={ledger?.total ?? 0}
          onPageChange={(p) => load(p)}
          onPageSizeChange={(s) => load(1, s)}
        />
      </div>

      {movementInitial && (
        <RecordMovementModal
          initial={movementInitial}
          currency={currency}
          onClose={() => setMovementInitial(null)}
          onSaved={() => { setMovementInitial(null); afterChange(); }}
        />
      )}
      {editOpen && account && (
        <AccountFormModal
          account={account}
          onClose={() => setEditOpen(false)}
          onSaved={(a) => { dispatch(accountSaved(a)); setEditOpen(false); afterChange(); }}
        />
      )}
      {payoutOpen && account?.platform && (
        <RecordTransferModal
          platform={account.platform}
          currency={currency}
          onClose={() => setPayoutOpen(false)}
          onSaved={() => { setPayoutOpen(false); afterChange(); }}
        />
      )}
      <DeleteConfirmModal
        open={!!deleteTarget}
        title="Delete Movement"
        description={deleteTarget ? `This permanently deletes the ${ledgerDescription(deleteTarget).toLowerCase()} on ${formatDate(deleteTarget.date)}. Balances will be recalculated.` : ""}
        onConfirm={handleDeleteMovement}
        onClose={() => setDeleteTarget(null)}
      />
    </div>
  );
}
