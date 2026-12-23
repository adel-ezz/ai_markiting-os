CREATE TABLE "crm_settings" (
	"company_id" uuid PRIMARY KEY NOT NULL,
	"pii_retention_days" integer DEFAULT 365 NOT NULL,
	"last_purge_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "leads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"source" text NOT NULL,
	"provider" text,
	"external_id" text,
	"mock" boolean DEFAULT false NOT NULL,
	"status" text NOT NULL,
	"platform" text,
	"external_campaign_id" text,
	"pii_key_version" integer,
	"pii_wrapped_key" "bytea",
	"pii_ciphertext" "bytea",
	"anonymized_at" timestamp with time zone,
	"score" integer DEFAULT 0 NOT NULL,
	"score_reasons" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"value_micros" bigint DEFAULT 0 NOT NULL,
	"currency" text NOT NULL,
	"lead_date" date NOT NULL,
	"qualified_at" timestamp with time zone,
	"won_at" timestamp with time zone,
	"notes" text DEFAULT '' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "crm_settings" ADD CONSTRAINT "crm_settings_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leads" ADD CONSTRAINT "leads_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "leads_external_uq" ON "leads" USING btree ("company_id","source","external_id");--> statement-breakpoint
CREATE INDEX "leads_company_date_idx" ON "leads" USING btree ("company_id","lead_date");--> statement-breakpoint
CREATE INDEX "leads_campaign_idx" ON "leads" USING btree ("company_id","platform","external_campaign_id");--> statement-breakpoint

-- Hand-written security section: grants and FORCE row-level security (ADR-0005).
GRANT SELECT, INSERT, UPDATE, DELETE ON leads TO amos_app;
--> statement-breakpoint
ALTER TABLE leads ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE leads FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY leads_tenant ON leads FOR ALL USING (company_id = app_company_id()) WITH CHECK (company_id = app_company_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON crm_settings TO amos_app;
--> statement-breakpoint
ALTER TABLE crm_settings ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE crm_settings FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY crm_settings_tenant ON crm_settings FOR ALL USING (company_id = app_company_id()) WITH CHECK (company_id = app_company_id());
