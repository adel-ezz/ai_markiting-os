CREATE TABLE "notifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"params" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"link" text DEFAULT '' NOT NULL,
	"read_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "notifications_user_idx" ON "notifications" USING btree ("company_id","user_id","created_at");--> statement-breakpoint
-- Hand-written security section (ADR-0005, ADR-0022): any member's action may notify colleagues in
-- the same company, but only the recipient can read, mark or delete a notification.
GRANT SELECT, INSERT, UPDATE, DELETE ON notifications TO amos_app;
--> statement-breakpoint
ALTER TABLE notifications ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE notifications FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY notifications_insert ON notifications FOR INSERT WITH CHECK (company_id = app_company_id());
--> statement-breakpoint
CREATE POLICY notifications_select ON notifications FOR SELECT USING (company_id = app_company_id() AND user_id = app_user_id());
--> statement-breakpoint
CREATE POLICY notifications_update ON notifications FOR UPDATE USING (company_id = app_company_id() AND user_id = app_user_id()) WITH CHECK (company_id = app_company_id() AND user_id = app_user_id());
--> statement-breakpoint
CREATE POLICY notifications_delete ON notifications FOR DELETE USING (company_id = app_company_id() AND user_id = app_user_id());
