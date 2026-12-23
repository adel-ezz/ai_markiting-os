CREATE TABLE "decisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"category" text NOT NULL,
	"action" text NOT NULL,
	"title" text NOT NULL,
	"rationale" text NOT NULL,
	"platform" text,
	"campaign_id" text,
	"campaign_name" text,
	"kpi" text NOT NULL,
	"expected" text NOT NULL,
	"review_after_days" integer NOT NULL,
	"report_id" uuid,
	"recommendation_key" text,
	"expertise_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp with time zone DEFAULT now() NOT NULL,
	"review_at" timestamp with time zone NOT NULL,
	"baseline" double precision,
	"after" double precision,
	"change_pct" double precision,
	"outcome" text DEFAULT 'pending' NOT NULL,
	"judged_by" text,
	"outcome_note" text DEFAULT '' NOT NULL,
	"mock" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "expertise_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"tags" jsonb NOT NULL,
	"benchmark" jsonb,
	"enabled" boolean DEFAULT true NOT NULL,
	"source" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "expertise_revisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"entry_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"snapshot" jsonb NOT NULL,
	"changed_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "intelligence_reports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"created_by" uuid,
	"range_from" date NOT NULL,
	"range_to" date NOT NULL,
	"mock" boolean NOT NULL,
	"body" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "intelligence_settings" (
	"company_id" uuid PRIMARY KEY NOT NULL,
	"gross_margin_pct" double precision,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "decisions" ADD CONSTRAINT "decisions_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expertise_entries" ADD CONSTRAINT "expertise_entries_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expertise_revisions" ADD CONSTRAINT "expertise_revisions_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "intelligence_reports" ADD CONSTRAINT "intelligence_reports_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "intelligence_settings" ADD CONSTRAINT "intelligence_settings_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "decisions_company_idx" ON "decisions" USING btree ("company_id","decided_at");--> statement-breakpoint
CREATE INDEX "decisions_review_idx" ON "decisions" USING btree ("outcome","review_at");--> statement-breakpoint
CREATE INDEX "expertise_entries_company_idx" ON "expertise_entries" USING btree ("company_id");--> statement-breakpoint
CREATE INDEX "expertise_revisions_entry_idx" ON "expertise_revisions" USING btree ("company_id","entry_id");--> statement-breakpoint
CREATE INDEX "intelligence_reports_company_idx" ON "intelligence_reports" USING btree ("company_id","created_at");--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON expertise_entries, decisions, intelligence_settings TO amos_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON expertise_revisions, intelligence_reports TO amos_app;
--> statement-breakpoint
ALTER TABLE expertise_entries ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE expertise_entries FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY expertise_entries_tenant ON expertise_entries FOR ALL USING (company_id = app_company_id()) WITH CHECK (company_id = app_company_id());
--> statement-breakpoint
ALTER TABLE decisions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE decisions FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY decisions_tenant ON decisions FOR ALL USING (company_id = app_company_id()) WITH CHECK (company_id = app_company_id());
--> statement-breakpoint
ALTER TABLE intelligence_settings ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE intelligence_settings FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY intelligence_settings_tenant ON intelligence_settings FOR ALL USING (company_id = app_company_id()) WITH CHECK (company_id = app_company_id());
--> statement-breakpoint
ALTER TABLE expertise_revisions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE expertise_revisions FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY expertise_revisions_select ON expertise_revisions FOR SELECT USING (company_id = app_company_id());
--> statement-breakpoint
CREATE POLICY expertise_revisions_insert ON expertise_revisions FOR INSERT WITH CHECK (company_id = app_company_id());
--> statement-breakpoint
ALTER TABLE intelligence_reports ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE intelligence_reports FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY intelligence_reports_select ON intelligence_reports FOR SELECT USING (company_id = app_company_id());
--> statement-breakpoint
CREATE POLICY intelligence_reports_insert ON intelligence_reports FOR INSERT WITH CHECK (company_id = app_company_id());
--> statement-breakpoint
-- Revision history and recommendation reports are evidence: immutable (removed only by company cascade).
CREATE TRIGGER expertise_revisions_no_update BEFORE UPDATE ON expertise_revisions
FOR EACH ROW EXECUTE FUNCTION audit_events_immutable();
--> statement-breakpoint
CREATE TRIGGER intelligence_reports_no_update BEFORE UPDATE ON intelligence_reports
FOR EACH ROW EXECUTE FUNCTION audit_events_immutable();
