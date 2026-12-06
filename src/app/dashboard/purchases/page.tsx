"use client";

import { useState, useMemo, useCallback, useEffect } from "react";
import Link from "next/link";
import { useAppSelector, useAppDispatch } from "@/store/hooks";
import { useAccess } from "@/store/useAccess";
import { removePurchase, fetchPurchasesPage, fetchPurchasesSummary } from "./_store/purchasesSlice";
import { addAuditLog } from "@/store/slices/auditLogsSlice";
import { PageHeader } from "@/components/layout/PageHeader";
import { Button } from "@/components/ui/Button";
import { DataTable } from "@/components/ui/DataTable";
import { FilterBar } from "@/components/ui/FilterBar";
import { Pagination } from "@/components/ui/Pagination";
import { SummaryTiles } from "@/components/ui/SummaryTiles";
import { useToast } from "@/components/ui/Toast";
import { Pencil, Trash2, FileDown, Download, Upload } from "lucide-react";
import { AddPurchaseModal } from "./_components/AddPurchaseModal";
import { EditPurchaseModal } from "./_components/EditPurchaseModal";
import { ImportPurchasesModal } from "./_components/ImportPurchasesModal";
import { DeleteConfirmModal } from "@/components/modals/DeleteConfirmModal";
import { InvoiceModal } from "@/components/modals/InvoiceModal";
import { createTenantClient } from "@/lib/supabase/client";
import { writeAuditLog } from "@/lib/utils/audit";
import { formatCurrency } from "@/lib/utils/currency";
import { exportToCsv } from "@/lib/utils/csv";
import { fetchAllRows } from "@/lib/utils/fetchAllRows";
import { fetchEarliestYear } from "@/lib/utils/fetchEarliestYear";
import { formatDate } from "@/lib/utils/date";
import { useMoneyAccounts } from "@/components/accounts/useMoneyAccounts";
import {
  isDefaultFilters,
  DEFAULT_PURCHASE_FILTERS,
  type PurchaseFilters,
  type DatePreset,
} from "@/lib/utils/filters";
import { updateProduct } from "@/app/dashboard/inventory/_store/inventorySlice";
import { buildPurchasesTiles } from "./_lib/purchasesSummaryTiles";
import { purchasesFilterParams } from "./_store/purchasesFilterParams";
import type { Purchase, Product } from "@/types";

export default function PurchasesPage() {
  const dispatch = useAppDispatch();
  const { success, error: toastError, warning } = useToast();
  const purchases = useAppSelector((s) => s.purchases.items);
  const page = useAppSelector((s) => s.purchases.page);
  const pageSize = useAppSelector((s) => s.purchases.pageSize);
  const total = useAppSelector((s) => s.purchases.total);
  const isFetching = useAppSelector((s) => s.purchases.isFetching);
  const summaryRows = useAppSelector((s) => s.purchases.summary);
  const summaryLoading = useAppSelector((s) => s.purchases.summaryLoading);
  const summaryError = useAppSelector((s) => s.purchases.summaryError);
  const summaryVersion = useAppSelector((s) => s.purchases.summaryVersion);
  const { can } = useAccess();
  const canEdit = can("purchases", 2);
  const canDelete = can("purchases", 3);

  const [filters, setFilters] = useState<PurchaseFilters>(DEFAULT_PURCHASE_FILTERS);
  const hasActive = !isDefaultFilters(filters);

  // Filtered totals for the tiles — refetch when filters change or after any
  // add/edit/delete (summaryVersion), but NOT on page/sort change.
  useEffect(() => {
    dispatch(fetchPurchasesSummary(filters));
  }, [dispatch, filters, summaryVersion]);

  const summaryTiles = useMemo(() => buildPurchasesTiles(summaryRows), [summaryRows]);

  useEffect(() => {
    if (summaryError) toastError("Couldn't load purchase totals");
  }, [summaryError, toastError]);

  const [earliestYear, setEarliestYear] = useState(new Date().getFullYear());

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const supabase = await createTenantClient();
      const year = await fetchEarliestYear(async () => {
        const { data } = await supabase
          .from("purchases")
          .select("date")
          .order("date", { ascending: true })
          .limit(1)
          .maybeSingle();
        return data?.date ?? null;
      });
      if (!cancelled) setEarliestYear(year);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const selectedItems = useMemo(
    () => purchases.filter((p) => selectedIds.has(p.id)),
    [purchases, selectedIds]
  );
  const invoiceItems = selectedItems.length > 0 ? selectedItems : purchases;

  const [addOpen, setAddOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<Purchase | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Purchase | null>(null);
  const [invoiceOpen, setInvoiceOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);

  // ── Filter helpers ────────────────────────────────────────────────────────

  /** Fire a server-side fetch and reset to page 1 when filters change. */
  const applyFilters = useCallback(
    (nextFilters: PurchaseFilters) => {
      dispatch(fetchPurchasesPage({ page: 1, pageSize, filters: nextFilters }));
    },
    [dispatch, pageSize]
  );

  function setFilter<K extends keyof PurchaseFilters>(key: K, value: PurchaseFilters[K]) {
    const next = { ...filters, [key]: value };
    setFilters(next);
    applyFilters(next);
  }

  // Atomic — see sales/page.tsx's setPeriod and FilterBar's SKILL.md entry for why three separate setFilter calls would silently drop two of three fields.
  function setPeriod(preset: DatePreset, dateFrom: string, dateTo: string) {
    const next = { ...filters, preset, dateFrom, dateTo };
    setFilters(next);
    applyFilters(next);
  }

  function clearFilters() {
    setFilters(DEFAULT_PURCHASE_FILTERS);
    applyFilters(DEFAULT_PURCHASE_FILTERS);
  }

  // ── CSV export — fetches ALL matching rows, paginated past the server's
  // Max Rows cap (see @/lib/utils/fetchAllRows), up to a 5 000-row safety cap ─

  async function handleExport() {
    const supabase = await createTenantClient();
    const p = purchasesFilterParams(filters);

    const allRows = await fetchAllRows<Purchase>(async (from, to) => {
      let query = supabase
        .from("purchases")
        .select("*", { count: "exact" })
        .order("date", { ascending: false })
        .range(from, to);

      if (p.p_from) query = query.gte("date", p.p_from);
      if (p.p_to) query = query.lte("date", p.p_to);
      if (p.p_currency) query = query.eq("currency", p.p_currency);
      if (p.p_pattern) {
        query = query.or(
          `product_name.ilike."${p.p_pattern}",vendor.ilike."${p.p_pattern}",description.ilike."${p.p_pattern}"`
        );
      }

      return query.returns<Purchase[]>();
    }, 5000);

    if (allRows.length === 0) return;

    const headers = ["date", "product_name", "vendor", "quantity", "unit_price", "total_amount", "currency", "vat_rate", "vat_amount", "description"];
    const rows = allRows.map((p) => [
      p.date, p.product_name, p.vendor ?? "", p.quantity, p.unit_price, p.total_amount,
      p.currency, p.vat_rate ?? "", p.vat_amount ?? "", p.description ?? "",
    ]);
    exportToCsv(`purchases-${new Date().toISOString().split("T")[0]}`, headers, rows);
  }

  // ── Delete ────────────────────────────────────────────────────────────────

  async function handleDelete(reason: string) {
    if (!deleteTarget) return;
    const supabase = await createTenantClient();
    const { error: dbError } = await supabase.from("purchases").delete().eq("id", deleteTarget.id);
    if (dbError) { toastError("Delete failed", dbError.message); return; }
    dispatch(removePurchase(deleteTarget.id));

    // Re-fetch the affected product — the delete trigger reversed its stock contribution.
    if (deleteTarget.product_id) {
      const { data: fresh } = await supabase
        .from("products").select("*").eq("id", deleteTarget.product_id).single<Product>();
      if (fresh) dispatch(updateProduct(fresh));
    }

    const { data: { user } } = await supabase.auth.getUser();
    const log = await writeAuditLog(supabase, {
      userId: user!.id,
      userEmail: user!.email ?? "",
      action: "delete",
      entityType: "purchase",
      entityId: deleteTarget.id,
      metadata: { before: deleteTarget, reason },
    });
    if (log) dispatch(addAuditLog(log));
    success("Purchase deleted", `"${deleteTarget.product_name}" has been removed.`);
    setDeleteTarget(null);
  }

  const { nameOf, canSee: canSeeAccounts } = useMoneyAccounts();
  const columns = [
    {
      header: "Date",
      sortValue: (p: Purchase) => p.date,
      render: (p: Purchase) => (
        <span className="text-sm text-[var(--color-text-muted)] whitespace-nowrap">{formatDate(p.date)}</span>
      ),
    },
    {
      header: "Product",
      sortValue: (p: Purchase) => p.product_name.toLowerCase(),
      render: (p: Purchase) => (
        <div className="flex flex-col gap-0.5">
          <span className="text-sm font-medium text-[var(--color-text-strong)]">{p.product_name}</span>
          {p.sale_id && (
            <Link
              href={`/dashboard/sales/${p.sale_id}`}
              className="inline-flex items-center gap-1 text-xs text-(--color-primary) hover:underline w-fit"
              onClick={(e) => e.stopPropagation()}
            >
              Linked to order →
            </Link>
          )}
        </div>
      ),
    },
    {
      header: "Vendor",
      sortValue: (p: Purchase) => p.vendor?.toLowerCase() ?? "",
      render: (p: Purchase) => (
        <span className="text-sm text-[var(--color-text-muted)]">{p.vendor ?? "—"}</span>
      ),
    },
    {
      header: "Qty",
      sortValue: (p: Purchase) => p.quantity,
      render: (p: Purchase) => (
        <span className="text-sm text-[var(--color-text-base)] tabular-nums">{p.quantity}</span>
      ),
    },
    {
      header: "Unit Price",
      sortValue: (p: Purchase) => p.unit_price,
      render: (p: Purchase) => (
        <span className="text-sm text-[var(--color-text-base)] tabular-nums">{formatCurrency(p.unit_price, p.currency)}</span>
      ),
    },
    {
      header: "Total",
      sortValue: (p: Purchase) => p.total_amount,
      render: (p: Purchase) => (
        <span className="text-sm font-semibold text-[var(--color-warning)] tabular-nums">{formatCurrency(p.total_amount, p.currency)}</span>
      ),
    },
    {
      header: "VAT",
      sortValue: (p: Purchase) => p.vat_amount ?? -1,
      render: (p: Purchase) =>
        p.vat_rate != null ? (
          <div className="tabular-nums">
            <span className="text-sm text-[var(--color-text-base)]">{p.vat_rate}%</span>
            <span className="block text-xs text-[var(--color-text-muted)]">{formatCurrency(p.vat_amount ?? 0, p.currency)}</span>
          </div>
        ) : (
          <span className="text-sm text-[var(--color-text-muted)]">—</span>
        ),
    },
    {
      header: "Actions",
      render: (p: Purchase) => (
        <div className="flex items-center gap-1">
          {canEdit && (
            <Button size="icon" variant="ghost" onClick={() => setEditTarget(p)} title="Edit">
              <Pencil size={15} className="text-blue-500" />
            </Button>
          )}
          <Button
            size="icon"
            variant="ghost"
            onClick={() => { setSelectedIds(new Set([p.id])); setInvoiceOpen(true); }}
            title="Generate invoice for this row"
          >
            <FileDown size={15} className="text-violet-500" />
          </Button>
          {canDelete && (
            <Button
              size="icon"
              variant="danger"
              onClick={() => { warning("Confirm deletion", `You are about to delete "${p.product_name}".`); setDeleteTarget(p); }}
              title="Delete"
            >
              <Trash2 size={15} />
            </Button>
          )}
        </div>
      ),
    },
    ...(canSeeAccounts
      ? [{ header: "Paid from", detail: true, render: (r: Purchase) => <span className="text-sm text-[var(--color-text-strong)]">{nameOf(r.paid_from_account_id)}</span> }]
      : []),
  ];

  return (
    <div>
      <PageHeader
        title="Purchases"
        description="Inventory and stock purchases"
        action={
          <div className="flex items-center gap-2">
            <Button variant="invoice" onClick={() => setInvoiceOpen(true)}>
              <FileDown size={15} />
              {selectedIds.size > 0 ? `Invoice (${selectedIds.size})` : "Invoice"}
            </Button>
            <Button variant="export" onClick={handleExport} disabled={total === 0}>
              <Download size={15} />
              Export
            </Button>
            {can("purchases", 2) && (
              <>
                <Button variant="import" onClick={() => setImportOpen(true)}>
                  <Upload size={15} />
                  Import
                </Button>
                <Button onClick={() => setAddOpen(true)}>+ Add Purchase</Button>
              </>
            )}
          </div>
        }
      />

      <FilterBar
        preset={filters.preset}
        onPresetChange={(v) => setFilter("preset", v as DatePreset)}
        dateFrom={filters.dateFrom}
        onDateFromChange={(v) => setFilter("dateFrom", v)}
        dateTo={filters.dateTo}
        onDateToChange={(v) => setFilter("dateTo", v)}
        earliestYear={earliestYear}
        onPeriodChange={setPeriod}
        currency={filters.currency}
        onCurrencyChange={(v) => setFilter("currency", v)}
        searchValue={filters.search}
        onSearchChange={(v) => setFilter("search", v)}
        searchPlaceholder="Search product, vendor, description…"
        hasActive={hasActive}
        onClear={clearFilters}
      />

      {/* Loading overlay — subtle opacity fade while a page fetch is in flight */}
      <div className={isFetching ? "opacity-60 pointer-events-none transition-opacity" : ""}>
        <SummaryTiles tiles={summaryTiles} loading={summaryLoading} error={summaryError} className="mb-3" />

        <DataTable
          columns={columns}
          rows={purchases}
          keyField="id"
          emptyMessage="No purchases match the current filters."
          selectedIds={selectedIds}
          onSelectionChange={setSelectedIds}
        />

        <Pagination
          page={page}
          pageSize={pageSize}
          total={total}
          onPageChange={(p) => dispatch(fetchPurchasesPage({ page: p, pageSize, filters }))}
          onPageSizeChange={(s) => dispatch(fetchPurchasesPage({ page: 1, pageSize: s, filters }))}
        />
      </div>

      <AddPurchaseModal
        open={addOpen}
        onClose={() => setAddOpen(false)}
        onSuccess={(name) => success("Purchase added", `"${name}" was recorded successfully.`)}
      />
      <EditPurchaseModal
        key={editTarget?.id ?? "edit-purchase"}
        purchase={editTarget}
        onClose={() => setEditTarget(null)}
        onSuccess={() => success("Purchase updated", "Changes have been saved.")}
      />
      <DeleteConfirmModal
        open={!!deleteTarget}
        title="Delete Purchase"
        description={`This will permanently delete "${deleteTarget?.product_name}". This action cannot be undone.`}
        onConfirm={handleDelete}
        onClose={() => setDeleteTarget(null)}
      />
      <InvoiceModal
        open={invoiceOpen}
        type="purchase"
        items={invoiceItems}
        onClose={() => { setInvoiceOpen(false); setSelectedIds(new Set()); }}
        onSuccess={() => success("Invoice downloaded", `PDF generated for ${invoiceItems.length} record${invoiceItems.length !== 1 ? "s" : ""}.`)}
      />
      <ImportPurchasesModal
        open={importOpen}
        onClose={() => setImportOpen(false)}
        onSuccess={(count) => success("Import complete", `${count} purchase${count !== 1 ? "s" : ""} imported successfully.`)}
      />
    </div>
  );
}
