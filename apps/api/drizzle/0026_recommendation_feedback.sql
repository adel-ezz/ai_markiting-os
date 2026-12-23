CREATE TABLE "recommendation_feedback" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"report_id" uuid NOT NULL,
	"recommendation_key" text NOT NULL,
	"category" text NOT NULL,
	"action" text NOT NULL,
	"verdict" text NOT NULL,
	"corrected_action" text DEFAULT '' NOT NULL,
	"reasoning" text NOT NULL,
	"version" integer NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "recommendation_feedback" ADD CONSTRAINT "recommendation_feedback_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recommendation_feedback" ADD CONSTRAINT "recommendation_feedback_report_id_intelligence_reports_id_fk" FOREIGN KEY ("report_id") REFERENCES "public"."intelligence_reports"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "recommendation_feedback_version_uq" ON "recommendation_feedback" USING btree ("company_id","recommendation_key","version");--> statement-breakpoint
GRANT SELECT, INSERT ON recommendation_feedback TO amos_app;
--> statement-breakpoint
ALTER TABLE recommendation_feedback ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE recommendation_feedback FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY recommendation_feedback_select ON recommendation_feedback FOR SELECT USING (company_id = app_company_id());
--> statement-breakpoint
CREATE POLICY recommendation_feedback_insert ON recommendation_feedback FOR INSERT WITH CHECK (company_id = app_company_id());
--> statement-breakpoint
-- Corrections are evidence: a new version is added, earlier ones are never edited.
CREATE TRIGGER recommendation_feedback_no_update BEFORE UPDATE ON recommendation_feedback
FOR EACH ROW EXECUTE FUNCTION audit_events_immutable();
