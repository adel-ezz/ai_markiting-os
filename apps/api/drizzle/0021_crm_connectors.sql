CREATE TABLE "crm_connections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"name" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"settings" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"mapping" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"cred_key_version" integer NOT NULL,
	"cred_wrapped_key" "bytea" NOT NULL,
	"cred_ciphertext" "bytea" NOT NULL,
	"auto_sync" boolean DEFAULT true NOT NULL,
	"cursor" timestamp with time zone,
	"last_sync_at" timestamp with time zone,
	"last_error" text DEFAULT '' NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN "booked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN "attended_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "crm_connections" ADD CONSTRAINT "crm_connections_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "crm_connections_company_idx" ON "crm_connections" USING btree ("company_id");--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON crm_connections TO amos_app;
--> statement-breakpoint
ALTER TABLE crm_connections ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE crm_connections FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY crm_connections_tenant ON crm_connections FOR ALL USING (company_id = app_company_id()) WITH CHECK (company_id = app_company_id());
