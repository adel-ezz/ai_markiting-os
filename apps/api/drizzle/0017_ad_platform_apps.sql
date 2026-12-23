CREATE TABLE "ad_platform_apps" (
	"platform" text PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"client_id" text NOT NULL,
	"api_version" text NOT NULL,
	"login_customer_id" text DEFAULT '' NOT NULL,
	"secret_key_version" integer NOT NULL,
	"secret_wrapped_key" "bytea" NOT NULL,
	"secret_ciphertext" "bytea" NOT NULL,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ad_connections" ADD COLUMN "identity_id" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "ad_connections" ADD COLUMN "auto_sync" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "ad_connections" ADD COLUMN "last_lead_sync_at" timestamp with time zone;--> statement-breakpoint
-- Global, platform-admin managed (ADR-0028). No company_id: never tenant data. The API reads
-- rows to choose live adapters; writes happen only through the admin endpoint (audited).
GRANT SELECT, INSERT, UPDATE ON ad_platform_apps TO amos_app;--> statement-breakpoint
ALTER TABLE ad_platform_apps ADD CONSTRAINT ad_platform_apps_client_id_len CHECK (char_length(client_id) BETWEEN 1 AND 200);--> statement-breakpoint
ALTER TABLE ad_platform_apps ADD CONSTRAINT ad_platform_apps_api_version_len CHECK (char_length(api_version) BETWEEN 2 AND 10);
