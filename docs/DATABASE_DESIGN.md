# ClearCOD — PostgreSQL Database Design

- **Project:** ClearCOD (Multi-Tenant COD Settlement Reconciliation SaaS for Bangladesh Ecommerce)
- **Stage:** Step 05A — Architecture & Schema Design (No live database connected yet)
- **Target Database:** PostgreSQL 16+ (standard SQL, compatible with Neon Managed PostgreSQL and Local PostgreSQL)
- **Monetary Representation:** Integer **poisha** (`1 BDT = 100 poisha`) stored as PostgreSQL `BIGINT`

---

## 1. MVP vs. Future Entity Scope

To deliver a reliable, auditable financial reconciliation platform without premature complexity or invented courier pricing logic, the 14 proposed entities are partitioned into **Essential MVP Entities** and **Phase 2 / Future Entities**.

| Category | Entity (Table) | Scope | Rationale |
| --- | --- | --- | --- |
| Identity & Tenancy | `users` | **MVP** | Authenticated human operators across merchant organizations |
| Identity & Tenancy | `organizations` | **MVP** | Tenant boundary for each merchant business |
| Identity & Tenancy | `organization_memberships` | **MVP** | Maps users to organizations with server-enforced RBAC roles |
| Courier & Logistics | `couriers` | **MVP** | Organization-scoped courier partner registry (fictional or merchant-defined labels until adapters exist) |
| Courier & Logistics | `orders` | **MVP** | Merchant order records representing expected customer COD value |
| Courier & Logistics | `shipments` | **MVP** | Consignments dispatched via a courier, linked to orders with status and charges |
| Reconciliation Core | `settlement_batches` | **MVP** | Courier settlement statement header containing courier-reported net settlement |
| Reconciliation Core | `settlement_items` | **MVP** | Line-level statement entries linking a settlement batch to individual shipments (when provided by courier) |
| Cash Confirmation | `receipts` | **MVP** | Merchant-confirmed bank/MFS payout deposits |
| Cash Confirmation | `receipt_allocations` | **MVP** | Maps confirmed receipts to settlement batches (supports partial, split, and combined payouts cleanly) |
| Operational Integrity | `import_records` | **MVP** | Tracks uploaded CSV/statement files with SHA-256 hashes to block duplicate imports and preserve lineage |
| Security & Audit | `audit_logs` | **MVP** | Append-only financial and security audit trail |
| Dispute Workflow | `reconciliation_exceptions` | **Phase 2** | Formal exception ticketing, assignment, SLA deadlines, and dispute resolution codes (MVP computes variances dynamically without mutating shipments) |
| Tariff Engine | `versioned_charge_rules` | **Phase 2** | Effective-dated courier delivery/COD/weight/return rate cards; intentionally deferred until real merchant contracts and courier rate sheets are collected |

---

## 2. Multi-Tenant Structural Rules Applied Across All Tables

1. **Tenant Scoping:** Every tenant-owned table includes `organization_id UUID NOT NULL`.
2. **Tenant-Safe Composite Foreign Keys:** Every tenant-owned parent table defines `UNIQUE (organization_id, id)`. Child tables reference `FOREIGN KEY (organization_id, <parent_id>) REFERENCES <parent>(organization_id, id)`. This makes cross-tenant foreign-key references impossible at the database constraint layer.
3. **No Cascading Financial Deletes:** Financial tables (`orders`, `shipments`, `settlement_batches`, `settlement_items`, `receipts`, `receipt_allocations`, `import_records`, `audit_logs`) use `ON DELETE RESTRICT`. Corrections are recorded via status updates or compensating reversal entries, preserving historical auditability.
4. **UTC Timestamps:** All timestamps use `TIMESTAMPTZ NOT NULL DEFAULT now()`. Business dates (dispatch date, receipt date, statement date) use `DATE` so Bangladesh local business dates (`Asia/Dhaka`, UTC+6) are never shifted by timezone conversions.
5. **Primary Keys:** `UUID` generated via `gen_random_uuid()` (built into PostgreSQL 13+ without requiring external extensions).

---

## 3. Essential MVP Entity Definitions

### 3.1 `users`
- **Purpose:** Stores registered platform user identities (independent of organization membership so one finance manager or accountant can legitimately serve multiple merchant organizations).
- **Columns:**
  - `id UUID PRIMARY KEY DEFAULT gen_random_uuid()`
  - `email TEXT NOT NULL`
  - `full_name TEXT NOT NULL`
  - `password_hash TEXT` *(nullable if SSO/magic-link added later; auth not implemented in Step 05A)*
  - `is_active BOOLEAN NOT NULL DEFAULT true`
  - `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`
  - `updated_at TIMESTAMPTZ NOT NULL DEFAULT now()`
- **Unique Constraints & Indexes:**
  - `UNIQUE (lower(email))` — case-insensitive unique email index (`users_email_lower_uidx`)
- **Validation Constraints:**
  - `CHECK (length(trim(email)) > 3)`
  - `CHECK (length(trim(full_name)) >= 1)`

### 3.2 `organizations`
- **Purpose:** Top-level multi-tenant boundary representing a Bangladesh ecommerce merchant business.
- **Columns:**
  - `id UUID PRIMARY KEY DEFAULT gen_random_uuid()`
  - `name TEXT NOT NULL`
  - `slug TEXT NOT NULL`
  - `currency_code CHAR(3) NOT NULL DEFAULT 'BDT'`
  - `timezone TEXT NOT NULL DEFAULT 'Asia/Dhaka'`
  - `is_active BOOLEAN NOT NULL DEFAULT true`
  - `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`
  - `updated_at TIMESTAMPTZ NOT NULL DEFAULT now()`
- **Unique Constraints & Indexes:**
  - `UNIQUE (lower(slug))` (`organizations_slug_lower_uidx`)
- **Validation Constraints:**
  - `CHECK (currency_code = 'BDT')` *(MVP supports BDT poisha only; relax in future multi-currency phase)*
  - `CHECK (slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$')`

### 3.3 `organization_memberships`
- **Purpose:** Authoritative server-side mapping between `users` and `organizations` with role-based access control.
- **Columns:**
  - `id UUID PRIMARY KEY DEFAULT gen_random_uuid()`
  - `organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT`
  - `user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT`
  - `role TEXT NOT NULL` — allowed values: `'OWNER'`, `'ADMIN'`, `'FINANCE'`, `'OPERATIONS'`, `'VIEWER'`
  - `status TEXT NOT NULL DEFAULT 'ACTIVE'` — `'ACTIVE'`, `'INVITED'`, `'SUSPENDED'`
  - `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`
  - `updated_at TIMESTAMPTZ NOT NULL DEFAULT now()`
- **Unique Constraints & Indexes:**
  - `UNIQUE (organization_id, user_id)` — one membership record per user per organization
  - `INDEX (user_id, status)` — fast lookup of active organizations during server-side session authorization
- **Validation Constraints:**
  - `CHECK (role IN ('OWNER', 'ADMIN', 'FINANCE', 'OPERATIONS', 'VIEWER'))`
  - `CHECK (status IN ('ACTIVE', 'INVITED', 'SUSPENDED'))`

### 3.4 `couriers`
- **Purpose:** Organization-scoped courier partner registry. Keeps courier naming and metadata flexible without hardcoding unverified courier API contracts or rates.
- **Columns:**
  - `id UUID PRIMARY KEY DEFAULT gen_random_uuid()`
  - `organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT`
  - `code TEXT NOT NULL` *(short tenant-scoped identifier, e.g., `'SAMPLE-COURIER-A'`)*
  - `display_name TEXT NOT NULL`
  - `is_active BOOLEAN NOT NULL DEFAULT true`
  - `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`
  - `updated_at TIMESTAMPTZ NOT NULL DEFAULT now()`
- **Unique Constraints & Indexes:**
  - `UNIQUE (organization_id, id)` *(for composite tenant FKs)*
  - `UNIQUE (organization_id, lower(code))`
- **Validation Constraints:**
  - `CHECK (length(trim(code)) >= 2)`
  - `CHECK (length(trim(display_name)) >= 2)`

### 3.5 `import_records`
- **Purpose:** Records every uploaded order sheet, shipment log, or courier settlement statement file to enforce idempotency, prevent duplicate file ingestion, and provide full lineage.
- **Columns:**
  - `id UUID PRIMARY KEY DEFAULT gen_random_uuid()`
  - `organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT`
  - `uploaded_by_user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT`
  - `courier_id UUID`
  - `import_type TEXT NOT NULL` — `'ORDERS'`, `'SHIPMENTS'`, `'SETTLEMENT_STATEMENT'`
  - `original_filename TEXT NOT NULL`
  - `file_sha256 CHAR(64) NOT NULL`
  - `row_count INTEGER NOT NULL DEFAULT 0`
  - `status TEXT NOT NULL DEFAULT 'PENDING'` — `'PENDING'`, `'PROCESSED'`, `'FAILED'`, `'SUPERSEDED'`
  - `error_summary TEXT`
  - `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`
  - `processed_at TIMESTAMPTZ`
- **Foreign Keys:**
  - `FOREIGN KEY (organization_id, courier_id) REFERENCES couriers(organization_id, id) ON DELETE RESTRICT`
- **Unique Constraints & Indexes:**
  - `UNIQUE (organization_id, id)`
  - Partial unique index: `CREATE UNIQUE INDEX import_records_dedupe_uidx ON import_records (organization_id, import_type, file_sha256) WHERE status IN ('PENDING', 'PROCESSED');` — prevents importing the same file twice while allowing retries of `'FAILED'` uploads
  - `INDEX (organization_id, created_at DESC)`
- **Validation Constraints:**
  - `CHECK (import_type IN ('ORDERS', 'SHIPMENTS', 'SETTLEMENT_STATEMENT'))`
  - `CHECK (status IN ('PENDING', 'PROCESSED', 'FAILED', 'SUPERSEDED'))`
  - `CHECK (file_sha256 ~ '^[a-f0-9]{64}$')`
  - `CHECK (row_count >= 0)`

### 3.6 `orders`
- **Purpose:** Merchant ecommerce order records representing expected Cash-on-Delivery collection amounts before courier deductions.
- **Columns:**
  - `id UUID PRIMARY KEY DEFAULT gen_random_uuid()`
  - `organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT`
  - `import_record_id UUID`
  - `external_order_ref TEXT NOT NULL` *(merchant's order ID from store/ERP)*
  - `order_date DATE NOT NULL`
  - `expected_cod_poisha BIGINT NOT NULL`
  - `order_status TEXT NOT NULL DEFAULT 'OPEN'` — `'OPEN'`, `'FULFILLED'`, `'CANCELLED'`
  - `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`
  - `updated_at TIMESTAMPTZ NOT NULL DEFAULT now()`
- **Foreign Keys:**
  - `FOREIGN KEY (organization_id, import_record_id) REFERENCES import_records(organization_id, id) ON DELETE RESTRICT`
- **Unique Constraints & Indexes:**
  - `UNIQUE (organization_id, id)`
  - `UNIQUE (organization_id, external_order_ref)` — prevents duplicate order imports
  - `INDEX (organization_id, order_date DESC)`
- **Validation Constraints:**
  - `CHECK (expected_cod_poisha >= 0)`
  - `CHECK (order_status IN ('OPEN', 'FULFILLED', 'CANCELLED'))`
  - `CHECK (length(trim(external_order_ref)) >= 1)`

### 3.7 `shipments`
- **Purpose:** Individual courier consignments dispatched for orders. Tracks consignment status, COD collected, and merchant-expected delivery/return charges in integer poisha.
- **Columns:**
  - `id UUID PRIMARY KEY DEFAULT gen_random_uuid()`
  - `organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT`
  - `order_id UUID` *(nullable for shipments imported before matching order records arrive)*
  - `courier_id UUID NOT NULL`
  - `import_record_id UUID`
  - `consignment_id TEXT NOT NULL`
  - `status TEXT NOT NULL` — `'DISPATCHED'`, `'DELIVERED'`, `'PARTIAL_DELIVERED'`, `'RETURNED'`, `'CANCELLED'`
  - `dispatch_date DATE NOT NULL`
  - `status_date DATE`
  - `route_zone TEXT`
  - `cod_collected_poisha BIGINT NOT NULL DEFAULT 0`
  - `delivery_charge_poisha BIGINT NOT NULL DEFAULT 0`
  - `return_charge_poisha BIGINT NOT NULL DEFAULT 0`
  - `other_charge_poisha BIGINT NOT NULL DEFAULT 0`
  - `note TEXT NOT NULL DEFAULT ''`
  - `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`
  - `updated_at TIMESTAMPTZ NOT NULL DEFAULT now()`
- **Foreign Keys (all tenant-safe composite FKs):**
  - `FOREIGN KEY (organization_id, order_id) REFERENCES orders(organization_id, id) ON DELETE RESTRICT`
  - `FOREIGN KEY (organization_id, courier_id) REFERENCES couriers(organization_id, id) ON DELETE RESTRICT`
  - `FOREIGN KEY (organization_id, import_record_id) REFERENCES import_records(organization_id, id) ON DELETE RESTRICT`
- **Unique Constraints & Indexes:**
  - `UNIQUE (organization_id, id)`
  - `UNIQUE (organization_id, courier_id, consignment_id)` — prevents duplicate consignment records for the same courier
  - `INDEX (organization_id, status, dispatch_date DESC)`
  - `INDEX (organization_id, order_id)`
- **Validation Constraints:**
  - `CHECK (status IN ('DISPATCHED', 'DELIVERED', 'PARTIAL_DELIVERED', 'RETURNED', 'CANCELLED'))`
  - `CHECK (cod_collected_poisha >= 0)`
  - `CHECK (delivery_charge_poisha >= 0)`
  - `CHECK (return_charge_poisha >= 0)`
  - `CHECK (other_charge_poisha >= 0)`
  - `CHECK (status_date IS NULL OR status_date >= dispatch_date)`

### 3.8 `settlement_batches`
- **Purpose:** Represents a single courier settlement statement batch. Stores the **courier-reported settlement amount** explicitly and keeps it separate from expected settlement (derived from `settlement_items` / `shipments`) and merchant-confirmed receipts (derived from `receipt_allocations`).
- **Columns:**
  - `id UUID PRIMARY KEY DEFAULT gen_random_uuid()`
  - `organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT`
  - `courier_id UUID NOT NULL`
  - `import_record_id UUID`
  - `external_batch_ref TEXT NOT NULL` *(courier statement/invoice number)*
  - `period_start DATE NOT NULL`
  - `period_end DATE NOT NULL`
  - `statement_date DATE NOT NULL`
  - `courier_reported_settlement_poisha BIGINT NOT NULL`
  - `status TEXT NOT NULL DEFAULT 'OPEN'` — `'OPEN'`, `'PARTIALLY_CONFIRMED'`, `'CONFIRMED'`, `'DISPUTED'`, `'CLOSED'`
  - `row_version INTEGER NOT NULL DEFAULT 1` *(supports optimistic concurrency in addition to `FOR UPDATE` locking)*
  - `notes TEXT NOT NULL DEFAULT ''`
  - `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`
  - `updated_at TIMESTAMPTZ NOT NULL DEFAULT now()`
- **Foreign Keys:**
  - `FOREIGN KEY (organization_id, courier_id) REFERENCES couriers(organization_id, id) ON DELETE RESTRICT`
  - `FOREIGN KEY (organization_id, import_record_id) REFERENCES import_records(organization_id, id) ON DELETE RESTRICT`
- **Unique Constraints & Indexes:**
  - `UNIQUE (organization_id, id)`
  - `UNIQUE (organization_id, courier_id, external_batch_ref)` — blocks duplicate batch ingestion
  - `INDEX (organization_id, statement_date DESC)`
  - `INDEX (organization_id, status)`
- **Validation Constraints:**
  - `CHECK (period_end >= period_start)`
  - `CHECK (courier_reported_settlement_poisha >= 0)`
  - `CHECK (status IN ('OPEN', 'PARTIALLY_CONFIRMED', 'CONFIRMED', 'DISPUTED', 'CLOSED'))`
  - `CHECK (row_version >= 1)`

### 3.9 `settlement_items`
- **Purpose:** Maps individual shipments to a `settlement_batch` and records both the merchant-expected figures (snapshot at settlement time) and optional courier-reported line figures (nullable when courier only provides a batch lump sum).
- **Columns:**
  - `id UUID PRIMARY KEY DEFAULT gen_random_uuid()`
  - `organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT`
  - `settlement_batch_id UUID NOT NULL`
  - `shipment_id UUID NOT NULL`
  - `expected_cod_poisha BIGINT NOT NULL`
  - `expected_delivery_charge_poisha BIGINT NOT NULL DEFAULT 0`
  - `expected_return_charge_poisha BIGINT NOT NULL DEFAULT 0`
  - `expected_other_charge_poisha BIGINT NOT NULL DEFAULT 0`
  - `courier_reported_net_poisha BIGINT` *(nullable: never invent per-shipment reported net when courier only gives a batch total)*
  - `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`
- **Foreign Keys:**
  - `FOREIGN KEY (organization_id, settlement_batch_id) REFERENCES settlement_batches(organization_id, id) ON DELETE RESTRICT`
  - `FOREIGN KEY (organization_id, shipment_id) REFERENCES shipments(organization_id, id) ON DELETE RESTRICT`
- **Unique Constraints & Indexes:**
  - `UNIQUE (organization_id, id)`
  - `UNIQUE (organization_id, settlement_batch_id, shipment_id)` — prevents linking the same shipment twice into the same batch
  - `INDEX (organization_id, settlement_batch_id)`
  - `INDEX (organization_id, shipment_id)`
- **Validation Constraints:**
  - `CHECK (expected_cod_poisha >= 0)`
  - `CHECK (expected_delivery_charge_poisha >= 0)`
  - `CHECK (expected_return_charge_poisha >= 0)`
  - `CHECK (expected_other_charge_poisha >= 0)`

### 3.10 `receipts`
- **Purpose:** Stores actual merchant-confirmed cash payouts received in bank accounts or MFS wallets from a courier.
- **Columns:**
  - `id UUID PRIMARY KEY DEFAULT gen_random_uuid()`
  - `organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT`
  - `courier_id UUID NOT NULL`
  - `recorded_by_user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT`
  - `reference TEXT NOT NULL` *(bank transaction reference / deposit ID)*
  - `received_date DATE NOT NULL`
  - `amount_poisha BIGINT NOT NULL`
  - `payment_channel TEXT NOT NULL` — `'BANK_TRANSFER'`, `'MFS'`, `'CASH'`, `'OTHER'`
  - `status TEXT NOT NULL DEFAULT 'RECORDED'` — `'RECORDED'`, `'REVERSED'`
  - `note TEXT NOT NULL DEFAULT ''`
  - `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`
- **Foreign Keys:**
  - `FOREIGN KEY (organization_id, courier_id) REFERENCES couriers(organization_id, id) ON DELETE RESTRICT`
- **Unique Constraints & Indexes:**
  - `UNIQUE (organization_id, id)`
  - Partial unique index: `CREATE UNIQUE INDEX receipts_org_ref_uidx ON receipts (organization_id, lower(trim(reference))) WHERE status = 'RECORDED';` — rejects duplicate active receipt references case-insensitively
  - `INDEX (organization_id, received_date DESC)`
- **Validation Constraints:**
  - `CHECK (amount_poisha > 0)`
  - `CHECK (length(trim(reference)) BETWEEN 3 AND 80)`
  - `CHECK (payment_channel IN ('BANK_TRANSFER', 'MFS', 'CASH', 'OTHER'))`
  - `CHECK (status IN ('RECORDED', 'REVERSED'))`

### 3.11 `receipt_allocations`
- **Purpose:** Allocates confirmed `receipts` to `settlement_batches`. A single courier bank transfer may settle multiple batches, or one batch may be paid across multiple partial transfers; this join ledger models both cleanly without duplicating receipt money.
- **Columns:**
  - `id UUID PRIMARY KEY DEFAULT gen_random_uuid()`
  - `organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT`
  - `receipt_id UUID NOT NULL`
  - `settlement_batch_id UUID NOT NULL`
  - `allocated_poisha BIGINT NOT NULL`
  - `allocated_by_user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT`
  - `status TEXT NOT NULL DEFAULT 'ACTIVE'` — `'ACTIVE'`, `'REVERSED'`
  - `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`
- **Foreign Keys:**
  - `FOREIGN KEY (organization_id, receipt_id) REFERENCES receipts(organization_id, id) ON DELETE RESTRICT`
  - `FOREIGN KEY (organization_id, settlement_batch_id) REFERENCES settlement_batches(organization_id, id) ON DELETE RESTRICT`
- **Unique Constraints & Indexes:**
  - Partial unique index: `CREATE UNIQUE INDEX receipt_allocations_active_pair_uidx ON receipt_allocations (organization_id, receipt_id, settlement_batch_id) WHERE status = 'ACTIVE';` — prevents duplicate active allocation of the same receipt to the same batch
  - `INDEX (organization_id, settlement_batch_id) WHERE status = 'ACTIVE'`
  - `INDEX (organization_id, receipt_id) WHERE status = 'ACTIVE'`
- **Validation Constraints:**
  - `CHECK (allocated_poisha > 0)`
  - `CHECK (status IN ('ACTIVE', 'REVERSED'))`

### 3.12 `audit_logs`
- **Purpose:** Append-only, tamper-evident log of every financial mutation, import, receipt entry/allocation, authorization change, and CSV export.
- **Columns:**
  - `id UUID PRIMARY KEY DEFAULT gen_random_uuid()`
  - `organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT`
  - `actor_user_id UUID REFERENCES users(id) ON DELETE RESTRICT` *(nullable only for system background jobs)*
  - `action TEXT NOT NULL` *(e.g., `'RECEIPT_RECORDED'`, `'RECEIPT_ALLOCATED'`, `'IMPORT_PROCESSED'`, `'ROLE_UPDATED'`, `'CSV_EXPORTED'`)*
  - `entity_type TEXT NOT NULL`
  - `entity_id UUID`
  - `request_id TEXT`
  - `before_state JSONB`
  - `after_state JSONB`
  - `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`
- **Indexes:**
  - `INDEX (organization_id, created_at DESC)`
  - `INDEX (organization_id, entity_type, entity_id)`
- **Database Permissions:** Runtime DB role is granted `INSERT, SELECT` only on `audit_logs` (`UPDATE` and `DELETE` revoked).

---

## 4. Phase 2 / Future Entities (Deferred Until Validated)

### 4.1 `reconciliation_exceptions` (Phase 2)
- **Purpose:** Tracks formal dispute investigations on batch-level variances or itemized shipment discrepancies (e.g., open, under courier review, resolved with credit note, written off) with owner assignment and evidence attachments.
- **Key Links:** Composite tenant FKs to `settlement_batches(organization_id, id)` and optionally `settlement_items(organization_id, id)`.
- **Why Deferred:** MVP already separates `settlement_variance_poisha` and `awaiting_receipt_confirmation_poisha` neutrally without inventing dispute statuses before observing real merchant workflows.

### 4.2 `versioned_charge_rules` (Phase 2)
- **Purpose:** Effective-dated (`effective_from`, `effective_to`) courier charge rule definitions (delivery fee, COD fee percentage/basis points, weight slab surcharges, return charge policies) scoped by `(organization_id, courier_id)`.
- **Why Deferred:** We must **not** invent Bangladeshi courier pricing structures, weight tiers, or COD commission formulas before reviewing actual merchant courier contracts and redacted settlement sheets.

---

## 5. Financial Correctness & Concurrency Controls

### 5.1 Integer Poisha Storage & Safe TypeScript Serialization
- **PostgreSQL Type:** `BIGINT` (signed 64-bit integer, range `-9,223,372,036,854,775,808` to `+9,223,372,036,854,775,807` poisha). Never use `FLOAT`, `REAL`, `DOUBLE PRECISION`, or `MONEY`.
- **PostgreSQL ↔ TypeScript Bridge:**
  - `node-postgres` (`pg`) returns `BIGINT` columns as `string` by default because 64-bit integers can exceed JavaScript's `Number.MAX_SAFE_INTEGER` (`9,007,199,254,740,991` poisha ≈ `BDT 90.07 trillion`).
  - All repository mappers MUST pass DB `BIGINT` strings through an explicit `parseDbPoisha(raw: string | number): Poisha` validator:
    1. Assert `/^-?\d+$/.test(String(raw))`
    2. Convert via `BigInt` check: verify value is within `[Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER]`
    3. Return `Number(raw)` as verified integer `Poisha` (compatible with existing `src/lib/reconciliation/calculations.ts`), or throw a domain overflow error rather than silently losing precision.
  - All API JSON payloads serialize monetary values as integer `*_poisha` fields (or formatted strings for display only), never floating-point Taka numbers.

### 5.2 Strict Separation of Financial Balances
For any `settlement_batch`:
1. **`expected_settlement_poisha`** = `SUM(expected_cod_poisha - expected_delivery_charge_poisha - expected_return_charge_poisha - expected_other_charge_poisha)` across `settlement_items`.
2. **`courier_reported_settlement_poisha`** = recorded directly from the courier statement on `settlement_batches`.
3. **`merchant_confirmed_receipts_poisha`** = `SUM(allocated_poisha)` across `ACTIVE` rows in `receipt_allocations` for that batch.
4. **`settlement_variance_poisha`** = `expected_settlement_poisha - courier_reported_settlement_poisha`.
   - Remains neutral (never labelled "stolen", "lost", or "recoverable" without investigation).
   - Never forced onto a specific `shipment_id` when `settlement_items.courier_reported_net_poisha IS NULL`.
5. **`awaiting_receipt_confirmation_poisha`** = `courier_reported_settlement_poisha - merchant_confirmed_receipts_poisha`.

### 5.3 Transactional Concurrency Control for Receipt Allocations
To prevent race conditions (e.g., two finance users simultaneously allocating BDT 1,010 against the same batch, causing over-allocation):
1. Open a PostgreSQL transaction (`BEGIN`).
2. Acquire deterministic row-level locks in fixed order to prevent deadlocks:
   - `SELECT id, courier_reported_settlement_poisha FROM settlement_batches WHERE organization_id = $1 AND id = $2 FOR UPDATE;`
   - `SELECT id, amount_poisha, status FROM receipts WHERE organization_id = $1 AND id = $2 FOR UPDATE;`
3. Recompute active allocations inside the transaction:
   - Verify `receipt.status = 'RECORDED'`.
   - Verify `sum(active allocations for receipt) + new_allocated_poisha <= receipt.amount_poisha`.
   - Verify `sum(active allocations for batch) + new_allocated_poisha <= batch.courier_reported_settlement_poisha`.
4. Insert into `receipt_allocations`, update `settlement_batches.status` (`PARTIALLY_CONFIRMED` / `CONFIRMED`) and increment `row_version`.
5. Insert corresponding `audit_logs` record inside the same transaction.
6. `COMMIT` (any error triggers `ROLLBACK`, leaving zero partial writes).

---

## 6. Unverified Business Assumptions (Must Confirm Before Production Rules)

The following assumptions are **unverified** and must be validated with Bangladesh ecommerce merchants before coding automated settlement parsers or charge rules:

1. **Multi-Batch vs. Single-Batch Payouts:** Whether couriers typically send one bank deposit per settlement batch, one combined deposit covering multiple batches, or split payouts across bank + MFS. *(The `receipt_allocations` join table safely handles all three without schema rework.)*
2. **Negative Net Settlements:** Whether a batch with heavy returns can produce a negative courier-reported settlement (merchant owes courier). Currently `CHECK (courier_reported_settlement_poisha >= 0)` assumes non-negative payouts; verify if negative carry-forward balances occur.
3. **Partial Delivery COD Handling:** Whether partial deliveries appear as one consignment with reduced COD collected or as two separate consignments (delivered + returned).
4. **Return Fee Billing Timing:** Whether return charges are deducted in the same settlement batch as deliveries or billed in a separate monthly/weekly adjustment batch.
5. **VAT / Tax / MFS Cash-Out Deductions:** Whether couriers deduct separate VAT, COD percentage fees, or MFS disbursement fees at the batch level or line level.
6. **Shipment Settlement Re-Adjustment:** Whether a single shipment can appear in a later adjustment settlement batch (e.g., reversal of a previously disputed charge).

---

## 7. Customer Data Discovery (Required Before Real CSV Adapters)

Before implementing any courier-specific CSV/Excel import adapters, collect **authorized, PII-redacted sample files** from 2–3 real Bangladesh ecommerce merchants (with customer names, phone numbers, and street addresses masked/removed):

1. **Merchant Order Export Sample (10–25 rows):**
   - Columns showing order ID, order date, payment method (COD vs. prepaid), item subtotal, shipping fee charged to customer, and expected COD collection amount.
2. **Courier Dispatch / Consignment Export Sample (10–25 rows):**
   - Columns showing consignment ID, merchant order reference, parcel status values (delivered, partial, returned, cancelled), weight declared vs. billed, and status dates.
3. **Courier COD Settlement Statement Sample (at least 1 full batch):**
   - Header fields (statement ID, period, payout date, total reported net payout) and line-item columns (if itemized) showing exact column names, date format, currency formatting, and how fees/adjustments appear.
4. **Bank / MFS Payout Confirmation Sample (redacted account numbers):**
   - Reference ID format, settlement date vs. bank credit date lag, and whether batch IDs appear in transfer narrations.
5. **Return & Adjustment Sample (if applicable):**
   - Example of how returned parcels, partial deliveries, and weight/fee adjustments are represented in courier statements.
