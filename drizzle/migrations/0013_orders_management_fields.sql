ALTER TABLE "orders" ADD COLUMN "customer_name" text;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "customer_phone" text;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "notes" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "row_version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "idempotency_key" text;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "idempotency_payload_hash" text;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "idempotency_response" jsonb;--> statement-breakpoint
CREATE UNIQUE INDEX "orders_org_external_ref_lower_uidx" ON "orders" USING btree ("organization_id",lower(trim("external_order_ref")));--> statement-breakpoint
CREATE UNIQUE INDEX "orders_org_idemp_uidx" ON "orders" USING btree ("organization_id","idempotency_key") WHERE "orders"."idempotency_key" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "orders_org_status_date_idx" ON "orders" USING btree ("organization_id","order_status","order_date");--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_row_version_chk" CHECK ("orders"."row_version" >= 1);--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_customer_name_len_chk" CHECK ("orders"."customer_name" IS NULL OR length(trim("orders"."customer_name")) BETWEEN 1 AND 120);--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_customer_phone_len_chk" CHECK ("orders"."customer_phone" IS NULL OR length(trim("orders"."customer_phone")) BETWEEN 6 AND 32);--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_notes_len_chk" CHECK (length("orders"."notes") <= 500);--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_idemp_key_len_chk" CHECK ("orders"."idempotency_key" IS NULL OR length(trim("orders"."idempotency_key")) BETWEEN 8 AND 128);--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_idemp_pair_chk" CHECK (("orders"."idempotency_key" IS NULL AND "orders"."idempotency_payload_hash" IS NULL) OR ("orders"."idempotency_key" IS NOT NULL AND length("orders"."idempotency_payload_hash") = 64));