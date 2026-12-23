CREATE TABLE "ai_budget_reservations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"tokens" integer NOT NULL,
	"cost_micros" bigint NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ai_budget_reservations" ADD CONSTRAINT "ai_budget_reservations_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ai_budget_reservations_company_idx" ON "ai_budget_reservations" USING btree ("company_id","expires_at");--> statement-breakpoint
-- Hand-written security section (ADR-0011): reservations are tenant data, never updated.
GRANT SELECT, INSERT, DELETE ON ai_budget_reservations TO amos_app;
--> statement-breakpoint
ALTER TABLE ai_budget_reservations ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE ai_budget_reservations FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY ai_budget_reservations_tenant ON ai_budget_reservations FOR ALL USING (company_id = app_company_id()) WITH CHECK (company_id = app_company_id());
--> statement-breakpoint
ALTER TABLE ai_budget_reservations ADD CONSTRAINT ai_budget_reservations_nonnegative_chk CHECK (tokens >= 0 AND cost_micros >= 0);
