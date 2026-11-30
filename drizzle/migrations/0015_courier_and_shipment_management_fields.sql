ALTER TABLE "couriers" ADD COLUMN "merchant_account_ref" text;--> statement-breakpoint
ALTER TABLE "couriers" ADD COLUMN "row_version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "shipments" ADD COLUMN "data_source" text DEFAULT 'MANUAL' NOT NULL;--> statement-breakpoint
ALTER TABLE "shipments" ADD COLUMN "row_version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "shipments" ADD COLUMN "idempotency_key" text;--> statement-breakpoint
ALTER TABLE "shipments" ADD COLUMN "idempotency_payload_hash" text;--> statement-breakpoint
ALTER TABLE "shipments" ADD COLUMN "idempotency_response" jsonb;--> statement-breakpoint
CREATE UNIQUE INDEX "couriers_org_code_trimmed_lower_uidx" ON "couriers" USING btree ("organization_id",lower(trim("code")));--> statement-breakpoint
CREATE UNIQUE INDEX "couriers_org_display_name_lower_uidx" ON "couriers" USING btree ("organization_id",lower(trim("display_name")));--> statement-breakpoint
CREATE UNIQUE INDEX "shipments_org_courier_consignment_lower_uidx" ON "shipments" USING btree ("organization_id","courier_id",lower(trim("consignment_id")));--> statement-breakpoint
CREATE UNIQUE INDEX "shipments_org_order_single_uidx" ON "shipments" USING btree ("organization_id","order_id") WHERE "shipments"."order_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "shipments_org_idemp_uidx" ON "shipments" USING btree ("organization_id","idempotency_key") WHERE "shipments"."idempotency_key" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "couriers" ADD CONSTRAINT "couriers_code_max_len_chk" CHECK (length(trim("couriers"."code")) <= 40);--> statement-breakpoint
ALTER TABLE "couriers" ADD CONSTRAINT "couriers_display_name_max_len_chk" CHECK (length(trim("couriers"."display_name")) <= 80);--> statement-breakpoint
ALTER TABLE "couriers" ADD CONSTRAINT "couriers_merchant_ref_len_chk" CHECK ("couriers"."merchant_account_ref" IS NULL OR length(trim("couriers"."merchant_account_ref")) BETWEEN 1 AND 80);--> statement-breakpoint
ALTER TABLE "couriers" ADD CONSTRAINT "couriers_row_version_chk" CHECK ("couriers"."row_version" >= 1);--> statement-breakpoint
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_consignment_max_len_chk" CHECK (length(trim("shipments"."consignment_id")) <= 80);--> statement-breakpoint
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_note_len_chk" CHECK (length("shipments"."note") <= 500);--> statement-breakpoint
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_data_source_chk" CHECK ("shipments"."data_source" IN ('MANUAL', 'CSV_IMPORT'));--> statement-breakpoint
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_row_version_chk" CHECK ("shipments"."row_version" >= 1);--> statement-breakpoint
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_idemp_key_len_chk" CHECK ("shipments"."idempotency_key" IS NULL OR length(trim("shipments"."idempotency_key")) BETWEEN 8 AND 128);--> statement-breakpoint
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_idemp_pair_chk" CHECK (("shipments"."idempotency_key" IS NULL AND "shipments"."idempotency_payload_hash" IS NULL) OR ("shipments"."idempotency_key" IS NOT NULL AND length("shipments"."idempotency_payload_hash") = 64));