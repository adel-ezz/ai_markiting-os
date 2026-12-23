CREATE TABLE "retention_settings" (
	"company_id" uuid PRIMARY KEY NOT NULL,
	"audit_days" integer DEFAULT 730 NOT NULL,
	"ai_usage_days" integer DEFAULT 400 NOT NULL,
	"conversation_days" integer DEFAULT 365 NOT NULL,
	"notification_days" integer DEFAULT 180 NOT NULL,
	"knowledge_days" integer,
	"last_purge_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "retention_settings" ADD CONSTRAINT "retention_settings_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint

-- Hand-written security section: grants and FORCE row-level security (ADR-0005).
GRANT SELECT, INSERT, UPDATE, DELETE ON retention_settings TO amos_app;
--> statement-breakpoint
ALTER TABLE retention_settings ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE retention_settings FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY retention_settings_tenant ON retention_settings FOR ALL USING (company_id = app_company_id()) WITH CHECK (company_id = app_company_id());
--> statement-breakpoint
-- PP-06: platform-level audit events (company_id NULL) are readable only in a transaction the API
-- marks as a verified platform-admin request.
CREATE POLICY audit_select_platform ON audit_events FOR SELECT USING (company_id IS NULL AND current_setting('app.platform_admin', true) = 'on');
--> statement-breakpoint
-- PP-07: a dedicated maintenance role purges expired data. The API role (amos_app) still cannot
-- delete audit or usage records; only sessions that SET ROLE amos_maintenance can.
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'amos_maintenance') THEN CREATE ROLE amos_maintenance NOLOGIN; END IF; END $$;
--> statement-breakpoint
GRANT amos_maintenance TO CURRENT_USER;
--> statement-breakpoint
GRANT SELECT ON companies, retention_settings, audit_events, ai_usage, ai_conversations, notifications, knowledge_documents, sessions, user_tokens TO amos_maintenance;
--> statement-breakpoint
GRANT DELETE ON audit_events, ai_usage, ai_conversations, notifications, knowledge_documents, sessions, user_tokens TO amos_maintenance;
--> statement-breakpoint
GRANT UPDATE (last_purge_at) ON retention_settings TO amos_maintenance;
--> statement-breakpoint
CREATE POLICY companies_maintenance ON companies FOR SELECT TO amos_maintenance USING (true);
--> statement-breakpoint
CREATE POLICY retention_settings_maintenance ON retention_settings FOR ALL TO amos_maintenance USING (true) WITH CHECK (true);
--> statement-breakpoint
CREATE POLICY audit_events_maintenance ON audit_events FOR ALL TO amos_maintenance USING (true);
--> statement-breakpoint
CREATE POLICY ai_usage_maintenance ON ai_usage FOR ALL TO amos_maintenance USING (true);
--> statement-breakpoint
CREATE POLICY ai_conversations_maintenance ON ai_conversations FOR ALL TO amos_maintenance USING (true);
--> statement-breakpoint
CREATE POLICY notifications_maintenance ON notifications FOR ALL TO amos_maintenance USING (true);
--> statement-breakpoint
CREATE POLICY knowledge_documents_maintenance ON knowledge_documents FOR ALL TO amos_maintenance USING (true);
--> statement-breakpoint
-- Append-only stays the rule; the only exception is a DELETE by the maintenance role.
CREATE OR REPLACE FUNCTION audit_events_immutable() RETURNS trigger LANGUAGE plpgsql AS
$$ BEGIN
  IF TG_OP = 'DELETE' AND TG_LEVEL = 'ROW' AND current_user = 'amos_maintenance' THEN RETURN OLD; END IF;
  RAISE EXCEPTION 'audit_events is append-only';
END $$;
--> statement-breakpoint
ALTER TABLE retention_settings ADD CONSTRAINT retention_settings_bounds_chk CHECK (audit_days BETWEEN 365 AND 3650 AND ai_usage_days BETWEEN 400 AND 3650 AND conversation_days BETWEEN 7 AND 3650 AND notification_days BETWEEN 7 AND 3650 AND (knowledge_days IS NULL OR knowledge_days BETWEEN 30 AND 3650));
