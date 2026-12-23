CREATE TABLE "oauth_clients" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"client_id" text NOT NULL,
	"name" text NOT NULL,
	"redirect_uris" text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "oauth_codes" (
	"code_hash" text PRIMARY KEY NOT NULL,
	"client_id" text NOT NULL,
	"user_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"scopes" text[] NOT NULL,
	"redirect_uri" text NOT NULL,
	"code_challenge" text NOT NULL,
	"resource" text NOT NULL,
	"family_id" uuid NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "oauth_tokens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"token_hash" text NOT NULL,
	"kind" text NOT NULL,
	"family_id" uuid NOT NULL,
	"client_id" text NOT NULL,
	"user_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"scopes" text[] NOT NULL,
	"resource" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"last_used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "oauth_codes" ADD CONSTRAINT "oauth_codes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_codes" ADD CONSTRAINT "oauth_codes_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_tokens" ADD CONSTRAINT "oauth_tokens_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_tokens" ADD CONSTRAINT "oauth_tokens_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "oauth_clients_client_id_uq" ON "oauth_clients" USING btree ("client_id");--> statement-breakpoint
CREATE UNIQUE INDEX "oauth_tokens_hash_uq" ON "oauth_tokens" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "oauth_tokens_family_idx" ON "oauth_tokens" USING btree ("family_id");--> statement-breakpoint
CREATE INDEX "oauth_tokens_user_idx" ON "oauth_tokens" USING btree ("user_id");--> statement-breakpoint
-- Hand-written security section (ADR-0024): global OAuth tables, accessed only by OAuthService.
GRANT SELECT, INSERT, UPDATE, DELETE ON oauth_clients, oauth_codes, oauth_tokens TO amos_app;--> statement-breakpoint
GRANT SELECT, DELETE ON oauth_codes, oauth_tokens TO amos_maintenance;--> statement-breakpoint
ALTER TABLE oauth_clients ADD CONSTRAINT oauth_clients_redirect_uris_nonempty CHECK (cardinality(redirect_uris) BETWEEN 1 AND 10);--> statement-breakpoint
ALTER TABLE oauth_tokens ADD CONSTRAINT oauth_tokens_scopes_nonempty CHECK (cardinality(scopes) >= 1);
--> statement-breakpoint
-- Row-level security (ADR-0024): rows are reachable only by the hash of a presented code/token,
-- by grant family during revocation, by their own user, or for inserts in the grant's tenant.
ALTER TABLE oauth_codes ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE oauth_codes FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY oauth_codes_insert ON oauth_codes FOR INSERT WITH CHECK (company_id = app_company_id() AND user_id = app_user_id());--> statement-breakpoint
CREATE POLICY oauth_codes_by_hash ON oauth_codes FOR SELECT USING (code_hash = nullif(current_setting('app.oauth_code_hash', true), ''));--> statement-breakpoint
CREATE POLICY oauth_codes_claim ON oauth_codes FOR UPDATE USING (code_hash = nullif(current_setting('app.oauth_code_hash', true), '')) WITH CHECK (code_hash = nullif(current_setting('app.oauth_code_hash', true), ''));--> statement-breakpoint
CREATE POLICY oauth_codes_maintenance ON oauth_codes FOR ALL TO amos_maintenance USING (true);--> statement-breakpoint
ALTER TABLE oauth_tokens ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE oauth_tokens FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY oauth_tokens_insert ON oauth_tokens FOR INSERT WITH CHECK (company_id = app_company_id() AND user_id = app_user_id());--> statement-breakpoint
CREATE POLICY oauth_tokens_by_hash ON oauth_tokens FOR SELECT USING (token_hash = nullif(current_setting('app.oauth_token_hash', true), ''));--> statement-breakpoint
CREATE POLICY oauth_tokens_by_family ON oauth_tokens FOR SELECT USING (family_id::text = nullif(current_setting('app.oauth_family_id', true), ''));--> statement-breakpoint
CREATE POLICY oauth_tokens_own ON oauth_tokens FOR SELECT USING (user_id = app_user_id());--> statement-breakpoint
CREATE POLICY oauth_tokens_update ON oauth_tokens FOR UPDATE USING (token_hash = nullif(current_setting('app.oauth_token_hash', true), '') OR family_id::text = nullif(current_setting('app.oauth_family_id', true), '') OR user_id = app_user_id());--> statement-breakpoint
CREATE POLICY oauth_tokens_maintenance ON oauth_tokens FOR ALL TO amos_maintenance USING (true);
