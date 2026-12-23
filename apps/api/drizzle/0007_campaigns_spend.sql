CREATE TABLE "campaigns" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"name" text NOT NULL,
	"objective" text NOT NULL,
	"platform" text NOT NULL,
	"connection_id" uuid NOT NULL,
	"plan_id" uuid,
	"creative_ids" jsonb NOT NULL,
	"currency" text NOT NULL,
	"daily_budget_micros" bigint NOT NULL,
	"total_budget_micros" bigint NOT NULL,
	"start_at" timestamp with time zone,
	"end_at" timestamp with time zone,
	"status" text DEFAULT 'draft' NOT NULL,
	"approval_id" uuid,
	"submitted_by" uuid,
	"external_campaign_id" text,
	"last_error" text DEFAULT '' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "scheduled_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"target_id" uuid NOT NULL,
	"run_at" timestamp with time zone NOT NULL,
	"claimed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "spend_controls" (
	"company_id" uuid PRIMARY KEY NOT NULL,
	"currency" text NOT NULL,
	"committed_budget_limit_micros" bigint NOT NULL,
	"max_daily_budget_micros" bigint NOT NULL,
	"require_separate_approver" boolean DEFAULT false NOT NULL,
	"emergency_stop" boolean DEFAULT false NOT NULL,
	"emergency_reason" text DEFAULT '' NOT NULL,
	"emergency_at" timestamp with time zone,
	"emergency_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "approvals" ADD COLUMN "require_separate_approver" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_connection_id_ad_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."ad_connections"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduled_jobs" ADD CONSTRAINT "scheduled_jobs_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "spend_controls" ADD CONSTRAINT "spend_controls_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "campaigns_company_status_idx" ON "campaigns" USING btree ("company_id","status");--> statement-breakpoint
CREATE INDEX "scheduled_jobs_due_idx" ON "scheduled_jobs" USING btree ("run_at");--> statement-breakpoint
CREATE UNIQUE INDEX "scheduled_jobs_target_uq" ON "scheduled_jobs" USING btree ("kind","target_id");--> statement-breakpoint

-- Hand-written security section: grants and FORCE row-level security (ADR-0005).
GRANT SELECT, INSERT, UPDATE, DELETE ON spend_controls TO amos_app;
--> statement-breakpoint
ALTER TABLE spend_controls ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE spend_controls FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY spend_controls_tenant ON spend_controls FOR ALL USING (company_id = app_company_id()) WITH CHECK (company_id = app_company_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON campaigns TO amos_app;
--> statement-breakpoint
ALTER TABLE campaigns ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE campaigns FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY campaigns_tenant ON campaigns FOR ALL USING (company_id = app_company_id()) WITH CHECK (company_id = app_company_id());
--> statement-breakpoint
-- scheduled_jobs: identifiers only. Tenants may enqueue only for their own company; the worker
-- (no company context) may read, claim and delete due jobs, then acts inside each job's company.
-- A tenant context sees only its own jobs.
GRANT SELECT, INSERT, UPDATE, DELETE ON scheduled_jobs TO amos_app;
--> statement-breakpoint
ALTER TABLE scheduled_jobs ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE scheduled_jobs FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY scheduled_jobs_insert ON scheduled_jobs FOR INSERT WITH CHECK (company_id = app_company_id());
--> statement-breakpoint
CREATE POLICY scheduled_jobs_read ON scheduled_jobs FOR SELECT USING (app_company_id() IS NULL OR company_id = app_company_id());
--> statement-breakpoint
CREATE POLICY scheduled_jobs_claim ON scheduled_jobs FOR UPDATE USING (app_company_id() IS NULL OR company_id = app_company_id()) WITH CHECK (app_company_id() IS NULL OR company_id = app_company_id());
--> statement-breakpoint
CREATE POLICY scheduled_jobs_delete ON scheduled_jobs FOR DELETE USING (app_company_id() IS NULL OR company_id = app_company_id());
