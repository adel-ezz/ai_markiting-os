ALTER TABLE "intelligence_reports" ADD COLUMN "source" text DEFAULT 'live' NOT NULL;--> statement-breakpoint
ALTER TABLE "intelligence_reports" ADD COLUMN "label" text DEFAULT '' NOT NULL;