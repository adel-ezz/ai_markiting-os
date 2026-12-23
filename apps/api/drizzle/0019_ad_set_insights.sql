CREATE TABLE "ad_set_insights" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"platform" text NOT NULL,
	"mock" boolean NOT NULL,
	"campaign_id" text NOT NULL,
	"campaign_name" text NOT NULL,
	"ad_set_id" text NOT NULL,
	"ad_set_name" text NOT NULL,
	"objective" text NOT NULL,
	"day" date NOT NULL,
	"currency" text NOT NULL,
	"impressions" bigint DEFAULT 0 NOT NULL,
	"reach" bigint DEFAULT 0 NOT NULL,
	"clicks" bigint DEFAULT 0 NOT NULL,
	"landing_page_views" bigint DEFAULT 0 NOT NULL,
	"engagements" bigint DEFAULT 0 NOT NULL,
	"video_views" bigint DEFAULT 0 NOT NULL,
	"thruplays" bigint DEFAULT 0 NOT NULL,
	"leads" bigint DEFAULT 0 NOT NULL,
	"purchases" bigint DEFAULT 0 NOT NULL,
	"installs" bigint DEFAULT 0 NOT NULL,
	"spend_micros" bigint DEFAULT 0 NOT NULL,
	"revenue_micros" bigint DEFAULT 0 NOT NULL,
	"synced_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ad_set_insights" ADD CONSTRAINT "ad_set_insights_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ad_set_insights" ADD CONSTRAINT "ad_set_insights_connection_id_ad_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."ad_connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ad_set_insights_day_uq" ON "ad_set_insights" USING btree ("connection_id","ad_set_id","day");--> statement-breakpoint
CREATE INDEX "ad_set_insights_company_day_idx" ON "ad_set_insights" USING btree ("company_id","day");--> statement-breakpoint
-- Tenant data (ADR-0003): RLS forced, same policy as ad_insights.
GRANT SELECT, INSERT, UPDATE, DELETE ON ad_set_insights TO amos_app;--> statement-breakpoint
ALTER TABLE ad_set_insights ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE ad_set_insights FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY ad_set_insights_tenant ON ad_set_insights FOR ALL USING (company_id = app_company_id()) WITH CHECK (company_id = app_company_id());
