# ClearCOD — Discrepancy Management & Review Workflow Architecture (Step 09B)

**Milestone:** Step 09B — Secure Discrepancy Detection, Persistent Reconciliation Snapshots & Review Workflow  
**Environment:** Isolated Development Branch (`dev-migration-test`, Neon PostgreSQL 18.7)  
**Source of Truth:** `src/lib/reconciliation/engine/discrepancy-classifier.ts`, `src/server/services/discrepancies.ts`, `drizzle/migrations/0019_reconciliation_snapshots_and_discrepancies.sql`, `drizzle/migrations/0020_reconciliation_write_gateway_security.sql`

---

## 1. Evidence-Backed Discrepancy Detection Rules

When an authorized user (`OWNER`, `ADMIN`, or `FINANCE`) saves a synthetic reconciliation snapshot, ClearCOD evaluates every calculated row through `detectDiscrepancyEvidence(...)` (`src/lib/reconciliation/engine/discrepancy-classifier.ts`):

### 1.1 Row Classification -> Case Creation Matrix

| Reconciliation Classification | Discrepancy Case Created? | Default Evidence-Backed Reason Category |
| --- | :---: | --- |
| `MATCHED_AMOUNT` | **No** (0 cases created) | None |
| `POSITIVE_VARIANCE` | **Yes** | Specific single-component difference, `MULTIPLE_COMPONENT_DIFFERENCES`, or `UNEXPLAINED_VARIANCE` |
| `NEGATIVE_VARIANCE` | **Yes** | Specific single-component difference, `MULTIPLE_COMPONENT_DIFFERENCES`, or `UNEXPLAINED_VARIANCE` |
| `EXPECTED_AMOUNT_UNAVAILABLE` | **Yes** | `MISSING_EVIDENCE` (records explicit `missing_input_reasons`) |
| `REPORTED_AMOUNT_UNAVAILABLE` | **Yes** | `MISSING_EVIDENCE` (records explicit `missing_input_reasons`) |
| `REVIEW_REQUIRED` | **Yes** | `STATUS_MISMATCH`, `MISSING_EVIDENCE`, or `OTHER_REVIEW_REASON` |

### 1.2 Non-Speculative Component Attribution
- ClearCOD **never guesses** why a financial variance occurred and **never describes variances as stolen, lost, or recovered money**.
- A specific component category (`COD_DIFFERENCE`, `DELIVERY_FEE_DIFFERENCE`, `RETURN_FEE_DIFFERENCE`, `OTHER_FEE_DIFFERENCE`, `ADJUSTMENT_DIFFERENCE`) is assigned **only** when both independent expected evidence and courier-reported evidence are non-null (or non-ambiguous) across all components and that single component's exact poisha delta equals `signed_variance_poisha`.
- When two or more evidenced components differ and their signed contributions sum to `signed_variance_poisha`, `MULTIPLE_COMPONENT_DIFFERENCES` is assigned.
- Whenever any nullable component makes attribution ambiguous, ClearCOD conservatively assigns `UNEXPLAINED_VARIANCE` for human review.

---

## 2. Review Workflow State Machine & Optimistic Concurrency

Each `public.discrepancy_cases` row tracks mutable operational review fields (`review_status`, `reason_category`, `latest_note`, `assigned_reviewer_user_id`, `reviewed_by_user_id`, `reviewed_at`, `reopened_at`, `row_version`) alongside frozen calculation evidence (`expected_net_poisha`, `courier_reported_net_poisha`, `signed_variance_poisha`, `classification`, `detected_reason_category`, `reconciliation_run_id`, `reconciliation_result_row_id`).

```mermaid
stateDiagram-v2
    [*] --> OPEN: CASE_CREATED (rowVersion = 1)
    OPEN --> IN_REVIEW: START_REVIEW
    OPEN --> OPEN: ADD_NOTE / UPDATE_CATEGORY
    OPEN --> REVIEWED: MARK_REVIEWED (note >= 5 chars required)
    IN_REVIEW --> IN_REVIEW: ADD_NOTE / UPDATE_CATEGORY
    IN_REVIEW --> REVIEWED: MARK_REVIEWED (note >= 5 chars required)
    REVIEWED --> OPEN: REOPEN (note >= 5 chars required)
    OPEN --> SUPERSEDED: Newer Snapshot Saved (Frozen)
    IN_REVIEW --> SUPERSEDED: Newer Snapshot Saved (Frozen)
    REVIEWED --> SUPERSEDED: Newer Snapshot Saved (Frozen)
```

### Strict Workflow & Concurrency Rules (`public.app_transition_discrepancy_case`)
1. **Optimistic Concurrency Control:** Every `POST /api/discrepancies/[id]/review` request must supply `rowVersion`. Inside PostgreSQL, `app_transition_discrepancy_case` acquires `SELECT ... FOR UPDATE` on `public.discrepancy_cases` and rejects stale versions with `STALE_ROW_VERSION` (`409 Conflict`). Each accepted action increments `row_version` by `+1`.
2. **Meaningful Notes Required:**
   - `MARK_REVIEWED` and `REOPEN` require a sanitized note between `5` and `1000` characters (`400 REVIEW_VALIDATION_FAILED` otherwise).
   - `ADD_NOTE` requires a sanitized note between `3` and `1000` characters.
   - `REVIEWED` cases cannot accept `ADD_NOTE`, `UPDATE_CATEGORY`, or `START_REVIEW` unless reopened first (`REOPEN` transitions `REVIEWED -> OPEN`).
3. **Append-Only Review Timeline (`public.discrepancy_review_events`):** Every creation, review action, and supersession appends an immutable row recording `event_type`, `from_status`, `to_status`, `from_reason_category`, `to_reason_category`, `note`, `case_row_version`, `actor_user_id`, `request_id`, and `created_at` alongside an atomic `public.audit_logs` entry (`DISCREPANCY_CASE_REVIEW_UPDATED`).
4. **Superseding Snapshot Handling:** Partial unique index `discrepancy_cases_one_active_per_event_uidx` (`ON (organization_id, courier_id, business_event_key) WHERE is_superseded = false`) prevents duplicate active cases for the same business event. When a newer reconciliation snapshot supersedes an earlier run, old cases are marked `is_superseded = true` with an audited `SUPERSEDED` event, permanently freezing their evidence and prior review timeline.

---

## 3. Non-Financial Operational Boundary & Security

- **Zero Financial Mutation:** Completing or reopening a discrepancy review **never** modifies `expected_net_poisha`, `courier_reported_net_poisha`, `signed_variance_poisha`, `orders`, `shipments`, `settlement_batches`, `settlement_items`, `receipts`, or `receipt_allocations`. No settlement posting, write-off, credit note, or payment confirmation exists in Step 09B.
- **Database Trigger Enforcement:** `enforce_discrepancy_case_immutability()` (`BEFORE UPDATE ON public.discrepancy_cases`) blocks any modification to amounts, classification, `detected_reason_category`, synthetic flags, or run/row pointers, and blocks all updates once `is_superseded = true`. `prevent_discrepancy_review_event_mutation()` and `prevent_financial_record_deletion()` block `UPDATE` and `DELETE` on review history permanently.
- **Role & Permission Separation:**
  - Enforced application permissions: `discrepancies:read` and `discrepancies:review` (`OWNER`, `ADMIN`, `FINANCE` only; `OPERATIONS` and `VIEWER` denied `403`).
  - Database gateway owner: `clearcod_reconciliation_definer` (`NOLOGIN`, `NOSUPERUSER`, `NOBYPASSRLS`, `SET search_path = pg_catalog, pg_temp`), re-verifying live membership under `pg_advisory_xact_lock_shared(hashtext('clearcod:org-team:' || org_id))` so concurrent role demotions or suspensions take effect immediately.

---

## 4. Current Milestone Limitations

1. **Synthetic Data Only:** Only `SYNTHETIC_TEST_V1` imports and `SYNTHETIC_FEE_RULES_V1` rules are supported. Real courier formats and contractual merchant fee schedules (Pathao, Steadfast, RedX, Paperfly) remain intentionally blocked pending verified source specifications.
2. **Operational Triage Only:** Discrepancy review tracks investigation status, categorized evidence reasons, and audit notes only; downstream settlement dispute resolution, courier adjustments, and bank receipt reconciliation remain separate future milestones.
