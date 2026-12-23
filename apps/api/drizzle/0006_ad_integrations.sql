CREATE TABLE "ad_connections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"platform" text NOT NULL,
	"mode" text NOT NULL,
	"status" text NOT NULL,
	"account_id" text NOT NULL,
	"account_name" text NOT NULL,
	"currency" text NOT NULL,
	"scopes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"token_key_version" integer NOT NULL,
	"token_wrapped_key" "bytea" NOT NULL,
	"token_ciphertext" "bytea" NOT NULL,
	"token_expires_at" timestamp with time zone,
	"last_sync_at" timestamp with time zone,
	"last_error" text DEFAULT '' NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ad_insights" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"platform" text NOT NULL,
	"mock" boolean NOT NULL,
	"campaign_id" text NOT NULL,
	"campaign_name" text NOT NULL,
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
CREATE TABLE "oauth_states" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"platform" text NOT NULL,
	"state_hash" text NOT NULL,
	"verifier_key_version" integer NOT NULL,
	"verifier_wrapped_key" "bytea" NOT NULL,
	"verifier_ciphertext" "bytea" NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ad_connections" ADD CONSTRAINT "ad_connections_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ad_insights" ADD CONSTRAINT "ad_insights_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ad_insights" ADD CONSTRAINT "ad_insights_connection_id_ad_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."ad_connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_states" ADD CONSTRAINT "oauth_states_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ad_connections_account_uq" ON "ad_connections" USING btree ("company_id","platform","account_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ad_insights_day_uq" ON "ad_insights" USING btree ("connection_id","campaign_id","day");--> statement-breakpoint
CREATE INDEX "ad_insights_company_day_idx" ON "ad_insights" USING btree ("company_id","day");--> statement-breakpoint
CREATE UNIQUE INDEX "oauth_states_hash_uq" ON "oauth_states" USING btree ("state_hash");--> statement-breakpoint

-- Hand-written security section: grants and FORCE row-level security (ADR-0005).
GRANT SELECT, INSERT, UPDATE, DELETE ON ad_connections TO amos_app;
--> statement-breakpoint
ALTER TABLE ad_connections ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE ad_connections FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY ad_connections_tenant ON ad_connections FOR ALL USING (company_id = app_company_id()) WITH CHECK (company_id = app_company_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON oauth_states TO amos_app;
--> statement-breakpoint
ALTER TABLE oauth_states ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE oauth_states FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY oauth_states_tenant ON oauth_states FOR ALL USING (company_id = app_company_id()) WITH CHECK (company_id = app_company_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON ad_insights TO amos_app;
--> statement-breakpoint
ALTER TABLE ad_insights ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE ad_insights FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY ad_insights_tenant ON ad_insights FOR ALL USING (company_id = app_company_id()) WITH CHECK (company_id = app_company_id());
