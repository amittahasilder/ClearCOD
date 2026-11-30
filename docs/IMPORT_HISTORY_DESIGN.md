# ClearCOD — Import History & Source Evidence UI Design (Step 08B.2)

**Routes:** `/dashboard/import`, `/dashboard/import/history`, `/dashboard/import/history/[id]`  
**Required Permissions:** `imports:preview` / `imports:commit` / `imports:history:read` (`OWNER`, `ADMIN`, `FINANCE` only; `OPERATIONS` & `VIEWER` receive `Access Restricted` with zero data rendered)  
**Design System:** Deep Navy `#0B1B34`, Blue Accent `#1D4ED8`, White/Slate surfaces, Geist Sans & Mono typography

---

## 1. Workflow & Information Architecture

1. **Upload & Validation Preview (`/dashboard/import`):**
   - Prominent amber banner displaying both mandatory disclaimers:
     - `Development test format only.`
     - `Imported courier-reported source records are not independently verified settlements or confirmed merchant payments.`
   - Header action linking directly to **View Import History** (`/dashboard/import/history`) and **Download Synthetic CSV Sample**.
   - **Confirm Import** button appears ONLY inside preview results and is enabled ONLY when `preview.commitEligible === true` and a signed 15-minute `confirmationToken` is present.
   - Clicking **Confirm Import** opens an accessible modal confirmation dialog (`role="dialog"`, `aria-modal="true"`) summarizing filename, courier, eligible matched row count, and courier-reported net settlement, reminding the user that no existing orders, shipments, settlements, or receipts will be modified.
   - On commit confirmation, the client re-uploads the original CSV file alongside `confirmationToken` and a stable preview-scoped `idempotencyKey`, displaying a loading state (`Committing Import...`), actionable conflict/stale/expired errors, or a clean **Import Committed Successfully** receipt linking directly to `/dashboard/import/history/[id]`.
2. **Durable Import History (`/dashboard/import/history`):**
   - Server-rendered initial page (`GET /api/imports` for interactive filtering & pagination).
   - Filters: search (filename, adapter ID, SHA-256 prefix), courier profile dropdown, `From Date` / `To Date` (Asia/Dhaka date bounds), bounded pagination (`limit <= 50`).
   - Desktop table + responsive mobile card view showing sanitized filename, truncated SHA-256, courier & adapter version, status pill, saved row count, courier-reported gross COD & reported net settlement, processed timestamp, and **Inspect** link.
   - Clean empty state guiding authorized users to `/dashboard/import`.
3. **Committed Source Record Detail (`/dashboard/import/history/[id]`):**
   - Displays non-sensitive import metadata summary cards (Import ID, File SHA-256, Courier & Adapter, Saved Source Rows, Courier Reported Gross COD, Courier Reported Net).
   - Cross-tenant or nonexistent IDs render a neutral **Import Record Not Found** screen (preventing cross-tenant enumeration).
   - Searchable, status-filterable, paginated normalized `import_source_rows` table (`GET /api/imports/[id]/rows`) showing source row number, verbatim consignment ref (preserving leading zeros), statement ref, reported status, exact BDT amounts (explicitly labeling missing `null` fields as `Missing` vs explicit `0`), negative nets, and direct link to `/dashboard/shipments/[matchedShipmentId]`.
   - **Source Evidence Retention Boundary:** Never displays raw uploaded CSV file dumps, unvalidated customer PII, or synthetic records disguised as verified merchant transactions.
