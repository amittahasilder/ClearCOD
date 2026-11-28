# ClearCOD — Database Entity Relationship Diagrams (ERD)

This document visualizes the multi-tenant PostgreSQL schema specified in [DATABASE_DESIGN.md](./DATABASE_DESIGN.md).

- **Multi-tenant enforcement:** Every tenant-owned table includes `organization_id` and enforces composite tenant foreign keys `(organization_id, id)` so cross-tenant references are blocked by PostgreSQL itself.
- **Monetary fields:** All `*_poisha` fields are PostgreSQL `BIGINT` (`1 BDT = 100 poisha`).

---

## 1. Essential MVP Schema ERD

```mermaid
erDiagram
    USERS {
        uuid id PK
        text email UK
        text full_name
        boolean is_active
        timestamptz created_at
    }

    ORGANIZATIONS {
        uuid id PK
        text name
        text slug UK
        char3 currency_code
        text timezone
        boolean is_active
        timestamptz created_at
    }

    ORGANIZATION_MEMBERSHIPS {
        uuid id PK
        uuid organization_id FK
        uuid user_id FK
        text role
        text status
        timestamptz created_at
    }

    COURIERS {
        uuid id PK
        uuid organization_id FK
        text code
        text display_name
        boolean is_active
    }

    IMPORT_RECORDS {
        uuid id PK
        uuid organization_id FK
        uuid uploaded_by_user_id FK
        uuid courier_id FK
        text import_type
        text original_filename
        char64 file_sha256
        integer row_count
        text status
        timestamptz created_at
    }

    ORDERS {
        uuid id PK
        uuid organization_id FK
        uuid import_record_id FK
        text external_order_ref
        date order_date
        bigint expected_cod_poisha
        text order_status
    }

    SHIPMENTS {
        uuid id PK
        uuid organization_id FK
        uuid order_id FK
        uuid courier_id FK
        uuid import_record_id FK
        text consignment_id
        text status
        date dispatch_date
        date status_date
        bigint cod_collected_poisha
        bigint delivery_charge_poisha
        bigint return_charge_poisha
        bigint other_charge_poisha
    }

    SETTLEMENT_BATCHES {
        uuid id PK
        uuid organization_id FK
        uuid courier_id FK
        uuid import_record_id FK
        text external_batch_ref
        date period_start
        date period_end
        date statement_date
        bigint courier_reported_settlement_poisha
        text status
        integer row_version
    }

    SETTLEMENT_ITEMS {
        uuid id PK
        uuid organization_id FK
        uuid settlement_batch_id FK
        uuid shipment_id FK
        bigint expected_cod_poisha
        bigint expected_delivery_charge_poisha
        bigint expected_return_charge_poisha
        bigint expected_other_charge_poisha
        bigint courier_reported_net_poisha
    }

    RECEIPTS {
        uuid id PK
        uuid organization_id FK
        uuid courier_id FK
        uuid recorded_by_user_id FK
        text reference
        date received_date
        bigint amount_poisha
        text payment_channel
        text status
    }

    RECEIPT_ALLOCATIONS {
        uuid id PK
        uuid organization_id FK
        uuid receipt_id FK
        uuid settlement_batch_id FK
        bigint allocated_poisha
        uuid allocated_by_user_id FK
        text status
        timestamptz created_at
    }

    AUDIT_LOGS {
        uuid id PK
        uuid organization_id FK
        uuid actor_user_id FK
        text action
        text entity_type
        uuid entity_id
        jsonb before_state
        jsonb after_state
        timestamptz created_at
    }

    USERS ||--o{ ORGANIZATION_MEMBERSHIPS : "belongs to"
    ORGANIZATIONS ||--o{ ORGANIZATION_MEMBERSHIPS : "has members"
    ORGANIZATIONS ||--o{ COURIERS : "configures"
    ORGANIZATIONS ||--o{ IMPORT_RECORDS : "owns"
    ORGANIZATIONS ||--o{ ORDERS : "owns"
    ORGANIZATIONS ||--o{ SHIPMENTS : "owns"
    ORGANIZATIONS ||--o{ SETTLEMENT_BATCHES : "owns"
    ORGANIZATIONS ||--o{ RECEIPTS : "owns"
    ORGANIZATIONS ||--o{ AUDIT_LOGS : "records"

    USERS ||--o{ IMPORT_RECORDS : "uploads"
    USERS ||--o{ RECEIPTS : "records"
    USERS ||--o{ RECEIPT_ALLOCATIONS : "allocates"
    USERS ||--o{ AUDIT_LOGS : "performs"

    COURIERS ||--o{ IMPORT_RECORDS : "source of"
    COURIERS ||--o{ SHIPMENTS : "carries"
    COURIERS ||--o{ SETTLEMENT_BATCHES : "issues"
    COURIERS ||--o{ RECEIPTS : "remits"

    IMPORT_RECORDS ||--o{ ORDERS : "ingests"
    IMPORT_RECORDS ||--o{ SHIPMENTS : "ingests"
    IMPORT_RECORDS ||--o{ SETTLEMENT_BATCHES : "ingests"

    ORDERS ||--o{ SHIPMENTS : "fulfilled by"
    SHIPMENTS ||--o{ SETTLEMENT_ITEMS : "settled in"
    SETTLEMENT_BATCHES ||--o{ SETTLEMENT_ITEMS : "contains"

    RECEIPTS ||--o{ RECEIPT_ALLOCATIONS : "allocated via"
    SETTLEMENT_BATCHES ||--o{ RECEIPT_ALLOCATIONS : "confirmed by"
```

---

## 2. Phase 2 Extension Entities ERD (Deferred)

These tables plug cleanly into the MVP schema via composite tenant foreign keys `(organization_id, id)` once merchant rate sheets and dispute workflows are validated.

```mermaid
erDiagram
    ORGANIZATIONS {
        uuid id PK
        text name
    }

    COURIERS {
        uuid id PK
        uuid organization_id FK
        text code
    }

    SETTLEMENT_BATCHES {
        uuid id PK
        uuid organization_id FK
        text external_batch_ref
    }

    SETTLEMENT_ITEMS {
        uuid id PK
        uuid organization_id FK
        uuid settlement_batch_id FK
        uuid shipment_id FK
    }

    USERS {
        uuid id PK
        text email
    }

    RECONCILIATION_EXCEPTIONS {
        uuid id PK
        uuid organization_id FK
        uuid settlement_batch_id FK
        uuid settlement_item_id FK
        text exception_type
        bigint variance_poisha
        text status
        uuid assigned_to_user_id FK
        text resolution_note
        timestamptz created_at
    }

    VERSIONED_CHARGE_RULES {
        uuid id PK
        uuid organization_id FK
        uuid courier_id FK
        integer version_number
        date effective_from
        date effective_to
        jsonb rule_definition
        boolean is_active
        timestamptz created_at
    }

    ORGANIZATIONS ||--o{ RECONCILIATION_EXCEPTIONS : "tracks"
    SETTLEMENT_BATCHES ||--o{ RECONCILIATION_EXCEPTIONS : "raises"
    SETTLEMENT_ITEMS ||--o{ RECONCILIATION_EXCEPTIONS : "optionally references"
    USERS ||--o{ RECONCILIATION_EXCEPTIONS : "assigned to"

    ORGANIZATIONS ||--o{ VERSIONED_CHARGE_RULES : "defines"
    COURIERS ||--o{ VERSIONED_CHARGE_RULES : "priced by"
```

---

## 3. Relationship & Delete Policy Summary

| Child Table | Parent Table(s) | Foreign Key Columns | Delete Rule |
| --- | --- | --- | --- |
| `organization_memberships` | `organizations`, `users` | `(organization_id)`, `(user_id)` | `RESTRICT` |
| `couriers` | `organizations` | `(organization_id)` | `RESTRICT` |
| `import_records` | `organizations`, `users`, `couriers` | `(organization_id)`, `(uploaded_by_user_id)`, `(organization_id, courier_id)` | `RESTRICT` |
| `orders` | `organizations`, `import_records` | `(organization_id)`, `(organization_id, import_record_id)` | `RESTRICT` |
| `shipments` | `organizations`, `orders`, `couriers`, `import_records` | `(organization_id)`, `(organization_id, order_id)`, `(organization_id, courier_id)`, `(organization_id, import_record_id)` | `RESTRICT` |
| `settlement_batches` | `organizations`, `couriers`, `import_records` | `(organization_id)`, `(organization_id, courier_id)`, `(organization_id, import_record_id)` | `RESTRICT` |
| `settlement_items` | `organizations`, `settlement_batches`, `shipments` | `(organization_id)`, `(organization_id, settlement_batch_id)`, `(organization_id, shipment_id)` | `RESTRICT` |
| `receipts` | `organizations`, `couriers`, `users` | `(organization_id)`, `(organization_id, courier_id)`, `(recorded_by_user_id)` | `RESTRICT` |
| `receipt_allocations` | `organizations`, `receipts`, `settlement_batches`, `users` | `(organization_id)`, `(organization_id, receipt_id)`, `(organization_id, settlement_batch_id)`, `(allocated_by_user_id)` | `RESTRICT` |
| `audit_logs` | `organizations`, `users` | `(organization_id)`, `(actor_user_id)` | `RESTRICT` |
