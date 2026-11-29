CREATE TABLE "organization_invitations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"invited_email" text NOT NULL,
	"role" text NOT NULL,
	"invited_by_user_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"status" text DEFAULT 'PENDING' NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"accepted_by_user_id" uuid,
	"accepted_at" timestamp with time zone,
	"revoked_by_user_id" uuid,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "organization_invitations_token_hash_uq" UNIQUE("token_hash"),
	CONSTRAINT "organization_invitations_role_non_owner_chk" CHECK ("organization_invitations"."role" IN ('ADMIN', 'FINANCE', 'OPERATIONS', 'VIEWER')),
	CONSTRAINT "organization_invitations_status_chk" CHECK ("organization_invitations"."status" IN ('PENDING', 'ACCEPTED', 'REVOKED', 'EXPIRED')),
	CONSTRAINT "organization_invitations_email_length_chk" CHECK (length(trim("organization_invitations"."invited_email")) > 3),
	CONSTRAINT "organization_invitations_token_hash_len_chk" CHECK (length("organization_invitations"."token_hash") = 64),
	CONSTRAINT "organization_invitations_accepted_chk" CHECK (("organization_invitations"."status" = 'ACCEPTED' AND "organization_invitations"."accepted_at" IS NOT NULL AND "organization_invitations"."accepted_by_user_id" IS NOT NULL) OR ("organization_invitations"."status" <> 'ACCEPTED' AND "organization_invitations"."accepted_at" IS NULL AND "organization_invitations"."accepted_by_user_id" IS NULL)),
	CONSTRAINT "organization_invitations_revoked_chk" CHECK (("organization_invitations"."status" = 'REVOKED' AND "organization_invitations"."revoked_at" IS NOT NULL) OR ("organization_invitations"."status" <> 'REVOKED' AND "organization_invitations"."revoked_at" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "organization_invitations" ADD CONSTRAINT "organization_invitations_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_invitations" ADD CONSTRAINT "organization_invitations_accepted_by_user_id_users_id_fk" FOREIGN KEY ("accepted_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_invitations" ADD CONSTRAINT "organization_invitations_revoked_by_user_id_users_id_fk" FOREIGN KEY ("revoked_by_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_invitations" ADD CONSTRAINT "organization_invitations_org_inviter_fk" FOREIGN KEY ("organization_id","invited_by_user_id") REFERENCES "public"."organization_memberships"("organization_id","user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "organization_invitations_org_email_pending_uidx" ON "organization_invitations" USING btree ("organization_id",lower("invited_email")) WHERE "organization_invitations"."status" = 'PENDING';--> statement-breakpoint
CREATE INDEX "organization_invitations_org_status_idx" ON "organization_invitations" USING btree ("organization_id","status","created_at");