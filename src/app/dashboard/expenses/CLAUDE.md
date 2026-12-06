# Expenses feature

Route: `/dashboard/expenses`. Lists expenses by category (shipping, advertising,
tax, office, etc.), with add/edit/delete and PDF invoice generation.

## Files in this folder

- `page.tsx` — list view: server-side pagination (`fetchExpensesPage` thunk),
  `FilterBar` (date preset — incl. "Specific period", any month/quarter/year,
  see `components/ui/SKILL.md`'s FilterBar entry — currency, category,
  general keyword search across title/vendor/description/invoice number),
  row selection, invoice trigger, filtered summary tiles
  (Expenses/Gross/VAT/Net/Top category — covers ALL matching rows, not just
  the current page, see "Summary thunk" below), **Export CSV** button
  (server-side query, paginated via `@/lib/utils/fetchAllRows` up to a
  5 000-row cap — see "CSV import/export" below and `dashboard/SKILL.md`'s
  Max Rows gotcha), **Import CSV** button, wires up the modals below.
  One sign-aware detail, because expenses may be negative: the Amount cell
  colours by sign (negative `--color-success`, positive `--color-danger`,
  matching the Overview page's Expenses-by-Category list). The VAT column's
  `sortValue` null-sentinel is `Number.NEGATIVE_INFINITY` — `-1` collided with
  real credit-note VAT. See the SKILL.md gotchas.
- `_lib/expensesSummaryTiles.ts` (+ colocated `.test.ts`) — pure
  `buildExpensesTiles(rows: ExpensesSummaryRow[], categoryLabel: (c:
  ExpenseCategory) => string): SummaryTile[]`, consumed by `page.tsx` to
  render the filtered summary tiles above the Expenses table. Builds
  Expenses/Gross/VAT/Net/Top category tiles via the shared
  `moneyTile`/`countTile`/`compactTiles` helpers
  (`@/components/ui/summaryTileHelpers`); VAT and Net are omitted together
  when VAT is all-zero, and Top category is omitted when no row carries one.
  `categoryLabel` is injected by the page (passing `CATEGORY_LABELS` from
  `Badge.tsx`) so this module stays React-free and testable.
- `_store/expensesSlice.ts` — Redux slice for `state.expenses` (`items`, `loaded`,
  `page`, `pageSize`, `total`, `isFetching`, plus the summary fields below).
  Actions: `hydratePage` (also exported as `hydrateExpenses` for `StoreProvider`),
  `addExpense`, `updateExpense`, `removeExpense`, `setFetching`.
  Thunk: `fetchExpensesPage({ page, pageSize, filters })` — builds a Supabase query
  with filter pushdown (date range, category, currency, and a keyword `search`
  matched via `.or()`/`ilike` across `title`/`vendor`/`description`/
  `invoice_number`, sanitized with `sanitizeIlikeSearchTerm`),
  `.select("*", { count: "exact" })`, `.order("date")`, and `.range(from, to)`
  from `rangeFor()`. Dispatches `hydratePage` on success.
  **Summary thunk** (2026-09-26): `fetchExpensesSummary(filters:
  ExpenseFilters)` calls the `get_expenses_summary` RPC (migration 050) via
  `expensesFilterParams` — the same mapper `fetchExpensesPage` uses — and
  returns one `ExpensesSummaryRow` per currency (`src/types/index.ts`,
  includes `top_category`/`top_category_amount`). State:
  `summary`/`summaryLoading`/`summaryError`/`summaryVersion` (bumped by
  `addExpense`/`updateExpense`/`removeExpense`)/`summaryRequestId`
  (stale-response guard — see the Sales feature's CLAUDE.md for the full
  pattern, identical here). A raw Postgres error is never forwarded — the
  thunk throws `new Error("expenses_summary_failed")` instead.
  Used **only** by this feature — registered centrally in `src/store/store.ts` and
  hydrated in `src/store/StoreProvider.tsx`, but otherwise self-contained here.
- `_store/expensesSlice.test.ts` — reducer tests. Run with `npx jest dashboard/expenses`.
- `_components/AddExpenseModal.tsx` / `EditExpenseModal.tsx` — create/edit forms.
  `EditExpenseModal` delegates its VAT-write decision to
  `_lib/vatPreservation.ts` rather than deriving `vat_amount` inline — see
  that file's bullet below and the SKILL.md VAT gotcha before touching either.
  **Both accept a NEGATIVE or ZERO amount** (`Number.isFinite`, the same rule
  as `validateExpenseRow`); the Amount input carries no `min` attribute, and
  the Net/VAT/Gross preview is gated on "is a number", not on `> 0`. An
  `amount > 0` guard here makes every imported credit note permanently
  uneditable — see the SKILL.md gotcha before reinstating one.
- `_components/ReceiptUploader.tsx` — thumbnail strip, add, remove,
  per-file progress for an expense's receipts — **images or PDFs**
  (`RECEIPT_ACCEPT`/`isAcceptedReceiptType` from `_lib/receiptFileType.ts`).
  Used by both `AddExpenseModal` and `EditExpenseModal`. Same model as
  `ImageGrid.tsx` (`dashboard/listings/`): Storage upload/delete happen
  immediately, but the `receipts` array itself is local form state until the
  surrounding modal saves — this component never writes to the `expenses`
  table. Thumbnails are signed URLs (`createSignedUrl`, 60s) since the
  `expense-receipts` bucket is private, unlike `listing-images`. A PDF
  receipt renders as a file tile (`isPdfReceipt`) instead of a thumbnail —
  clicking it calls `openReceipt`, which opens a blank tab synchronously
  (popup-blocker safe) then points it at a freshly-signed 60s URL. The
  module-level `currentTenantSchema()` helper is the single `getSession()` →
  `app_metadata.tenant_schema` lookup, used by the signed-URL effect,
  `handleFiles`, `removeReceipt`, and `openReceipt`. Optional props
  `onFillFromReceipt`/`fillingPath` add a per-tile "Fill" button (only
  rendered when `onFillFromReceipt` is passed) that calls back into
  `useReceiptAutofill` — the remove button is also disabled while that
  receipt's `fillingPath` matches, so a receipt can't be removed mid-read.
- `_lib/parseReceipt.ts` (+ colocated `.test.ts`) — pure, rule-based receipt
  text → suggested expense fields (German/English); `parseReceipt(text, options?)
  → ParsedReceipt`, `toNumber(raw: string) → number`. Input comes from
  `extractReceiptText` (below). Every field is optional — the
  form fills only blank fields.
- `_lib/extractReceiptText.ts` (+ colocated `.test.ts`) — **browser-only**
  text extraction for a receipt file: `extractReceiptText(file: Blob, mime:
  string) → Promise<{ text: string; source: "pdf-text" | "ocr" }>`,
  `hasUsablePdfText(text: string) → boolean`, `MIN_PDF_TEXT_CHARS = 40`. A
  PDF's text layer is read via `pdfjs-dist`; when it has fewer than
  `MIN_PDF_TEXT_CHARS` non-whitespace characters (a scan), page 1 is rendered
  to a canvas and OCR'd via `tesseract.js` (`deu`+`eng`). A non-PDF file
  (image) is OCR'd directly. Both libraries are imported only via dynamic
  `import()` inside the function bodies — never at module top level — so the
  module loads cleanly under Jest (`testEnvironment: node`) and neither
  library enters the main bundle. Only `hasUsablePdfText` is unit-tested;
  `extractReceiptText` itself needs a real browser (pdf.js worker, canvas,
  tesseract WASM) and isn't exercised by Jest. Not yet wired into any
  component — the next task calls it from a hook.
- `_components/useReceiptAutofill.ts` — the "Fill from receipt" hook shared by
  `AddExpenseModal`/`EditExpenseModal`: `useReceiptAutofill(form, setForm,
  baseline)` returns `{ fillingPath, fillFromReceipt, highlight,
  clearHighlight, reset }`. Data flow: Fill → download blob
  (tenant-checked path via `pathFromStoredReceipt`) → `extractReceiptText`
  (dynamic import) → `parseReceipt` → `applyReceiptToForm` against the latest
  form. `fillFromReceipt` reads the form from a `useRef` synced in an effect
  (not during render — this repo's `react-hooks/refs` lint rule forbids that),
  so a slow OCR read merges into whatever the user has typed by the time it
  resolves, not a stale click-time snapshot. A `generation` counter (bumped by
  `reset()` and on unmount) makes an abandoned read a no-op — see the
  SKILL.md gotcha; the Add modal never unmounts (`page.tsx` only toggles
  `open`), so without this a Cancel during a slow OCR read would have the
  read's result land on the next Add session instead.
- `_lib/applyReceiptToForm.ts` (+ colocated `.test.ts`) — pure, non-overwriting
  merge of a `ParsedReceipt` into an expense form. Exports `ReceiptFillableForm`
  (shared interface for Add and Edit modals), `ReceiptField` (its keys), `ReceiptFillBaseline`
  (defaults that count as "untouched"), and `applyReceiptToForm<F>(form, parsed, baseline)
  → { form, filled }`. The Add modal passes its defaults as the baseline
  (so today/EUR/other can be replaced); the Edit modal passes `{}` (so only blank fields fill).
  VAT fills only while "Amount includes VAT" is unticked. Returns both the merged form
  and the list of fields whose value actually changed, for UI highlighting and toasts.
- `_lib/receiptPath.ts` (+ colocated `.test.ts`) — `EXPENSE_RECEIPTS_BUCKET`,
  `buildReceiptPath(tenantSchema, expenseId, fileName)`,
  `pathFromStoredReceipt(receipt, tenantSchema)`. The user-supplied filename
  is discarded in favour of a UUID, same reasoning as the listings sibling
  `storagePath.ts`.
- `_lib/receiptFileType.ts` (+ colocated `.test.ts`) — pure
  `RECEIPT_ACCEPT` (`"image/*,application/pdf"`, the file-picker `accept`
  string), `isAcceptedReceiptType(mime)`, `isPdfReceipt(receipt)`. A receipt
  may be any image or a PDF — `ReceiptUploader` rejects everything else
  before it reaches Storage.
- `_components/ImportExpensesModal.tsx` — bulk CSV/Excel import with a **format
  dropdown** (Generic / German VAT ledger). Holds the raw `{headers, rows}` off
  the file in `parsedSource` so changing the format re-derives `parsed` without
  a re-upload; resolves headers via `resolveHeaders`/`canonicalizeRow`
  (imported **directly** from `@/lib/utils/importAliases`, not via the
  registry), calls `classifySkip` before `validateExpenseRow` per row, groups
  skip reasons via `skipReasonCounts`, and shows a **category breakdown**
  before import whenever the categories are being guessed. Batch-inserts `validRows`,
  dispatches `addExpense` per row, writes one audit entry
  (`{bulk_import, count}`) and calls `onSuccess(count)`. Contains **no
  validation logic of its own** — all of it lives in the registry below. See
  "CSV import/export" below.
- `_components/expenseImportFormats.ts` (+ colocated `.test.ts`) — pure import
  format registry, the Expenses sibling of `sales/_components/importFormats.ts`:
  `EXPENSE_IMPORT_FORMATS` (`generic` / `vorsteuer`), skip classification
  (`classifySkip`/`SkipReason` — **vorsteuer only**), per-row validation
  (`validateExpenseRow`) and each format's `templateExample` row for the
  Template download. **All import-format/validation changes go here**, not
  in the modal. Header aliases are NOT defined here — they live in the shared
  `lib/utils/importAliases`, and this module deliberately does not re-export
  `resolveHeaders`/`canonicalizeRow` (the modal imports them from there
  directly, unlike Sales which re-exports them for back-compat).
- `_lib/expenseCategory.ts` (+ colocated `.test.ts`) — pure
  `categoryFor(description)`: guesses an `ExpenseCategory` from a multilingual
  fee description. The Vorsteuerkonto has no category column, and Amazon
  localises each fee description to its marketplace, so without this every
  imported row would land in "other".
- `_lib/vatPreservation.ts` (+ colocated `.test.ts`) — pure
  `vatInputsUnchanged`/`resolveVatAmount`, used only by `EditExpenseModal`.
  Decides whether an edit save should keep an imported row's stored
  `vat_amount` or recompute it from `amount × vat_rate` — see the SKILL.md
  VAT gotcha for why the comparison must be against the form's own initial
  snapshot (`initialForm` state in the modal, re-derived during render off an
  `expense.id` identity check — not a `useRef`; this repo's `react-hooks/refs`
  lint rule forbids reading/writing `.current` during render), never against
  `expense`'s raw fields directly.

## Buttons gated by section access (`useAccess()`)

`page.tsx` reads `const { can } = useAccess()` (`src/store/useAccess.ts`)
and gates the Expenses actions on the `expenses` section: Add/Import and the
row Edit icon need `can("expenses", 2)`; the row Delete icon needs
`can("expenses", 3)`. This replaced the previous `isSuperAdmin ||
hasDeleteOverride` check — the page no longer reads
`profile.permission_overrides` or imports `lib/utils/permissions.ts`. The DB
backs the delete bar independently via RLS (migration
`055_section_permissions.sql`, `expenses >= 3`), not just a UI-level gate.

## Pagination data flow

Server-side pagination is active. `page.tsx` **does not apply `filterExpenses`
in memory** — all filtering happens in `fetchExpensesPage` (the thunk in
`_store/expensesSlice.ts`). The flow for a filter change or page navigation is:

1. User changes a filter or clicks Prev/Next in `<Pagination>`.
2. `page.tsx` dispatches `fetchExpensesPage({ page, pageSize, filters })`.
3. The thunk builds a Supabase query with filter predicates + `.select("*", { count: "exact" })` + `.range(from, to)`, then dispatches `hydratePage({ data, count, page, pageSize })` on success.
4. `state.expenses.items` is replaced with the new page; `total` holds the full
   count across all pages; `isFetching` goes back to `false`.
5. The initial hydration (`StoreProvider`) calls `hydratePage` too (aliased as
   `hydrateExpenses`) with `page=1, pageSize=DEFAULT_PAGE_SIZE`.

**Summary tiles** (2026-09-26, Task 7 — supersedes the old page-scoped
"(this page)" Gross/VAT block) cover ALL rows matching the current filters,
not just the loaded page — they come from a separate
`fetchExpensesSummary(filters)` dispatch (see "Summary thunk" above), not
from `state.expenses.items`. See "Gotchas — filtered-summary state" in
`SKILL.md`.

**CSV export** (`handleExport`) bypasses Redux and runs a fresh Supabase query
with the same filter predicates, paginated via `@/lib/utils/fetchAllRows` up
to a 5 000-row overall cap (NOT a single `.limit(5000)` — see
`dashboard/SKILL.md`'s Max Rows gotcha).

## Data flow (the pattern every mutation follows)

1. Write to Supabase (`await createTenantClient()` from `@/lib/supabase/client`, table `expenses`).
2. On success, dispatch the local slice action (`addExpense`/`updateExpense`/`removeExpense`)
   so the UI updates without a refetch.
3. Call `writeAuditLog` (`@/lib/utils/audit`) to persist an audit row, then dispatch
   `addAuditLog` (`@/store/slices/auditLogsSlice`) to reflect it immediately in the
   shared audit log state.

`EditExpenseModal` additionally requires a "reason for edit" and records a
before/after diff in the audit metadata — follow that shape if you add new
editable fields.

## VAT (additive fields on `Expense`)

- `vat_rate`/`vat_amount: number | null` — populated when the user checks
  "Amount includes VAT" (a `Checkbox` from `FormFields`). The rate defaults to
  `companyProfile.profile?.vat_rate` (per-tenant default from
  `store/slices/companyProfileSlice`, falls back to `19`) but is editable
  per-record; the amount is extracted from the gross `amount` via
  `vatAmountFromGross`
  (`lib/utils/currency`). Both stay `null` when the toggle is off. Unlike
  Sales/Purchases, expenses have **no product link** — they aren't inventory
  items, so there's no `product_id`/`Select`.

## Receipts

`Expense.receipts: ExpenseReceipt[]` — `{ path, name, mime, size,
uploaded_at }`, uploaded to the private `expense-receipts` Storage bucket
(migration `046_expense_receipts.sql`). A receipt may be an image or a PDF
(`mime` is `file.type` as-is, so a PDF's stored mime is `application/pdf`) —
no bucket/migration change was needed, since `046` sets no
`allowed_mime_types`. `AddExpenseModal` supports
attaching a receipt before the rest of the form is filled in: it generates
the expense's `id` client-side (`crypto.randomUUID()`, held in `pendingId`
state) as soon as the modal opens, and hands that id to `ReceiptUploader`
as `expenseId` so the upload has a real Storage path with **no early row
insert**. The row is only ever written to Postgres at final submit, using
`pendingId` as the explicit `id` column value — so closing the modal
without submitting has nothing to clean up (an uploaded Storage object with
no row pointing at it just becomes an orphan, the same accepted tradeoff
`ImageGrid.tsx` already has for an abandoned listing draft). An earlier
version of this modal inserted the row early and deleted it on cancel —
that cleanup DELETE turned out to silently no-op under RLS for any tenant
member who isn't admin/super_admin or `delete_expense`-override, since
`expenses_delete` is far stricter than `expenses_insert` (see
`supabase/migrations/005_tenant_provisioning.sql`); the client-generated-id
approach sidesteps the problem instead of working around it.
`EditExpenseModal` has no such concern — the row already exists, and its
`expenseToForm` defensively falls back to `e.receipts ?? []` in case a
tenant hasn't had migration 046 applied yet.

## Shared dependencies (live outside this folder on purpose)

- `components/accounts/{PaidFromField,useMoneyAccounts}` and `lib/utils/moneyAccounts` — the "Paid from" Select in the Add/Edit modals, the remembered default, and the list page's "Paid from" detail column (hidden without Accounts: View).
- `lib/utils/expenseCategories.ts` — `EXPENSE_CATEGORIES` (single category list;
  page, Add/Edit modals and the import parser alias it) and
  `expenseCategoryLabel(c)` (use for every category label; never
  `charAt(0).toUpperCase()`, which would render `Platform_fees`)
- `components/ui/*` — `Modal`, `Button`, `FormFields` (incl. `Checkbox`),
  `DataTable`, `FilterBar`, `Badge` (`CategoryBadge`, and — 2026-09-26 —
  `CATEGORY_LABELS`, injected into `_lib/expensesSummaryTiles.ts`'s
  `buildExpensesTiles` as its `categoryLabel` function so that pure module
  never imports Badge.tsx directly), `SummaryTiles`/`summaryTileHelpers`
  (`moneyTile`/`countTile`/`compactTiles`), `Toast`
- `components/modals/{DeleteConfirmModal,InvoiceModal}` — shared with Sales and
  Purchases (don't fork these; extend them if you need new shared behavior —
  `DeleteConfirmModal` also grew optional `confirmLabel`/`confirmingLabel`/
  `reasonLabel`/`reasonPlaceholder` props for the Users feature's Deactivate
  confirmation, all defaulting to the original "Delete" wording)
- `store/slices/{auditLogsSlice,currentUserSlice}` — cross-cutting state read/written
  by every CRUD feature
- `lib/utils/{audit,currency,date,filters,generateInvoice,csv,fetchAllRows}`, `store/slices/companyProfileSlice`
- `types` (`Expense`, `ExpenseCategory`)
- `pdfjs-dist`, `tesseract.js` — dynamically imported only, inside
  `_lib/extractReceiptText.ts`'s function bodies; never a top-level import
  (bundle size + SSR safety — see that file's bullet above and the SKILL.md
  gotcha)

## CSV import/export

**Export**: `handleExport()` in `page.tsx` derives its filter predicates from
`expensesFilterParams(filters)` (2026-09-27 final-review fix — the same
mapper `fetchExpensesPage`/`fetchExpensesSummary` use, replacing an earlier
hand-rolled filter block with an invalid `"0000-00-00"`/`"9999-99-99"`
custom-range fallback), runs a fresh Supabase query, paginated via
`fetchAllRows` up to a 5 000-row overall cap (see `dashboard/SKILL.md`'s Max
Rows gotcha) and calls `exportToCsv`. Columns: `date, title, category,
vendor, amount, currency, vat_rate, vat_amount, description`.

**Import** (`ImportExpensesModal`): required and optional columns depend on the
chosen format — see the table below. Dates, decimal separators and header names
are locale-tolerant on every format (`lib/utils/localeParse`,
`lib/utils/importAliases`), so `15.01.2026` and `1.234,56` are accepted.
`vat_amount` is **not** simply computed — it follows the precedence below. All
non-skipped rows must be valid; one audit log entry for the batch (omit
`entityId`).

**What the modal does around the registry** (the Expenses sibling of
`ImportSalesModal` — mirror that file when changing this one):

- **Format dropdown** (`Select` from `components/ui/FormFields`) listing
  `EXPENSE_IMPORT_FORMAT_IDS` by `label`. Changing it re-parses the file
  already in `parsedSource` — the raw `{headers, rows}` is kept in state
  precisely so a format change never asks for a re-upload.
- **Staleness guards — two counters, and `handleFile` holds the live one.**
  - `fileReadIdRef` **is the guard that actually protects anything.**
    `handleFile` claims it before the read starts and re-checks it on **both**
    the `.then` and the `.catch`, so selecting file A then B before A's
    `FileReader` fires can't leave `parsedSource` and `parsed` describing
    different files. Only a newer **file** bumps it — a format change
    deliberately does not (see `formatIdRef` below).
  - `requestIdRef`, claimed inside `parseAndValidate`, exists for structural
    parity with `ImportSalesModal` (where the awaited step is the
    duplicate-check query). **No longer unreachable** (2026-09-17): the FX
    rate review step added a real `await fetch("/api/fx/rates")` inside
    `parseAndValidate`, a genuine async gap. `isCurrent()` now checks
    **both** `requestIdRef` (a newer format/file re-parse superseding this
    one) **and** `fileReadIdRef` (a newer file selected while the FX fetch
    was in flight — a format change alone doesn't bump `fileReadIdRef`, so
    `requestIdRef` alone would miss that case). `fileReadIdRef.current` is
    snapshotted at the top of `parseAndValidate`, before either await, and
    compared again after — this works whether the call came from
    `handleFormatChange` (no read in flight) or `handleFile`'s `.then` (past
    its own `fileReadIdRef` check already).
  - `formatIdRef` mirrors `formatId` for the async read path, and
    `handleFormatChange` updates the ref **before** it re-parses. `handleFile`'s
    `.then` parses against `formatIdRef.current`, not the `formatId` its closure
    captured, so a file that lands after a format change is parsed under the
    format now selected.
  - **This is a deliberate divergence from `ImportSalesModal`** — see the
    SKILL.md gotcha before "aligning" the two.
- **FX rate review (2026-09-17)**: Import stays disabled ("Fetching exchange rates…") while any foreign row is unconverted — `hasPendingFxConversion` (`lib/fx/convert.ts`, 2026-11-11); before that the button was live until the rate fetch resolved, letting unconverted amounts through. A row whose `currency` column names a
  plausible ISO code other than the tenant's base currency
  (`resolveSheetCurrency`, `lib/fx/convert.ts`) no longer errors or gets
  skipped — `validateExpenseRow` sets `ParsedExpenseRow.sheetCurrency` and
  leaves the row's money fields unconverted. After `setParsed`,
  `parseAndValidate` calls `detectAndReviewFxRates`, which groups those rows
  by currency, POSTs `/api/fx/rates`, and opens the shared
  `<FxRateReview>` component (`src/components/import/`) in place of the
  normal form. Confirming (`handleConfirmRates`) applies the resolved rate
  via `applyRate` (`lib/fx/convert.ts`) to each row's `amount`/`vat_amount`
  — adapted through a small wrapper object since `applyRate`'s generic
  constraint expects `total_amount`, not Expense's `amount`. Same shared
  step Sales uses (`ImportSalesModal.tsx`); see that file's CLAUDE.md
  section for the full two-pass row lifecycle.
- **Header resolution**: `resolveHeaders(headers, format.columns)`; a
  non-empty `missingRequired` is a single **file-level** error naming the
  missing columns, and no rows are validated. Otherwise every row goes
  through `canonicalizeRow`.
- **`classifySkip` runs before `validateExpenseRow`, per row.** A noise row
  legitimately has no `date`, so validating first would fail the whole file
  on `invalid or missing "date"` — the same ordering bug that once broke
  every Amazon RETURN line in Sales. (`validateExpenseRow` also calls
  `classifySkip` internally, so the two orderings agree; the modal's explicit
  call is what keeps the skip path visible at the call site.)
- **Skips are non-fatal.** `canImport` is still
  `errors.length === 0 && validRows.length > 0` — a skipped row carries
  `data: null` and `error: null`, so it can never enter `validRows` nor block
  the import. Counts are grouped by reason (`skipReasonCounts`) and each
  reason is named in the summary line; an all-skipped file reads "All N rows
  skipped — 12 blank row, 3 zero amount."
- **Category breakdown before import**: a one-line
  `Categories: shipping 40 · advertising 22 · other 42` summary, sorted by
  count descending, derived from the valid rows' `data.category`. Shown when
  the resolved header mapping has **no `category` key** (state:
  `categoriesAreGuessed`) — i.e. exactly when `categoryFor(title)` is deciding
  the category rather than the user. That is always the case for `vorsteuer`
  (the format has no such column at all) and for `generic` whenever the sheet
  omits it; it stays hidden when the user supplied categories explicitly.
  **Condition it on the guess, never on `formatId === "vorsteuer"`** — that
  was the original spec and it left `generic`'s silent guessing unreported,
  which is the exact case the breakdown exists to prevent. This modal has no
  per-row preview, so without this line a wrong guess is only discoverable
  after it has landed in the table. Don't remove it when editing the summary
  block.
- **Template button** exports the selected format's
  `columns.map((c) => c.key)` as the header line plus that format's
  `templateExample` as one data row (header-only if a format defines no
  example). `templateExample` is **ordered to match `columns`** and nothing at
  runtime checks that — a column inserted mid-list without a matching value
  ships a template whose every cell sits under the wrong header, and it would
  still "work" since all values are strings. Two tests in
  `expenseImportFormats.test.ts` pin the alignment and that each example
  re-imports cleanly.
- **windows-1252 fallback** on CSV reads (`readFileText`, copied from
  `ImportSalesModal`). Load-bearing here, not cosmetic: `categoryFor()`
  matches German fee descriptions by keyword, so a mojibaked read would push
  every row into `other`.
- **Ambiguous dates are read day-first**, and the modal says so in a note when
  `hasOrderSensitiveDate` is true. There is deliberately **no date-order
  selector** (Sales has one): the target ledger uses dot dates, which
  `parseFlexibleDate` always reads day-first regardless of order, so a
  selector would be a no-op on the file this format exists for. If a customer
  ever brings a month-first expense export, port Sales' selector +
  `detectDateOrder` conflict handling rather than silently guessing.

**Import formats (`_components/expenseImportFormats.ts`)** — the pure registry
the modal validates against:

| Format | Required columns | Notes |
|---|---|---|
| `generic` | `date, title, amount` | the original template, unchanged apart from locale tolerance (German dates, decimal commas). Optional: `category`, `vendor`, `currency` (default EUR), `vat_rate`, `description`, `invoice_number`, `vendor_vat_number`. An explicit `category` still wins and is validated against `ExpenseCategory`. A **blank** category cell keeps the historical `"other"` default; `categoryFor()` guesses only when the column is **absent entirely** — those two cases are deliberately distinct. **No** skip classification — a blank row is still an error. |
| `vorsteuer` | `date, title, amount` | German input-tax ledger (Vorsteuerkonto). `amount` is the GROSS figure; `net_amount`/`vat_amount` cross-check it; `category` always comes from `categoryFor(title)`. Skip classification is on. |

⚠️ **`vat_rate` and `vat_amount` can legitimately disagree on an imported row,
and `vat_amount` is the authority.** See the SKILL.md gotcha before writing any
code that recomputes VAT from an expense's rate.

Rules that are easy to get wrong and are pinned by
`expenseImportFormats.test.ts`:

- **`amount` may be negative or zero.** Credit notes (`Erstattung von
  Verkäufergebühren`, −123.81) are real ledger rows — migration
  `032_expenses_allow_negative_amount.sql` dropped `expenses_amount_check`
  for them. Only a *non-numeric* amount is a row error. `AddExpenseModal` and
  `EditExpenseModal` follow the same rule (see their bullet above).
- **A `vat_rate` stated as a fraction is caught by arithmetic.** When
  `net_amount`, `vat_amount` and `vat_rate` are all resolved **and
  `vat_amount !== 0`**, `|vat_amount − net_amount × vat_rate / 100|` must be
  within 0.02 or the row fails, naming Excel percentage formatting as the
  likely cause. A `.xlsx` re-saved from Excel writes `19%` as `"0.19"`, which
  passes the 0–100 range check and would store a 0.19 % rate silently. The
  `vat_amount !== 0` exemption is load-bearing — the four 19 %/€0.00 rows
  must keep passing. **Not** a magnitude heuristic (`rate < 1 ? rate * 100`),
  which was rejected on the Sales branch for corrupting a genuine 100 % rate.
- **VAT precedence is file → arithmetic → rate**, in that order, and the rate
  is deliberately last:
  1. the file's `vat_amount` when the column is present and parses;
  2. else `round2(amount − net_amount)` when the net column is present — this
     inherits the sign for free (−123.81 gross less −104.04 net is −19.77, the
     ledger's real credit-note figure);
  3. else `vatAmountFromGross`, derived from `Math.abs(amount)` with the
     amount's sign reapplied so a credit note can never produce *positive*
     input tax — reached whenever a rate is stated, tested `vatRate !== null`
     rather than by truthiness so a stated **0 %** yields `vat_amount: 0`
     (zero-rated) instead of `null` (unknown);
  4. else `null`.

  A stated rate is not evidence the tax was charged: four real rows state 19 %
  against €0.00 of actual VAT, so deriving from the rate there would invent
  €5.54 of input tax on a filed VAT return. `gross − net` gets those rows
  right; the rate does not.
- **net + VAT must reconcile with gross** within 2 cents (`does not reconcile`
  row error). The check runs whenever `net_amount` is present and VAT resolved
  — via the file *or* via step 2, where it holds by construction. It must not
  become conditional on which branch produced the VAT. `net_amount` is
  otherwise discarded — it is not a column on `Expense`.
- **`vendor_vat_number` merges two sheet columns per ROW**:
  `vendor_vat_number || tax_number`. The ledger has both a `UStID des
  Anbieters` and a `Steuernummer` and fills whichever a vendor has (fuel
  stations carry only a Steuernummer). `resolveHeaders` maps one header per
  key, so they must stay separate keys and merge here.
- **`classifySkip`'s rule order is load-bearing** and its format guard must be
  the first statement — see the SKILL.md gotchas. Rule 1 tests `date` and
  `amount` only (**not** `title`), so a section-header row carrying just a
  title is skipped as a "blank row" rather than failing the whole file on a
  date error.

## Tests

`npx jest dashboard/expenses` runs `_store/expensesSlice.test.ts`,
`_lib/expenseCategory.test.ts`, `_lib/vatPreservation.test.ts`,
`_lib/receiptPath.test.ts`, `_lib/extractReceiptText.test.ts` (only
`hasUsablePdfText` — see its bullet above) and
`_components/expenseImportFormats.test.ts`.
