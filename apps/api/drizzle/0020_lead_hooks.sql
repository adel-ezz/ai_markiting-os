CREATE TABLE "lead_hooks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"connection_id" uuid,
	"mock" boolean DEFAULT false NOT NULL,
	"currency" text NOT NULL,
	"token_hash" text NOT NULL,
	"secret_key_version" integer NOT NULL,
	"secret_wrapped_key" "bytea" NOT NULL,
	"secret_ciphertext" "bytea" NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"received_count" integer DEFAULT 0 NOT NULL,
	"rejected_count" integer DEFAULT 0 NOT NULL,
	"last_received_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "lead_hooks" ADD CONSTRAINT "lead_hooks_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lead_hooks" ADD CONSTRAINT "lead_hooks_connection_id_ad_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."ad_connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "lead_hooks_token_uq" ON "lead_hooks" USING btree ("token_hash");--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON lead_hooks TO amos_app;
--> statement-breakpoint
ALTER TABLE lead_hooks ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE lead_hooks FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY lead_hooks_tenant ON lead_hooks FOR ALL USING (company_id = app_company_id()) WITH CHECK (company_id = app_company_id());
--> statement-breakpoint
-- An unauthenticated delivery may read (and count on) only the hook whose URL token it presents.
CREATE POLICY lead_hooks_by_token ON lead_hooks FOR SELECT USING (token_hash = nullif(current_setting('app.hook_token_hash', true), ''));
--> statement-breakpoint
CREATE POLICY lead_hooks_count_by_token ON lead_hooks FOR UPDATE USING (token_hash = nullif(current_setting('app.hook_token_hash', true), '')) WITH CHECK (token_hash = nullif(current_setting('app.hook_token_hash', true), ''));
