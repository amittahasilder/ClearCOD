CREATE TABLE "audit_logs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"actor_user_id" uuid,
	"action" text NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" uuid,
	"request_id" text,
	"before_state" jsonb,
	"after_state" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "audit_logs_action_length_chk" CHECK (length(trim("audit_logs"."action")) >= 2),
	CONSTRAINT "audit_logs_entity_type_length_chk" CHECK (length(trim("audit_logs"."entity_type")) >= 2)
);
--> statement-breakpoint
CREATE TABLE "couriers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"code" text NOT NULL,
	"display_name" text NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "couriers_org_id_uq" UNIQUE("organization_id","id"),
	CONSTRAINT "couriers_code_length_chk" CHECK (length(trim("couriers"."code")) >= 2),
	CONSTRAINT "couriers_display_name_length_chk" CHECK (length(trim("couriers"."display_name")) >= 2)
);
--> statement-breakpoint
CREATE TABLE "import_records" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"uploaded_by_user_id" uuid NOT NULL,
	"courier_id" uuid,
	"import_type" text NOT NULL,
	"original_filename" text NOT NULL,
	"file_sha256" char(64) NOT NULL,
	"row_count" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'PENDING' NOT NULL,
	"error_summary" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp with time zone,
	CONSTRAINT "import_records_org_id_uq" UNIQUE("organization_id","id"),
	CONSTRAINT "import_records_type_chk" CHECK ("import_records"."import_type" IN ('ORDERS', 'SHIPMENTS', 'SETTLEMENT_STATEMENT')),
	CONSTRAINT "import_records_status_chk" CHECK ("import_records"."status" IN ('PENDING', 'PROCESSED', 'FAILED', 'SUPERSEDED')),
	CONSTRAINT "import_records_sha256_format_chk" CHECK ("import_records"."file_sha256" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "import_records_row_count_chk" CHECK ("import_records"."row_count" >= 0),
	CONSTRAINT "import_records_filename_length_chk" CHECK (length(trim("import_records"."original_filename")) >= 1)
);
--> statement-breakpoint
CREATE TABLE "orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"import_record_id" uuid,
	"external_order_ref" text NOT NULL,
	"order_date" date NOT NULL,
	"currency_code" char(3) DEFAULT 'BDT' NOT NULL,
	"expected_cod_poisha" bigint NOT NULL,
	"order_status" text DEFAULT 'OPEN' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "orders_org_id_uq" UNIQUE("organization_id","id"),
	CONSTRAINT "orders_org_external_ref_uq" UNIQUE("organization_id","external_order_ref"),
	CONSTRAINT "orders_currency_bdt_chk" CHECK ("orders"."currency_code" = 'BDT'),
	CONSTRAINT "orders_expected_cod_non_neg_chk" CHECK ("orders"."expected_cod_poisha" >= 0),
	CONSTRAINT "orders_status_chk" CHECK ("orders"."order_status" IN ('OPEN', 'FULFILLED', 'CANCELLED')),
	CONSTRAINT "orders_external_ref_length_chk" CHECK (length(trim("orders"."external_order_ref")) >= 1)
);
--> statement-breakpoint
CREATE TABLE "organization_memberships" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"role" text NOT NULL,
	"status" text DEFAULT 'ACTIVE' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "organization_memberships_org_user_uq" UNIQUE("organization_id","user_id"),
	CONSTRAINT "organization_memberships_role_chk" CHECK ("organization_memberships"."role" IN ('OWNER', 'ADMIN', 'FINANCE', 'OPERATIONS', 'VIEWER')),
	CONSTRAINT "organization_memberships_status_chk" CHECK ("organization_memberships"."status" IN ('ACTIVE', 'INVITED', 'SUSPENDED'))
);
--> statement-breakpoint
CREATE TABLE "organizations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"currency_code" char(3) DEFAULT 'BDT' NOT NULL,
	"timezone" text DEFAULT 'Asia/Dhaka' NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "organizations_name_length_chk" CHECK (length(trim("organizations"."name")) >= 2),
	CONSTRAINT "organizations_currency_bdt_chk" CHECK ("organizations"."currency_code" = 'BDT'),
	CONSTRAINT "organizations_slug_format_chk" CHECK ("organizations"."slug" ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$')
);
--> statement-breakpoint
CREATE TABLE "receipt_allocations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"receipt_id" uuid NOT NULL,
	"settlement_batch_id" uuid NOT NULL,
	"allocated_poisha" bigint NOT NULL,
	"allocated_by_user_id" uuid NOT NULL,
	"status" text DEFAULT 'ACTIVE' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reversed_at" timestamp with time zone,
	CONSTRAINT "receipt_allocations_amount_positive_chk" CHECK ("receipt_allocations"."allocated_poisha" > 0),
	CONSTRAINT "receipt_allocations_status_chk" CHECK ("receipt_allocations"."status" IN ('ACTIVE', 'REVERSED')),
	CONSTRAINT "receipt_allocations_reversed_at_chk" CHECK (("receipt_allocations"."status" = 'REVERSED' AND "receipt_allocations"."reversed_at" IS NOT NULL) OR ("receipt_allocations"."status" = 'ACTIVE' AND "receipt_allocations"."reversed_at" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "receipts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"courier_id" uuid NOT NULL,
	"recorded_by_user_id" uuid NOT NULL,
	"reference" text NOT NULL,
	"received_date" date NOT NULL,
	"currency_code" char(3) DEFAULT 'BDT' NOT NULL,
	"amount_poisha" bigint NOT NULL,
	"payment_channel" text NOT NULL,
	"status" text DEFAULT 'RECORDED' NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reversed_at" timestamp with time zone,
	CONSTRAINT "receipts_org_id_uq" UNIQUE("organization_id","id"),
	CONSTRAINT "receipts_currency_bdt_chk" CHECK ("receipts"."currency_code" = 'BDT'),
	CONSTRAINT "receipts_amount_positive_chk" CHECK ("receipts"."amount_poisha" > 0),
	CONSTRAINT "receipts_reference_length_chk" CHECK (length(trim("receipts"."reference")) BETWEEN 3 AND 80),
	CONSTRAINT "receipts_channel_chk" CHECK ("receipts"."payment_channel" IN ('BANK_TRANSFER', 'MFS', 'CASH', 'OTHER')),
	CONSTRAINT "receipts_status_chk" CHECK ("receipts"."status" IN ('RECORDED', 'REVERSED')),
	CONSTRAINT "receipts_reversed_at_chk" CHECK (("receipts"."status" = 'REVERSED' AND "receipts"."reversed_at" IS NOT NULL) OR ("receipts"."status" = 'RECORDED' AND "receipts"."reversed_at" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "settlement_batches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"courier_id" uuid NOT NULL,
	"import_record_id" uuid,
	"external_batch_ref" text NOT NULL,
	"period_start" date NOT NULL,
	"period_end" date NOT NULL,
	"statement_date" date NOT NULL,
	"currency_code" char(3) DEFAULT 'BDT' NOT NULL,
	"courier_reported_settlement_poisha" bigint NOT NULL,
	"status" text DEFAULT 'OPEN' NOT NULL,
	"row_version" integer DEFAULT 1 NOT NULL,
	"notes" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "settlement_batches_org_id_uq" UNIQUE("organization_id","id"),
	CONSTRAINT "settlement_batches_org_courier_ref_uq" UNIQUE("organization_id","courier_id","external_batch_ref"),
	CONSTRAINT "settlement_batches_currency_bdt_chk" CHECK ("settlement_batches"."currency_code" = 'BDT'),
	CONSTRAINT "settlement_batches_period_order_chk" CHECK ("settlement_batches"."period_end" >= "settlement_batches"."period_start"),
	CONSTRAINT "settlement_batches_status_chk" CHECK ("settlement_batches"."status" IN ('OPEN', 'PARTIALLY_CONFIRMED', 'CONFIRMED', 'DISPUTED', 'CLOSED')),
	CONSTRAINT "settlement_batches_row_version_chk" CHECK ("settlement_batches"."row_version" >= 1),
	CONSTRAINT "settlement_batches_external_ref_length_chk" CHECK (length(trim("settlement_batches"."external_batch_ref")) >= 1)
);
--> statement-breakpoint
CREATE TABLE "settlement_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"settlement_batch_id" uuid NOT NULL,
	"shipment_id" uuid NOT NULL,
	"expected_cod_poisha" bigint NOT NULL,
	"expected_delivery_charge_poisha" bigint DEFAULT 0 NOT NULL,
	"expected_return_charge_poisha" bigint DEFAULT 0 NOT NULL,
	"expected_other_charge_poisha" bigint DEFAULT 0 NOT NULL,
	"expected_adjustment_poisha" bigint DEFAULT 0 NOT NULL,
	"courier_reported_net_poisha" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "settlement_items_org_id_uq" UNIQUE("organization_id","id"),
	CONSTRAINT "settlement_items_org_batch_shipment_uq" UNIQUE("organization_id","settlement_batch_id","shipment_id"),
	CONSTRAINT "settlement_items_expected_cod_non_neg_chk" CHECK ("settlement_items"."expected_cod_poisha" >= 0),
	CONSTRAINT "settlement_items_expected_delivery_non_neg_chk" CHECK ("settlement_items"."expected_delivery_charge_poisha" >= 0),
	CONSTRAINT "settlement_items_expected_return_non_neg_chk" CHECK ("settlement_items"."expected_return_charge_poisha" >= 0),
	CONSTRAINT "settlement_items_expected_other_non_neg_chk" CHECK ("settlement_items"."expected_other_charge_poisha" >= 0)
);
--> statement-breakpoint
CREATE TABLE "shipments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"order_id" uuid,
	"courier_id" uuid NOT NULL,
	"import_record_id" uuid,
	"consignment_id" text NOT NULL,
	"status" text NOT NULL,
	"dispatch_date" date NOT NULL,
	"status_date" date,
	"route_zone" text,
	"currency_code" char(3) DEFAULT 'BDT' NOT NULL,
	"cod_collected_poisha" bigint DEFAULT 0 NOT NULL,
	"delivery_charge_poisha" bigint DEFAULT 0 NOT NULL,
	"return_charge_poisha" bigint DEFAULT 0 NOT NULL,
	"other_charge_poisha" bigint DEFAULT 0 NOT NULL,
	"adjustment_poisha" bigint DEFAULT 0 NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shipments_org_id_uq" UNIQUE("organization_id","id"),
	CONSTRAINT "shipments_org_courier_consignment_uq" UNIQUE("organization_id","courier_id","consignment_id"),
	CONSTRAINT "shipments_currency_bdt_chk" CHECK ("shipments"."currency_code" = 'BDT'),
	CONSTRAINT "shipments_status_chk" CHECK ("shipments"."status" IN ('DISPATCHED', 'DELIVERED', 'PARTIAL_DELIVERED', 'RETURNED', 'CANCELLED')),
	CONSTRAINT "shipments_cod_non_neg_chk" CHECK ("shipments"."cod_collected_poisha" >= 0),
	CONSTRAINT "shipments_delivery_charge_non_neg_chk" CHECK ("shipments"."delivery_charge_poisha" >= 0),
	CONSTRAINT "shipments_return_charge_non_neg_chk" CHECK ("shipments"."return_charge_poisha" >= 0),
	CONSTRAINT "shipments_other_charge_non_neg_chk" CHECK ("shipments"."other_charge_poisha" >= 0),
	CONSTRAINT "shipments_status_date_order_chk" CHECK ("shipments"."status_date" IS NULL OR "shipments"."status_date" >= "shipments"."dispatch_date"),
	CONSTRAINT "shipments_consignment_length_chk" CHECK (length(trim("shipments"."consignment_id")) >= 1)
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" text NOT NULL,
	"full_name" text NOT NULL,
	"password_hash" text,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_email_length_chk" CHECK (length(trim("users"."email")) > 3),
	CONSTRAINT "users_full_name_length_chk" CHECK (length(trim("users"."full_name")) >= 1)
);
--> statement-breakpoint
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "couriers" ADD CONSTRAINT "couriers_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_records" ADD CONSTRAINT "import_records_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_records" ADD CONSTRAINT "import_records_org_uploader_fk" FOREIGN KEY ("organization_id","uploaded_by_user_id") REFERENCES "public"."organization_memberships"("organization_id","user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_records" ADD CONSTRAINT "import_records_org_courier_fk" FOREIGN KEY ("organization_id","courier_id") REFERENCES "public"."couriers"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_org_import_record_fk" FOREIGN KEY ("organization_id","import_record_id") REFERENCES "public"."import_records"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_memberships" ADD CONSTRAINT "organization_memberships_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_memberships" ADD CONSTRAINT "organization_memberships_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receipt_allocations" ADD CONSTRAINT "receipt_allocations_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receipt_allocations" ADD CONSTRAINT "receipt_allocations_org_receipt_fk" FOREIGN KEY ("organization_id","receipt_id") REFERENCES "public"."receipts"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receipt_allocations" ADD CONSTRAINT "receipt_allocations_org_batch_fk" FOREIGN KEY ("organization_id","settlement_batch_id") REFERENCES "public"."settlement_batches"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receipt_allocations" ADD CONSTRAINT "receipt_allocations_org_allocator_fk" FOREIGN KEY ("organization_id","allocated_by_user_id") REFERENCES "public"."organization_memberships"("organization_id","user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receipts" ADD CONSTRAINT "receipts_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receipts" ADD CONSTRAINT "receipts_org_courier_fk" FOREIGN KEY ("organization_id","courier_id") REFERENCES "public"."couriers"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receipts" ADD CONSTRAINT "receipts_org_recorder_fk" FOREIGN KEY ("organization_id","recorded_by_user_id") REFERENCES "public"."organization_memberships"("organization_id","user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settlement_batches" ADD CONSTRAINT "settlement_batches_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settlement_batches" ADD CONSTRAINT "settlement_batches_org_courier_fk" FOREIGN KEY ("organization_id","courier_id") REFERENCES "public"."couriers"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settlement_batches" ADD CONSTRAINT "settlement_batches_org_import_record_fk" FOREIGN KEY ("organization_id","import_record_id") REFERENCES "public"."import_records"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settlement_items" ADD CONSTRAINT "settlement_items_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settlement_items" ADD CONSTRAINT "settlement_items_org_batch_fk" FOREIGN KEY ("organization_id","settlement_batch_id") REFERENCES "public"."settlement_batches"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settlement_items" ADD CONSTRAINT "settlement_items_org_shipment_fk" FOREIGN KEY ("organization_id","shipment_id") REFERENCES "public"."shipments"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_org_order_fk" FOREIGN KEY ("organization_id","order_id") REFERENCES "public"."orders"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_org_courier_fk" FOREIGN KEY ("organization_id","courier_id") REFERENCES "public"."couriers"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_org_import_record_fk" FOREIGN KEY ("organization_id","import_record_id") REFERENCES "public"."import_records"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "audit_logs_org_created_idx" ON "audit_logs" USING btree ("organization_id","created_at");--> statement-breakpoint
CREATE INDEX "audit_logs_org_entity_idx" ON "audit_logs" USING btree ("organization_id","entity_type","entity_id");--> statement-breakpoint
CREATE UNIQUE INDEX "couriers_org_code_lower_uidx" ON "couriers" USING btree ("organization_id",lower("code"));--> statement-breakpoint
CREATE UNIQUE INDEX "import_records_dedupe_uidx" ON "import_records" USING btree ("organization_id","import_type","file_sha256") WHERE "import_records"."status" IN ('PENDING', 'PROCESSED');--> statement-breakpoint
CREATE INDEX "import_records_org_created_idx" ON "import_records" USING btree ("organization_id","created_at");--> statement-breakpoint
CREATE INDEX "orders_org_order_date_idx" ON "orders" USING btree ("organization_id","order_date");--> statement-breakpoint
CREATE INDEX "organization_memberships_user_status_idx" ON "organization_memberships" USING btree ("user_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "organizations_slug_lower_uidx" ON "organizations" USING btree (lower("slug"));--> statement-breakpoint
CREATE UNIQUE INDEX "receipt_allocations_active_pair_uidx" ON "receipt_allocations" USING btree ("organization_id","receipt_id","settlement_batch_id") WHERE "receipt_allocations"."status" = 'ACTIVE';--> statement-breakpoint
CREATE INDEX "receipt_allocations_org_batch_active_idx" ON "receipt_allocations" USING btree ("organization_id","settlement_batch_id") WHERE "receipt_allocations"."status" = 'ACTIVE';--> statement-breakpoint
CREATE INDEX "receipt_allocations_org_receipt_active_idx" ON "receipt_allocations" USING btree ("organization_id","receipt_id") WHERE "receipt_allocations"."status" = 'ACTIVE';--> statement-breakpoint
CREATE UNIQUE INDEX "receipts_org_ref_active_uidx" ON "receipts" USING btree ("organization_id",lower(trim("reference"))) WHERE "receipts"."status" = 'RECORDED';--> statement-breakpoint
CREATE INDEX "receipts_org_received_date_idx" ON "receipts" USING btree ("organization_id","received_date");--> statement-breakpoint
CREATE INDEX "settlement_batches_org_statement_date_idx" ON "settlement_batches" USING btree ("organization_id","statement_date");--> statement-breakpoint
CREATE INDEX "settlement_batches_org_status_idx" ON "settlement_batches" USING btree ("organization_id","status");--> statement-breakpoint
CREATE INDEX "settlement_items_org_batch_idx" ON "settlement_items" USING btree ("organization_id","settlement_batch_id");--> statement-breakpoint
CREATE INDEX "settlement_items_org_shipment_idx" ON "settlement_items" USING btree ("organization_id","shipment_id");--> statement-breakpoint
CREATE INDEX "shipments_org_status_dispatch_idx" ON "shipments" USING btree ("organization_id","status","dispatch_date");--> statement-breakpoint
CREATE INDEX "shipments_org_order_idx" ON "shipments" USING btree ("organization_id","order_id");--> statement-breakpoint
CREATE UNIQUE INDEX "users_email_lower_uidx" ON "users" USING btree (lower("email"));