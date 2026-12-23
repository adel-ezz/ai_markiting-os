CREATE TABLE "experiments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"name" text NOT NULL,
	"hypothesis" text NOT NULL,
	"metric" text NOT NULL,
	"variants" jsonb NOT NULL,
	"period_from" date NOT NULL,
	"period_to" date NOT NULL,
	"status" text NOT NULL,
	"decision" text DEFAULT '' NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "optimization_settings" (
	"company_id" uuid PRIMARY KEY NOT NULL,
	"lookback_days" integer DEFAULT 7 NOT NULL,
	"auto_apply_enabled" boolean DEFAULT false NOT NULL,
	"max_auto_actions_per_day" integer DEFAULT 3 NOT NULL,
	"last_run_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "playbook_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"source" text NOT NULL,
	"rule" jsonb NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "recommendations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"rule_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"platform" text NOT NULL,
	"campaign_id" text NOT NULL,
	"campaign_name" text NOT NULL,
	"action" text NOT NULL,
	"action_percent" integer,
	"confidence" text NOT NULL,
	"mock" boolean NOT NULL,
	"evidence" jsonb NOT NULL,
	"status" text NOT NULL,
	"decided_by" text,
	"decided_at" timestamp with time zone,
	"approval_id" uuid,
	"useful" boolean,
	"feedback_note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "experiments" ADD CONSTRAINT "experiments_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "optimization_settings" ADD CONSTRAINT "optimization_settings_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "playbook_rules" ADD CONSTRAINT "playbook_rules_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recommendations" ADD CONSTRAINT "recommendations_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recommendations" ADD CONSTRAINT "recommendations_rule_id_playbook_rules_id_fk" FOREIGN KEY ("rule_id") REFERENCES "public"."playbook_rules"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "experiments_company_idx" ON "experiments" USING btree ("company_id");--> statement-breakpoint
CREATE INDEX "playbook_rules_company_idx" ON "playbook_rules" USING btree ("company_id");--> statement-breakpoint
CREATE UNIQUE INDEX "recommendations_open_uq" ON "recommendations" USING btree ("company_id","rule_id","connection_id","campaign_id") WHERE status = 'open';--> statement-breakpoint
CREATE INDEX "recommendations_company_created_idx" ON "recommendations" USING btree ("company_id","created_at");--> statement-breakpoint

-- Hand-written security section: grants and FORCE row-level security (ADR-0005).
GRANT SELECT, INSERT, UPDATE, DELETE ON playbook_rules TO amos_app;
--> statement-breakpoint
ALTER TABLE playbook_rules ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE playbook_rules FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY playbook_rules_tenant ON playbook_rules FOR ALL USING (company_id = app_company_id()) WITH CHECK (company_id = app_company_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON recommendations TO amos_app;
--> statement-breakpoint
ALTER TABLE recommendations ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE recommendations FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY recommendations_tenant ON recommendations FOR ALL USING (company_id = app_company_id()) WITH CHECK (company_id = app_company_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON optimization_settings TO amos_app;
--> statement-breakpoint
ALTER TABLE optimization_settings ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE optimization_settings FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY optimization_settings_tenant ON optimization_settings FOR ALL USING (company_id = app_company_id()) WITH CHECK (company_id = app_company_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON experiments TO amos_app;
--> statement-breakpoint
ALTER TABLE experiments ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE experiments FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY experiments_tenant ON experiments FOR ALL USING (company_id = app_company_id()) WITH CHECK (company_id = app_company_id());
