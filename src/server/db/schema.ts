import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  char,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

import { authUser } from "./auth-schema.ts";

/**
 * ClearCOD Multi-Tenant PostgreSQL MVP Schema (12 Essential Tables)
 *
 * Security & Financial Invariants:
 * 1. Every tenant-owned parent table exposes UNIQUE (organization_id, id).
 * 2. Every tenant-owned child table enforces composite foreign keys (organization_id, parent_id)
 *    with ON DELETE RESTRICT, making cross-tenant references and cascading financial deletes impossible.
 * 3. Monetary amounts are stored strictly as PostgreSQL BIGINT integer poisha (1 BDT = 100 poisha).
 * 4. Signed net settlements & adjustments are distinguished from non-negative fees and positive receipts.
 * 5. Row-Level Security (RLS) policies, fail-closed tenant context, and append-only audit_logs triggers
 *    are enforced in the companion reviewed security SQL migration (drizzle/migrations/0001_*).
 */

// ---------------------------------------------------------------------------
// 1. users
// ---------------------------------------------------------------------------
export const users = pgTable(
  "users",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    authUserId: text("auth_user_id").references(() => authUser.id, {
      onDelete: "restrict",
    }),
    email: text("email").notNull(),
    fullName: text("full_name").notNull(),
    passwordHash: text("password_hash"),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("users_auth_user_id_uq").on(table.authUserId),
    uniqueIndex("users_email_lower_uidx").on(sql`lower(${table.email})`),
    check(
      "users_auth_user_id_nonempty_chk",
      sql`${table.authUserId} IS NULL OR length(trim(${table.authUserId})) >= 1`,
    ),
    check("users_email_length_chk", sql`length(trim(${table.email})) > 3`),
    check(
      "users_full_name_length_chk",
      sql`length(trim(${table.fullName})) >= 1`,
    ),
  ],
);

// ---------------------------------------------------------------------------
// 2. organizations
// ---------------------------------------------------------------------------
export const organizations = pgTable(
  "organizations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    currencyCode: char("currency_code", { length: 3 }).notNull().default("BDT"),
    timezone: text("timezone").notNull().default("Asia/Dhaka"),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("organizations_slug_lower_uidx").on(sql`lower(${table.slug})`),
    check("organizations_name_length_chk", sql`length(trim(${table.name})) >= 2`),
    check("organizations_currency_bdt_chk", sql`${table.currencyCode} = 'BDT'`),
    check(
      "organizations_slug_format_chk",
      sql`${table.slug} ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'`,
    ),
  ],
);

// ---------------------------------------------------------------------------
// 3. organization_memberships
// ---------------------------------------------------------------------------
export const organizationMemberships = pgTable(
  "organization_memberships",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    role: text("role").notNull(),
    status: text("status").notNull().default("ACTIVE"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("organization_memberships_org_user_uq").on(
      table.organizationId,
      table.userId,
    ),
    index("organization_memberships_user_status_idx").on(
      table.userId,
      table.status,
    ),
    check(
      "organization_memberships_role_chk",
      sql`${table.role} IN ('OWNER', 'ADMIN', 'FINANCE', 'OPERATIONS', 'VIEWER')`,
    ),
    check(
      "organization_memberships_status_chk",
      sql`${table.status} IN ('ACTIVE', 'INVITED', 'SUSPENDED')`,
    ),
  ],
);

// ---------------------------------------------------------------------------
// 4. couriers
// ---------------------------------------------------------------------------
export const couriers = pgTable(
  "couriers",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    code: text("code").notNull(),
    displayName: text("display_name").notNull(),
    merchantAccountRef: text("merchant_account_ref"),
    isActive: boolean("is_active").notNull().default(true),
    rowVersion: integer("row_version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("couriers_org_id_uq").on(table.organizationId, table.id),
    uniqueIndex("couriers_org_code_lower_uidx").on(
      table.organizationId,
      sql`lower(${table.code})`,
    ),
    uniqueIndex("couriers_org_code_trimmed_lower_uidx").on(
      table.organizationId,
      sql`lower(trim(${table.code}))`,
    ),
    uniqueIndex("couriers_org_display_name_lower_uidx").on(
      table.organizationId,
      sql`lower(trim(${table.displayName}))`,
    ),
    check("couriers_code_length_chk", sql`length(trim(${table.code})) >= 2`),
    check(
      "couriers_code_max_len_chk",
      sql`length(trim(${table.code})) <= 40`,
    ),
    check(
      "couriers_display_name_length_chk",
      sql`length(trim(${table.displayName})) >= 2`,
    ),
    check(
      "couriers_display_name_max_len_chk",
      sql`length(trim(${table.displayName})) <= 80`,
    ),
    check(
      "couriers_merchant_ref_len_chk",
      sql`${table.merchantAccountRef} IS NULL OR length(trim(${table.merchantAccountRef})) BETWEEN 1 AND 80`,
    ),
    check("couriers_row_version_chk", sql`${table.rowVersion} >= 1`),
  ],
);

// ---------------------------------------------------------------------------
// 5. import_records
// ---------------------------------------------------------------------------
export const importRecords = pgTable(
  "import_records",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    uploadedByUserId: uuid("uploaded_by_user_id").notNull(),
    courierId: uuid("courier_id"),
    importType: text("import_type").notNull(),
    originalFilename: text("original_filename").notNull(),
    fileSha256: char("file_sha256", { length: 64 }).notNull(),
    rowCount: integer("row_count").notNull().default(0),
    status: text("status").notNull().default("PENDING"),
    errorSummary: text("error_summary"),
    adapterId: text("adapter_id"),
    adapterVersion: text("adapter_version"),
    previewFingerprint: char("preview_fingerprint", { length: 64 }),
    byteSize: integer("byte_size"),
    idempotencyKey: text("idempotency_key"),
    idempotencyActorUserId: uuid("idempotency_actor_user_id"),
    idempotencyPayloadHash: char("idempotency_payload_hash", { length: 64 }),
    idempotencyResponse: jsonb("idempotency_response"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    processedAt: timestamp("processed_at", { withTimezone: true }),
  },
  (table) => [
    unique("import_records_org_id_uq").on(table.organizationId, table.id),
    // Guarantees the uploader belongs to the same organization
    foreignKey({
      columns: [table.organizationId, table.uploadedByUserId],
      foreignColumns: [
        organizationMemberships.organizationId,
        organizationMemberships.userId,
      ],
      name: "import_records_org_uploader_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.organizationId, table.idempotencyActorUserId],
      foreignColumns: [
        organizationMemberships.organizationId,
        organizationMemberships.userId,
      ],
      name: "import_records_org_idemp_actor_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.organizationId, table.courierId],
      foreignColumns: [couriers.organizationId, couriers.id],
      name: "import_records_org_courier_fk",
    }).onDelete("restrict"),
    // Prevents duplicate active/processed imports of the same file while permitting retry of FAILED uploads
    uniqueIndex("import_records_dedupe_uidx")
      .on(table.organizationId, table.importType, table.fileSha256)
      .where(sql`${table.status} IN ('PENDING', 'PROCESSED')`),
    uniqueIndex("import_records_org_type_idemp_uidx")
      .on(table.organizationId, table.importType, table.idempotencyKey)
      .where(sql`${table.idempotencyKey} IS NOT NULL`),
    index("import_records_org_created_idx").on(
      table.organizationId,
      table.createdAt,
    ),
    index("import_records_org_courier_created_idx").on(
      table.organizationId,
      table.courierId,
      table.createdAt,
    ),
    check(
      "import_records_type_chk",
      sql`${table.importType} IN ('ORDERS', 'SHIPMENTS', 'SETTLEMENT_STATEMENT')`,
    ),
    check(
      "import_records_status_chk",
      sql`${table.status} IN ('PENDING', 'PROCESSED', 'FAILED', 'SUPERSEDED')`,
    ),
    check(
      "import_records_sha256_format_chk",
      sql`${table.fileSha256} ~ '^[a-f0-9]{64}$'`,
    ),
    check("import_records_row_count_chk", sql`${table.rowCount} >= 0`),
    check(
      "import_records_filename_length_chk",
      sql`length(trim(${table.originalFilename})) >= 1`,
    ),
    check(
      "import_records_adapter_id_len_chk",
      sql`${table.adapterId} IS NULL OR length(trim(${table.adapterId})) BETWEEN 1 AND 64`,
    ),
    check(
      "import_records_adapter_version_len_chk",
      sql`${table.adapterVersion} IS NULL OR length(trim(${table.adapterVersion})) BETWEEN 1 AND 32`,
    ),
    check(
      "import_records_preview_fp_fmt_chk",
      sql`${table.previewFingerprint} IS NULL OR ${table.previewFingerprint} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      "import_records_byte_size_non_neg_chk",
      sql`${table.byteSize} IS NULL OR ${table.byteSize} >= 0`,
    ),
    check(
      "import_records_idemp_key_fmt_chk",
      sql`${table.idempotencyKey} IS NULL OR (length(trim(${table.idempotencyKey})) BETWEEN 8 AND 128 AND ${table.idempotencyKey} ~ '^[A-Za-z0-9._:-]+$')`,
    ),
    check(
      "import_records_idemp_triple_chk",
      sql`(${table.idempotencyKey} IS NULL AND ${table.idempotencyActorUserId} IS NULL AND ${table.idempotencyPayloadHash} IS NULL) OR (${table.idempotencyKey} IS NOT NULL AND ${table.idempotencyActorUserId} IS NOT NULL AND ${table.idempotencyPayloadHash} ~ '^[a-f0-9]{64}$')`,
    ),
  ],
);

// ---------------------------------------------------------------------------
// 6. orders
// ---------------------------------------------------------------------------
export const orders = pgTable(
  "orders",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    importRecordId: uuid("import_record_id"),
    externalOrderRef: text("external_order_ref").notNull(),
    orderDate: date("order_date", { mode: "string" }).notNull(),
    currencyCode: char("currency_code", { length: 3 }).notNull().default("BDT"),
    expectedCodPoisha: bigint("expected_cod_poisha", { mode: "bigint" }).notNull(),
    orderStatus: text("order_status").notNull().default("OPEN"),
    customerName: text("customer_name"),
    customerPhone: text("customer_phone"),
    notes: text("notes").notNull().default(""),
    rowVersion: integer("row_version").notNull().default(1),
    idempotencyKey: text("idempotency_key"),
    idempotencyPayloadHash: text("idempotency_payload_hash"),
    idempotencyResponse: jsonb("idempotency_response"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("orders_org_id_uq").on(table.organizationId, table.id),
    unique("orders_org_external_ref_uq").on(
      table.organizationId,
      table.externalOrderRef,
    ),
    uniqueIndex("orders_org_external_ref_lower_uidx").on(
      table.organizationId,
      sql`lower(trim(${table.externalOrderRef}))`,
    ),
    uniqueIndex("orders_org_idemp_uidx")
      .on(table.organizationId, table.idempotencyKey)
      .where(sql`${table.idempotencyKey} IS NOT NULL`),
    foreignKey({
      columns: [table.organizationId, table.importRecordId],
      foreignColumns: [importRecords.organizationId, importRecords.id],
      name: "orders_org_import_record_fk",
    }).onDelete("restrict"),
    index("orders_org_order_date_idx").on(table.organizationId, table.orderDate),
    index("orders_org_status_date_idx").on(
      table.organizationId,
      table.orderStatus,
      table.orderDate,
    ),
    check("orders_currency_bdt_chk", sql`${table.currencyCode} = 'BDT'`),
    check("orders_expected_cod_non_neg_chk", sql`${table.expectedCodPoisha} >= 0`),
    check(
      "orders_status_chk",
      sql`${table.orderStatus} IN ('OPEN', 'FULFILLED', 'CANCELLED')`,
    ),
    check(
      "orders_external_ref_length_chk",
      sql`length(trim(${table.externalOrderRef})) >= 1`,
    ),
    check("orders_row_version_chk", sql`${table.rowVersion} >= 1`),
    check(
      "orders_customer_name_len_chk",
      sql`${table.customerName} IS NULL OR length(trim(${table.customerName})) BETWEEN 1 AND 120`,
    ),
    check(
      "orders_customer_phone_len_chk",
      sql`${table.customerPhone} IS NULL OR length(trim(${table.customerPhone})) BETWEEN 6 AND 32`,
    ),
    check("orders_notes_len_chk", sql`length(${table.notes}) <= 500`),
    check(
      "orders_idemp_key_len_chk",
      sql`${table.idempotencyKey} IS NULL OR length(trim(${table.idempotencyKey})) BETWEEN 8 AND 128`,
    ),
    check(
      "orders_idemp_pair_chk",
      sql`(${table.idempotencyKey} IS NULL AND ${table.idempotencyPayloadHash} IS NULL) OR (${table.idempotencyKey} IS NOT NULL AND length(${table.idempotencyPayloadHash}) = 64)`,
    ),
  ],
);

// ---------------------------------------------------------------------------
// 7. shipments
// ---------------------------------------------------------------------------
export const shipments = pgTable(
  "shipments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    orderId: uuid("order_id"),
    courierId: uuid("courier_id").notNull(),
    importRecordId: uuid("import_record_id"),
    consignmentId: text("consignment_id").notNull(),
    status: text("status").notNull(),
    dispatchDate: date("dispatch_date", { mode: "string" }).notNull(),
    statusDate: date("status_date", { mode: "string" }),
    routeZone: text("route_zone"),
    currencyCode: char("currency_code", { length: 3 }).notNull().default("BDT"),
    codCollectedPoisha: bigint("cod_collected_poisha", { mode: "bigint" })
      .notNull()
      .default(sql`0`),
    deliveryChargePoisha: bigint("delivery_charge_poisha", { mode: "bigint" })
      .notNull()
      .default(sql`0`),
    returnChargePoisha: bigint("return_charge_poisha", { mode: "bigint" })
      .notNull()
      .default(sql`0`),
    otherChargePoisha: bigint("other_charge_poisha", { mode: "bigint" })
      .notNull()
      .default(sql`0`),
    // Signed adjustment: positive for credit/refund to merchant, negative for extra fee/deduction
    adjustmentPoisha: bigint("adjustment_poisha", { mode: "bigint" })
      .notNull()
      .default(sql`0`),
    note: text("note").notNull().default(""),
    dataSource: text("data_source").notNull().default("MANUAL"),
    rowVersion: integer("row_version").notNull().default(1),
    idempotencyKey: text("idempotency_key"),
    idempotencyPayloadHash: text("idempotency_payload_hash"),
    idempotencyResponse: jsonb("idempotency_response"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("shipments_org_id_uq").on(table.organizationId, table.id),
    unique("shipments_org_courier_consignment_uq").on(
      table.organizationId,
      table.courierId,
      table.consignmentId,
    ),
    uniqueIndex("shipments_org_courier_consignment_lower_uidx").on(
      table.organizationId,
      table.courierId,
      sql`lower(trim(${table.consignmentId}))`,
    ),
    // MVP single-shipment-per-order guard preventing duplicate COD expectations
    uniqueIndex("shipments_org_order_single_uidx")
      .on(table.organizationId, table.orderId)
      .where(sql`${table.orderId} IS NOT NULL`),
    uniqueIndex("shipments_org_idemp_uidx")
      .on(table.organizationId, table.idempotencyKey)
      .where(sql`${table.idempotencyKey} IS NOT NULL`),
    foreignKey({
      columns: [table.organizationId, table.orderId],
      foreignColumns: [orders.organizationId, orders.id],
      name: "shipments_org_order_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.organizationId, table.courierId],
      foreignColumns: [couriers.organizationId, couriers.id],
      name: "shipments_org_courier_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.organizationId, table.importRecordId],
      foreignColumns: [importRecords.organizationId, importRecords.id],
      name: "shipments_org_import_record_fk",
    }).onDelete("restrict"),
    index("shipments_org_status_dispatch_idx").on(
      table.organizationId,
      table.status,
      table.dispatchDate,
    ),
    index("shipments_org_order_idx").on(table.organizationId, table.orderId),
    check("shipments_currency_bdt_chk", sql`${table.currencyCode} = 'BDT'`),
    check(
      "shipments_status_chk",
      sql`${table.status} IN ('DISPATCHED', 'DELIVERED', 'PARTIAL_DELIVERED', 'RETURNED', 'CANCELLED')`,
    ),
    check(
      "shipments_cod_non_neg_chk",
      sql`${table.codCollectedPoisha} >= 0`,
    ),
    check(
      "shipments_delivery_charge_non_neg_chk",
      sql`${table.deliveryChargePoisha} >= 0`,
    ),
    check(
      "shipments_return_charge_non_neg_chk",
      sql`${table.returnChargePoisha} >= 0`,
    ),
    check(
      "shipments_other_charge_non_neg_chk",
      sql`${table.otherChargePoisha} >= 0`,
    ),
    check(
      "shipments_status_date_order_chk",
      sql`${table.statusDate} IS NULL OR ${table.statusDate} >= ${table.dispatchDate}`,
    ),
    check(
      "shipments_consignment_length_chk",
      sql`length(trim(${table.consignmentId})) >= 1`,
    ),
    check(
      "shipments_consignment_max_len_chk",
      sql`length(trim(${table.consignmentId})) <= 80`,
    ),
    check("shipments_note_len_chk", sql`length(${table.note}) <= 500`),
    check(
      "shipments_data_source_chk",
      sql`${table.dataSource} IN ('MANUAL', 'CSV_IMPORT')`,
    ),
    check("shipments_row_version_chk", sql`${table.rowVersion} >= 1`),
    check(
      "shipments_idemp_key_len_chk",
      sql`${table.idempotencyKey} IS NULL OR length(trim(${table.idempotencyKey})) BETWEEN 8 AND 128`,
    ),
    check(
      "shipments_idemp_pair_chk",
      sql`(${table.idempotencyKey} IS NULL AND ${table.idempotencyPayloadHash} IS NULL) OR (${table.idempotencyKey} IS NOT NULL AND length(${table.idempotencyPayloadHash}) = 64)`,
    ),
  ],
);

// ---------------------------------------------------------------------------
// 8. settlement_batches
// ---------------------------------------------------------------------------
export const settlementBatches = pgTable(
  "settlement_batches",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    courierId: uuid("courier_id").notNull(),
    importRecordId: uuid("import_record_id"),
    externalBatchRef: text("external_batch_ref").notNull(),
    periodStart: date("period_start", { mode: "string" }).notNull(),
    periodEnd: date("period_end", { mode: "string" }).notNull(),
    statementDate: date("statement_date", { mode: "string" }).notNull(),
    currencyCode: char("currency_code", { length: 3 }).notNull().default("BDT"),
    // Signed BIGINT: net courier-reported settlement may be negative if return charges exceed COD
    courierReportedSettlementPoisha: bigint(
      "courier_reported_settlement_poisha",
      { mode: "bigint" },
    ).notNull(),
    status: text("status").notNull().default("OPEN"),
    rowVersion: integer("row_version").notNull().default(1),
    notes: text("notes").notNull().default(""),
    provenanceClass: text("provenance_class")
      .notNull()
      .default("LEGACY_UNCLASSIFIED"),
    eligibleForRealSettlement: boolean("eligible_for_real_settlement")
      .notNull()
      .default(false),
    sourceReconciliationRunId: uuid("source_reconciliation_run_id"),
    createdByUserId: uuid("created_by_user_id"),
    itemCount: integer("item_count"),
    expectedSettlementPoisha: bigint("expected_settlement_poisha", {
      mode: "bigint",
    }),
    signedVariancePoisha: bigint("signed_variance_poisha", {
      mode: "bigint",
    }),
    idempotencyKey: text("idempotency_key"),
    idempotencyActorUserId: uuid("idempotency_actor_user_id"),
    idempotencyPayloadHash: char("idempotency_payload_hash", { length: 64 }),
    idempotencyResponse: jsonb("idempotency_response"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("settlement_batches_org_id_uq").on(table.organizationId, table.id),
    unique("settlement_batches_org_courier_ref_uq").on(
      table.organizationId,
      table.courierId,
      table.externalBatchRef,
    ),
    foreignKey({
      columns: [table.organizationId, table.courierId],
      foreignColumns: [couriers.organizationId, couriers.id],
      name: "settlement_batches_org_courier_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.organizationId, table.importRecordId],
      foreignColumns: [importRecords.organizationId, importRecords.id],
      name: "settlement_batches_org_import_record_fk",
    }).onDelete("restrict"),
    index("settlement_batches_org_statement_date_idx").on(
      table.organizationId,
      table.statementDate,
    ),
    index("settlement_batches_org_status_idx").on(
      table.organizationId,
      table.status,
    ),
    check(
      "settlement_batches_currency_bdt_chk",
      sql`${table.currencyCode} = 'BDT'`,
    ),
    check(
      "settlement_batches_period_order_chk",
      sql`${table.periodEnd} >= ${table.periodStart}`,
    ),
    check(
      "settlement_batches_status_chk",
      sql`${table.status} IN ('OPEN', 'PARTIALLY_CONFIRMED', 'CONFIRMED', 'DISPUTED', 'CLOSED')`,
    ),
    check("settlement_batches_row_version_chk", sql`${table.rowVersion} >= 1`),
    check(
      "settlement_batches_external_ref_length_chk",
      sql`length(trim(${table.externalBatchRef})) >= 1`,
    ),
  ],
);

// ---------------------------------------------------------------------------
// 9. settlement_items
// ---------------------------------------------------------------------------
export const settlementItems = pgTable(
  "settlement_items",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    settlementBatchId: uuid("settlement_batch_id").notNull(),
    shipmentId: uuid("shipment_id").notNull(),
    // Immutable calculation input snapshot at settlement ingestion time
    expectedCodPoisha: bigint("expected_cod_poisha", {
      mode: "bigint",
    }).notNull(),
    expectedDeliveryChargePoisha: bigint("expected_delivery_charge_poisha", {
      mode: "bigint",
    })
      .notNull()
      .default(sql`0`),
    expectedReturnChargePoisha: bigint("expected_return_charge_poisha", {
      mode: "bigint",
    })
      .notNull()
      .default(sql`0`),
    expectedOtherChargePoisha: bigint("expected_other_charge_poisha", {
      mode: "bigint",
    })
      .notNull()
      .default(sql`0`),
    // Signed adjustment snapshot: positive credit or negative fee/deduction
    expectedAdjustmentPoisha: bigint("expected_adjustment_poisha", {
      mode: "bigint",
    })
      .notNull()
      .default(sql`0`),
    // Nullable signed BIGINT: only populated when courier provides itemized line net; never invented
    courierReportedNetPoisha: bigint("courier_reported_net_poisha", {
      mode: "bigint",
    }),
    provenanceClass: text("provenance_class")
      .notNull()
      .default("LEGACY_UNCLASSIFIED"),
    courierId: uuid("courier_id"),
    businessEventKey: char("business_event_key", { length: 64 }),
    reconciliationResultRowId: uuid("reconciliation_result_row_id"),
    importSourceRowId: uuid("import_source_row_id"),
    expectedNetPoisha: bigint("expected_net_poisha", { mode: "bigint" }),
    signedVariancePoisha: bigint("signed_variance_poisha", { mode: "bigint" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("settlement_items_org_id_uq").on(table.organizationId, table.id),
    unique("settlement_items_org_batch_shipment_uq").on(
      table.organizationId,
      table.settlementBatchId,
      table.shipmentId,
    ),
    foreignKey({
      columns: [table.organizationId, table.settlementBatchId],
      foreignColumns: [settlementBatches.organizationId, settlementBatches.id],
      name: "settlement_items_org_batch_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.organizationId, table.shipmentId],
      foreignColumns: [shipments.organizationId, shipments.id],
      name: "settlement_items_org_shipment_fk",
    }).onDelete("restrict"),
    index("settlement_items_org_batch_idx").on(
      table.organizationId,
      table.settlementBatchId,
    ),
    index("settlement_items_org_shipment_idx").on(
      table.organizationId,
      table.shipmentId,
    ),
    check(
      "settlement_items_expected_cod_non_neg_chk",
      sql`${table.expectedCodPoisha} >= 0`,
    ),
    check(
      "settlement_items_expected_delivery_non_neg_chk",
      sql`${table.expectedDeliveryChargePoisha} >= 0`,
    ),
    check(
      "settlement_items_expected_return_non_neg_chk",
      sql`${table.expectedReturnChargePoisha} >= 0`,
    ),
    check(
      "settlement_items_expected_other_non_neg_chk",
      sql`${table.expectedOtherChargePoisha} >= 0`,
    ),
  ],
);

// ---------------------------------------------------------------------------
// 10. receipts
// ---------------------------------------------------------------------------
export const receipts = pgTable(
  "receipts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    courierId: uuid("courier_id").notNull(),
    recordedByUserId: uuid("recorded_by_user_id").notNull(),
    reference: text("reference").notNull(),
    receivedDate: date("received_date", { mode: "string" }).notNull(),
    currencyCode: char("currency_code", { length: 3 }).notNull().default("BDT"),
    // Cash deposits received by merchant are strictly positive; reversals use status = 'REVERSED'
    amountPoisha: bigint("amount_poisha", { mode: "bigint" }).notNull(),
    paymentChannel: text("payment_channel").notNull(),
    status: text("status").notNull().default("RECORDED"),
    rowVersion: integer("row_version").notNull().default(1),
    note: text("note").notNull().default(""),
    provenanceClass: text("provenance_class")
      .notNull()
      .default("LEGACY_UNCLASSIFIED"),
    eligibleForRealAllocation: boolean("eligible_for_real_allocation")
      .notNull()
      .default(false),
    transactionRef: text("transaction_ref"),
    idempotencyKey: text("idempotency_key"),
    idempotencyActorUserId: uuid("idempotency_actor_user_id"),
    idempotencyPayloadHash: char("idempotency_payload_hash", { length: 64 }),
    idempotencyResponse: jsonb("idempotency_response"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    reversedAt: timestamp("reversed_at", { withTimezone: true }),
  },
  (table) => [
    unique("receipts_org_id_uq").on(table.organizationId, table.id),
    foreignKey({
      columns: [table.organizationId, table.courierId],
      foreignColumns: [couriers.organizationId, couriers.id],
      name: "receipts_org_courier_fk",
    }).onDelete("restrict"),
    // Guarantees the recorder belongs to the same organization
    foreignKey({
      columns: [table.organizationId, table.recordedByUserId],
      foreignColumns: [
        organizationMemberships.organizationId,
        organizationMemberships.userId,
      ],
      name: "receipts_org_recorder_fk",
    }).onDelete("restrict"),
    // Case-insensitive, whitespace-trimmed uniqueness on active recorded receipts
    uniqueIndex("receipts_org_ref_active_uidx")
      .on(table.organizationId, sql`lower(trim(${table.reference}))`)
      .where(sql`${table.status} = 'RECORDED'`),
    index("receipts_org_received_date_idx").on(
      table.organizationId,
      table.receivedDate,
    ),
    check("receipts_currency_bdt_chk", sql`${table.currencyCode} = 'BDT'`),
    check("receipts_amount_positive_chk", sql`${table.amountPoisha} > 0`),
    check("receipts_row_version_chk", sql`${table.rowVersion} >= 1`),
    check(
      "receipts_reference_length_chk",
      sql`length(trim(${table.reference})) BETWEEN 3 AND 80`,
    ),
    check(
      "receipts_channel_chk",
      sql`${table.paymentChannel} IN ('BANK_TRANSFER', 'MFS', 'CASH', 'OTHER')`,
    ),
    check(
      "receipts_status_chk",
      sql`${table.status} IN ('RECORDED', 'REVERSED')`,
    ),
    check(
      "receipts_reversed_at_chk",
      sql`(${table.status} = 'REVERSED' AND ${table.reversedAt} IS NOT NULL) OR (${table.status} = 'RECORDED' AND ${table.reversedAt} IS NULL)`,
    ),
  ],
);

// ---------------------------------------------------------------------------
// 11. receipt_allocations
// ---------------------------------------------------------------------------
export const receiptAllocations = pgTable(
  "receipt_allocations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    receiptId: uuid("receipt_id").notNull(),
    settlementBatchId: uuid("settlement_batch_id").notNull(),
    allocatedPoisha: bigint("allocated_poisha", { mode: "bigint" }).notNull(),
    allocatedByUserId: uuid("allocated_by_user_id").notNull(),
    status: text("status").notNull().default("ACTIVE"),
    provenanceClass: text("provenance_class")
      .notNull()
      .default("LEGACY_UNCLASSIFIED"),
    idempotencyKey: text("idempotency_key"),
    idempotencyPayloadHash: text("idempotency_payload_hash"),
    idempotencyResponse: jsonb("idempotency_response"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    reversedAt: timestamp("reversed_at", { withTimezone: true }),
  },
  (table) => [
    foreignKey({
      columns: [table.organizationId, table.receiptId],
      foreignColumns: [receipts.organizationId, receipts.id],
      name: "receipt_allocations_org_receipt_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.organizationId, table.settlementBatchId],
      foreignColumns: [settlementBatches.organizationId, settlementBatches.id],
      name: "receipt_allocations_org_batch_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.organizationId, table.allocatedByUserId],
      foreignColumns: [
        organizationMemberships.organizationId,
        organizationMemberships.userId,
      ],
      name: "receipt_allocations_org_allocator_fk",
    }).onDelete("restrict"),
    // Prevents duplicate active allocation of the same receipt to the same settlement batch
    uniqueIndex("receipt_allocations_active_pair_uidx")
      .on(table.organizationId, table.receiptId, table.settlementBatchId)
      .where(sql`${table.status} = 'ACTIVE'`),
    // Durable per-organization idempotency key uniqueness
    uniqueIndex("receipt_allocations_org_idemp_uidx")
      .on(table.organizationId, table.idempotencyKey)
      .where(sql`${table.idempotencyKey} IS NOT NULL`),
    index("receipt_allocations_org_batch_active_idx")
      .on(table.organizationId, table.settlementBatchId)
      .where(sql`${table.status} = 'ACTIVE'`),
    index("receipt_allocations_org_receipt_active_idx")
      .on(table.organizationId, table.receiptId)
      .where(sql`${table.status} = 'ACTIVE'`),
    check(
      "receipt_allocations_amount_positive_chk",
      sql`${table.allocatedPoisha} > 0`,
    ),
    check(
      "receipt_allocations_status_chk",
      sql`${table.status} IN ('ACTIVE', 'REVERSED')`,
    ),
    check(
      "receipt_allocations_reversed_at_chk",
      sql`(${table.status} = 'REVERSED' AND ${table.reversedAt} IS NOT NULL) OR (${table.status} = 'ACTIVE' AND ${table.reversedAt} IS NULL)`,
    ),
    check(
      "receipt_allocations_idemp_key_len_chk",
      sql`${table.idempotencyKey} IS NULL OR length(trim(${table.idempotencyKey})) BETWEEN 8 AND 128`,
    ),
    check(
      "receipt_allocations_idemp_pair_chk",
      sql`(${table.idempotencyKey} IS NULL AND ${table.idempotencyPayloadHash} IS NULL) OR (${table.idempotencyKey} IS NOT NULL AND length(${table.idempotencyPayloadHash}) = 64)`,
    ),
  ],
);

// ---------------------------------------------------------------------------
// 12. audit_logs (Append-Only — UPDATE & DELETE blocked via trigger & grants)
// ---------------------------------------------------------------------------
export const auditLogs = pgTable(
  "audit_logs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    actorUserId: uuid("actor_user_id").references(() => users.id, {
      onDelete: "restrict",
    }),
    action: text("action").notNull(),
    entityType: text("entity_type").notNull(),
    entityId: uuid("entity_id"),
    requestId: text("request_id"),
    beforeState: jsonb("before_state"),
    afterState: jsonb("after_state"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("audit_logs_org_created_idx").on(table.organizationId, table.createdAt),
    index("audit_logs_org_entity_idx").on(
      table.organizationId,
      table.entityType,
      table.entityId,
    ),
    check("audit_logs_action_length_chk", sql`length(trim(${table.action})) >= 2`),
    check(
      "audit_logs_entity_type_length_chk",
      sql`length(trim(${table.entityType})) >= 2`,
    ),
  ],
);

// ---------------------------------------------------------------------------
// 13. organization_invitations (Single-Use Hashed-Token Invitations, FORCE RLS)
// ---------------------------------------------------------------------------
export const organizationInvitations = pgTable(
  "organization_invitations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    invitedEmail: text("invited_email").notNull(),
    role: text("role").notNull(),
    invitedByUserId: uuid("invited_by_user_id").notNull(),
    tokenHash: text("token_hash").notNull(),
    status: text("status").notNull().default("PENDING"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    acceptedByUserId: uuid("accepted_by_user_id").references(() => users.id, {
      onDelete: "restrict",
    }),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    revokedByUserId: uuid("revoked_by_user_id").references(() => users.id, {
      onDelete: "restrict",
    }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    foreignKey({
      columns: [table.organizationId, table.invitedByUserId],
      foreignColumns: [
        organizationMemberships.organizationId,
        organizationMemberships.userId,
      ],
      name: "organization_invitations_org_inviter_fk",
    }).onDelete("restrict"),
    unique("organization_invitations_token_hash_uq").on(table.tokenHash),
    uniqueIndex("organization_invitations_org_email_pending_uidx")
      .on(table.organizationId, sql`lower(${table.invitedEmail})`)
      .where(sql`${table.status} = 'PENDING'`),
    index("organization_invitations_org_status_idx").on(
      table.organizationId,
      table.status,
      table.createdAt,
    ),
    check(
      "organization_invitations_role_non_owner_chk",
      sql`${table.role} IN ('ADMIN', 'FINANCE', 'OPERATIONS', 'VIEWER')`,
    ),
    check(
      "organization_invitations_status_chk",
      sql`${table.status} IN ('PENDING', 'ACCEPTED', 'REVOKED', 'EXPIRED')`,
    ),
    check(
      "organization_invitations_email_length_chk",
      sql`length(trim(${table.invitedEmail})) > 3`,
    ),
    check(
      "organization_invitations_token_hash_len_chk",
      sql`length(${table.tokenHash}) = 64`,
    ),
    check(
      "organization_invitations_accepted_chk",
      sql`(${table.status} = 'ACCEPTED' AND ${table.acceptedAt} IS NOT NULL AND ${table.acceptedByUserId} IS NOT NULL) OR (${table.status} <> 'ACCEPTED' AND ${table.acceptedAt} IS NULL AND ${table.acceptedByUserId} IS NULL)`,
    ),
    check(
      "organization_invitations_revoked_chk",
      sql`(${table.status} = 'REVOKED' AND ${table.revokedAt} IS NOT NULL) OR (${table.status} <> 'REVOKED' AND ${table.revokedAt} IS NULL)`,
    ),
  ],
);

// ---------------------------------------------------------------------------
// 14. import_source_rows (immutable courier-reported CSV source evidence)
// ---------------------------------------------------------------------------
export const importSourceRows = pgTable(
  "import_source_rows",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    importRecordId: uuid("import_record_id").notNull(),
    courierId: uuid("courier_id").notNull(),
    matchedShipmentId: uuid("matched_shipment_id").notNull(),
    importedByUserId: uuid("imported_by_user_id").notNull(),
    adapterId: text("adapter_id").notNull(),
    adapterVersion: text("adapter_version").notNull(),
    sourceRowNumber: integer("source_row_number").notNull(),
    statementRef: text("statement_ref").notNull(),
    consignmentRef: text("consignment_ref").notNull(),
    merchantAccountRef: text("merchant_account_ref"),
    reportedStatus: text("reported_status").notNull(),
    statusDate: date("status_date", { mode: "string" }).notNull(),
    settlementDate: date("settlement_date", { mode: "string" }).notNull(),
    periodStart: date("period_start", { mode: "string" }),
    periodEnd: date("period_end", { mode: "string" }),
    currencyCode: char("currency_code", { length: 3 }).notNull().default("BDT"),
    courierReportedGrossCodPoisha: bigint("courier_reported_gross_cod_poisha", {
      mode: "bigint",
    }).notNull(),
    courierReportedDeliveryFeePoisha: bigint(
      "courier_reported_delivery_fee_poisha",
      { mode: "bigint" },
    ).notNull(),
    courierReportedReturnFeePoisha: bigint(
      "courier_reported_return_fee_poisha",
      { mode: "bigint" },
    ).notNull(),
    courierReportedOtherFeePoisha: bigint("courier_reported_other_fee_poisha", {
      mode: "bigint",
    }),
    courierReportedAdjustmentPoisha: bigint(
      "courier_reported_adjustment_poisha",
      { mode: "bigint" },
    ),
    courierReportedNetSettlementPoisha: bigint(
      "courier_reported_net_settlement_poisha",
      { mode: "bigint" },
    ).notNull(),
    businessEventKey: char("business_event_key", { length: 64 }).notNull(),
    normalizedPayloadHash: char("normalized_payload_hash", {
      length: 64,
    }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("import_source_rows_org_id_uq").on(table.organizationId, table.id),
    unique("import_source_rows_org_import_rownum_uq").on(
      table.organizationId,
      table.importRecordId,
      table.sourceRowNumber,
    ),
    unique("import_source_rows_org_import_shipment_uq").on(
      table.organizationId,
      table.importRecordId,
      table.matchedShipmentId,
    ),
    unique("import_source_rows_org_courier_event_uq").on(
      table.organizationId,
      table.courierId,
      table.businessEventKey,
    ),
    foreignKey({
      columns: [table.organizationId, table.importRecordId],
      foreignColumns: [importRecords.organizationId, importRecords.id],
      name: "import_source_rows_org_import_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.organizationId, table.courierId],
      foreignColumns: [couriers.organizationId, couriers.id],
      name: "import_source_rows_org_courier_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.organizationId, table.matchedShipmentId],
      foreignColumns: [shipments.organizationId, shipments.id],
      name: "import_source_rows_org_shipment_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [table.organizationId, table.importedByUserId],
      foreignColumns: [
        organizationMemberships.organizationId,
        organizationMemberships.userId,
      ],
      name: "import_source_rows_org_importer_fk",
    }).onDelete("restrict"),
    index("import_source_rows_org_import_row_idx").on(
      table.organizationId,
      table.importRecordId,
      table.sourceRowNumber,
    ),
    index("import_source_rows_org_courier_shipment_idx").on(
      table.organizationId,
      table.courierId,
      table.matchedShipmentId,
    ),
    index("import_source_rows_org_courier_consignment_lower_idx").on(
      table.organizationId,
      table.courierId,
      sql`lower(trim(${table.consignmentRef}))`,
    ),
    index("import_source_rows_org_created_idx").on(
      table.organizationId,
      table.createdAt,
    ),
    check(
      "import_source_rows_adapter_id_len_chk",
      sql`length(trim(${table.adapterId})) BETWEEN 1 AND 64`,
    ),
    check(
      "import_source_rows_adapter_ver_len_chk",
      sql`length(trim(${table.adapterVersion})) BETWEEN 1 AND 32`,
    ),
    check("import_source_rows_rownum_chk", sql`${table.sourceRowNumber} >= 2`),
    check(
      "import_source_rows_statement_len_chk",
      sql`length(trim(${table.statementRef})) BETWEEN 1 AND 80`,
    ),
    check(
      "import_source_rows_consignment_len_chk",
      sql`length(trim(${table.consignmentRef})) BETWEEN 1 AND 80`,
    ),
    check(
      "import_source_rows_merchant_ref_len_chk",
      sql`${table.merchantAccountRef} IS NULL OR length(trim(${table.merchantAccountRef})) BETWEEN 1 AND 80`,
    ),
    check(
      "import_source_rows_status_chk",
      sql`${table.reportedStatus} IN ('DISPATCHED', 'DELIVERED', 'PARTIAL_DELIVERED', 'RETURNED', 'CANCELLED')`,
    ),
    check(
      "import_source_rows_period_order_chk",
      sql`${table.periodStart} IS NULL OR ${table.periodEnd} IS NULL OR ${table.periodEnd} >= ${table.periodStart}`,
    ),
    check(
      "import_source_rows_currency_bdt_chk",
      sql`${table.currencyCode} = 'BDT'`,
    ),
    check(
      "import_source_rows_gross_non_neg_chk",
      sql`${table.courierReportedGrossCodPoisha} >= 0`,
    ),
    check(
      "import_source_rows_delivery_non_neg_chk",
      sql`${table.courierReportedDeliveryFeePoisha} >= 0`,
    ),
    check(
      "import_source_rows_return_non_neg_chk",
      sql`${table.courierReportedReturnFeePoisha} >= 0`,
    ),
    check(
      "import_source_rows_other_non_neg_chk",
      sql`${table.courierReportedOtherFeePoisha} IS NULL OR ${table.courierReportedOtherFeePoisha} >= 0`,
    ),
    check(
      "import_source_rows_event_key_fmt_chk",
      sql`${table.businessEventKey} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      "import_source_rows_payload_hash_fmt_chk",
      sql`${table.normalizedPayloadHash} ~ '^[a-f0-9]{64}$'`,
    ),
  ],
);

// ---------------------------------------------------------------------------
// 15. reconciliation_runs (Persistent Reconciliation Snapshots, FORCE RLS)
// ---------------------------------------------------------------------------
export const reconciliationRuns = pgTable(
  "reconciliation_runs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    importRecordId: uuid("import_record_id").notNull(),
    courierId: uuid("courier_id").notNull(),
    createdByUserId: uuid("created_by_user_id").notNull(),
    runNumber: integer("run_number").notNull(),
    status: text("status").notNull().default("ACTIVE"),
    supersededByRunId: uuid("superseded_by_run_id"),
    supersededAt: timestamp("superseded_at", { withTimezone: true }),
    isSyntheticTest: boolean("is_synthetic_test").notNull().default(true),
    eligibleForRealSettlement: boolean("eligible_for_real_settlement")
      .notNull()
      .default(false),
    adapterId: text("adapter_id").notNull(),
    adapterVersion: text("adapter_version").notNull(),
    ruleProviderId: text("rule_provider_id").notNull(),
    ruleVersion: text("rule_version").notNull(),
    courierRowVersion: integer("courier_row_version").notNull(),
    inputFingerprint: char("input_fingerprint", { length: 64 }).notNull(),
    currencyCode: char("currency_code", { length: 3 }).notNull().default("BDT"),
    totalSourceRows: integer("total_source_rows").notNull(),
    uniqueBusinessEventRows: integer("unique_business_event_rows").notNull(),
    duplicateSkippedCount: integer("duplicate_skipped_count").notNull(),
    matchedAmountCount: integer("matched_amount_count").notNull(),
    positiveVarianceCount: integer("positive_variance_count").notNull(),
    negativeVarianceCount: integer("negative_variance_count").notNull(),
    expectedUnavailableCount: integer("expected_unavailable_count").notNull(),
    reportedUnavailableCount: integer("reported_unavailable_count").notNull(),
    reviewRequiredCount: integer("review_required_count").notNull(),
    missingInputCount: integer("missing_input_count").notNull(),
    reconciledRowsCount: integer("reconciled_rows_count").notNull(),
    discrepancyCaseCount: integer("discrepancy_case_count").notNull(),
    isComplete: boolean("is_complete").notNull(),
    completeExpectedNetPoisha: bigint("complete_expected_net_poisha", {
      mode: "bigint",
    }),
    completeReportedNetPoisha: bigint("complete_reported_net_poisha", {
      mode: "bigint",
    }),
    completeSignedVariancePoisha: bigint("complete_signed_variance_poisha", {
      mode: "bigint",
    }),
    partialIncludedRowsCount: integer("partial_included_rows_count").notNull(),
    partialExcludedRowsCount: integer("partial_excluded_rows_count").notNull(),
    partialExpectedNetPoisha: bigint("partial_expected_net_poisha", {
      mode: "bigint",
    }),
    partialReportedNetPoisha: bigint("partial_reported_net_poisha", {
      mode: "bigint",
    }),
    partialSignedVariancePoisha: bigint("partial_signed_variance_poisha", {
      mode: "bigint",
    }),
    idempotencyKey: text("idempotency_key").notNull(),
    idempotencyActorUserId: uuid("idempotency_actor_user_id").notNull(),
    idempotencyPayloadHash: char("idempotency_payload_hash", {
      length: 64,
    }).notNull(),
    idempotencyResponse: jsonb("idempotency_response").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("reconciliation_runs_org_id_uq").on(table.organizationId, table.id),
    unique("reconciliation_runs_org_import_run_num_uq").on(
      table.organizationId,
      table.importRecordId,
      table.runNumber,
    ),
    unique("reconciliation_runs_org_import_fingerprint_uq").on(
      table.organizationId,
      table.importRecordId,
      table.inputFingerprint,
    ),
    unique("reconciliation_runs_org_idemp_uq").on(
      table.organizationId,
      table.idempotencyKey,
    ),
    uniqueIndex("reconciliation_runs_one_active_per_import_uidx")
      .on(table.organizationId, table.importRecordId)
      .where(sql`${table.status} = 'ACTIVE'`),
  ],
);

// ---------------------------------------------------------------------------
// 16. reconciliation_result_rows (Immutable Evidence Rows, FORCE RLS)
// ---------------------------------------------------------------------------
export const reconciliationResultRows = pgTable(
  "reconciliation_result_rows",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    reconciliationRunId: uuid("reconciliation_run_id").notNull(),
    importRecordId: uuid("import_record_id").notNull(),
    importSourceRowId: uuid("import_source_row_id").notNull(),
    matchedShipmentId: uuid("matched_shipment_id"),
    merchantOrderId: uuid("merchant_order_id"),
    matchedShipmentRowVersion: integer("matched_shipment_row_version"),
    merchantOrderRowVersion: integer("merchant_order_row_version"),
    sourceRowNumber: integer("source_row_number").notNull(),
    businessEventKey: char("business_event_key", { length: 64 }).notNull(),
    statementRef: text("statement_ref").notNull(),
    consignmentRef: text("consignment_ref").notNull(),
    merchantShipmentStatus: text("merchant_shipment_status"),
    merchantDataSource: text("merchant_data_source"),
    merchantRouteZone: text("merchant_route_zone"),
    courierReportedStatus: text("courier_reported_status").notNull(),
    statusDate: date("status_date", { mode: "string" }).notNull(),
    settlementDate: date("settlement_date", { mode: "string" }).notNull(),
    currencyCode: char("currency_code", { length: 3 }).notNull().default("BDT"),
    expectedCodPoisha: bigint("expected_cod_poisha", { mode: "bigint" }),
    expectedDeliveryFeePoisha: bigint("expected_delivery_fee_poisha", {
      mode: "bigint",
    }),
    expectedReturnFeePoisha: bigint("expected_return_fee_poisha", {
      mode: "bigint",
    }),
    expectedOtherFeePoisha: bigint("expected_other_fee_poisha", {
      mode: "bigint",
    }),
    authorizedAdjustmentPoisha: bigint("authorized_adjustment_poisha", {
      mode: "bigint",
    }),
    expectedNetPoisha: bigint("expected_net_poisha", { mode: "bigint" }),
    courierReportedGrossCodPoisha: bigint("courier_reported_gross_cod_poisha", {
      mode: "bigint",
    }),
    courierReportedDeliveryFeePoisha: bigint(
      "courier_reported_delivery_fee_poisha",
      { mode: "bigint" },
    ),
    courierReportedReturnFeePoisha: bigint(
      "courier_reported_return_fee_poisha",
      { mode: "bigint" },
    ),
    courierReportedOtherFeePoisha: bigint(
      "courier_reported_other_fee_poisha",
      { mode: "bigint" },
    ),
    courierReportedAdjustmentPoisha: bigint(
      "courier_reported_adjustment_poisha",
      { mode: "bigint" },
    ),
    courierReportedNetSettlementPoisha: bigint(
      "courier_reported_net_settlement_poisha",
      { mode: "bigint" },
    ),
    signedVariancePoisha: bigint("signed_variance_poisha", { mode: "bigint" }),
    classification: text("classification").notNull(),
    reasonCode: text("reason_code").notNull(),
    explanation: text("explanation").notNull(),
    missingInputReasons: jsonb("missing_input_reasons").notNull(),
    provenanceNotes: jsonb("provenance_notes").notNull(),
    ruleProviderId: text("rule_provider_id").notNull(),
    ruleVersion: text("rule_version").notNull(),
    ruleCode: text("rule_code"),
    isSyntheticTest: boolean("is_synthetic_test").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("reconciliation_result_rows_org_id_uq").on(
      table.organizationId,
      table.id,
    ),
  ],
);

// ---------------------------------------------------------------------------
// 17. discrepancy_cases (Review Workflow Cases, FORCE RLS)
// ---------------------------------------------------------------------------
export const discrepancyCases = pgTable(
  "discrepancy_cases",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    reconciliationRunId: uuid("reconciliation_run_id").notNull(),
    reconciliationResultRowId: uuid("reconciliation_result_row_id").notNull(),
    importRecordId: uuid("import_record_id").notNull(),
    importSourceRowId: uuid("import_source_row_id").notNull(),
    courierId: uuid("courier_id").notNull(),
    matchedShipmentId: uuid("matched_shipment_id"),
    businessEventKey: char("business_event_key", { length: 64 }).notNull(),
    consignmentRef: text("consignment_ref").notNull(),
    statementRef: text("statement_ref").notNull(),
    classification: text("classification").notNull(),
    detectedReasonCategory: text("detected_reason_category").notNull(),
    reasonCategory: text("reason_category").notNull(),
    expectedNetPoisha: bigint("expected_net_poisha", { mode: "bigint" }),
    courierReportedNetPoisha: bigint("courier_reported_net_poisha", {
      mode: "bigint",
    }),
    signedVariancePoisha: bigint("signed_variance_poisha", { mode: "bigint" }),
    reviewStatus: text("review_status").notNull().default("OPEN"),
    latestNote: text("latest_note"),
    assignedReviewerUserId: uuid("assigned_reviewer_user_id"),
    reviewedByUserId: uuid("reviewed_by_user_id"),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    reopenedAt: timestamp("reopened_at", { withTimezone: true }),
    isSuperseded: boolean("is_superseded").notNull().default(false),
    supersededByCaseId: uuid("superseded_by_case_id"),
    supersededAt: timestamp("superseded_at", { withTimezone: true }),
    isSyntheticTest: boolean("is_synthetic_test").notNull().default(true),
    eligibleForRealSettlement: boolean("eligible_for_real_settlement")
      .notNull()
      .default(false),
    rowVersion: integer("row_version").notNull().default(1),
    createdByUserId: uuid("created_by_user_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("discrepancy_cases_org_id_uq").on(table.organizationId, table.id),
    uniqueIndex("discrepancy_cases_one_active_per_event_uidx")
      .on(table.organizationId, table.courierId, table.businessEventKey)
      .where(sql`${table.isSuperseded} = false`),
  ],
);

// ---------------------------------------------------------------------------
// 18. discrepancy_review_events (Append-Only Review Timeline, FORCE RLS)
// ---------------------------------------------------------------------------
export const discrepancyReviewEvents = pgTable(
  "discrepancy_review_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    discrepancyCaseId: uuid("discrepancy_case_id").notNull(),
    reconciliationRunId: uuid("reconciliation_run_id").notNull(),
    actorUserId: uuid("actor_user_id").notNull(),
    eventType: text("event_type").notNull(),
    fromStatus: text("from_status"),
    toStatus: text("to_status").notNull(),
    fromReasonCategory: text("from_reason_category"),
    toReasonCategory: text("to_reason_category").notNull(),
    note: text("note"),
    caseRowVersion: integer("case_row_version").notNull(),
    requestId: text("request_id"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique("discrepancy_review_events_org_id_uq").on(
      table.organizationId,
      table.id,
    ),
  ],
);
