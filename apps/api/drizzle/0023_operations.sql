CREATE TABLE "action_plans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"day" date NOT NULL,
	"mock" boolean NOT NULL,
	"signals" jsonb NOT NULL,
	"items" jsonb NOT NULL,
	"trigger" text NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ad_changes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"platform" text NOT NULL,
	"mock" boolean NOT NULL,
	"level" text NOT NULL,
	"entity_id" text NOT NULL,
	"entity_name" text DEFAULT '' NOT NULL,
	"change" jsonb NOT NULL,
	"before" jsonb,
	"applied" boolean NOT NULL,
	"approval_id" uuid,
	"applied_by" uuid,
	"rollback_approval_id" uuid,
	"rollback_of" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ad_level_insights" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"platform" text NOT NULL,
	"mock" boolean NOT NULL,
	"campaign_id" text NOT NULL,
	"campaign_name" text NOT NULL,
	"ad_set_id" text NOT NULL,
	"ad_id" text NOT NULL,
	"ad_name" text NOT NULL,
	"objective" text NOT NULL,
	"day" date NOT NULL,
	"currency" text NOT NULL,
	"impressions" bigint DEFAULT 0 NOT NULL,
	"clicks" bigint DEFAULT 0 NOT NULL,
	"leads" bigint DEFAULT 0 NOT NULL,
	"purchases" bigint DEFAULT 0 NOT NULL,
	"installs" bigint DEFAULT 0 NOT NULL,
	"spend_micros" bigint DEFAULT 0 NOT NULL,
	"revenue_micros" bigint DEFAULT 0 NOT NULL,
	"synced_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "action_plans" ADD CONSTRAINT "action_plans_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ad_changes" ADD CONSTRAINT "ad_changes_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ad_changes" ADD CONSTRAINT "ad_changes_connection_id_ad_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."ad_connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ad_level_insights" ADD CONSTRAINT "ad_level_insights_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ad_level_insights" ADD CONSTRAINT "ad_level_insights_connection_id_ad_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."ad_connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "action_plans_company_created_idx" ON "action_plans" USING btree ("company_id","created_at");--> statement-breakpoint
CREATE INDEX "ad_changes_company_created_idx" ON "ad_changes" USING btree ("company_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "ad_level_insights_day_uq" ON "ad_level_insights" USING btree ("connection_id","ad_id","day");--> statement-breakpoint
CREATE INDEX "ad_level_insights_company_day_idx" ON "ad_level_insights" USING btree ("company_id","day");--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON ad_level_insights TO amos_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON ad_changes TO amos_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON action_plans TO amos_app;
--> statement-breakpoint
ALTER TABLE ad_level_insights ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE ad_level_insights FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY ad_level_insights_tenant ON ad_level_insights FOR ALL USING (company_id = app_company_id()) WITH CHECK (company_id = app_company_id());
--> statement-breakpoint
ALTER TABLE ad_changes ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE ad_changes FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY ad_changes_tenant ON ad_changes FOR ALL USING (company_id = app_company_id()) WITH CHECK (company_id = app_company_id());
--> statement-breakpoint
ALTER TABLE action_plans ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE action_plans FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY action_plans_select ON action_plans FOR SELECT USING (company_id = app_company_id());
--> statement-breakpoint
CREATE POLICY action_plans_insert ON action_plans FOR INSERT WITH CHECK (company_id = app_company_id());
--> statement-breakpoint
CREATE TRIGGER action_plans_no_update BEFORE UPDATE ON action_plans
FOR EACH ROW EXECUTE FUNCTION audit_events_immutable();
--> statement-breakpoint
-- The change log is evidence: only the rollback link may change (a rejected or expired rollback
-- request may be replaced; the service checks that).
CREATE FUNCTION ad_changes_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (to_jsonb(NEW) - 'rollback_approval_id') <> (to_jsonb(OLD) - 'rollback_approval_id') THEN
    RAISE EXCEPTION 'ad_changes is append-only (only rollback_approval_id may change)';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER ad_changes_guard BEFORE UPDATE ON ad_changes
FOR EACH ROW EXECUTE FUNCTION ad_changes_guard();
