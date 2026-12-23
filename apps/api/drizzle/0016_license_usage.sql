-- Phase 14 (ADR-0026): license limits need installation-wide counts that RLS hides from amos_app.
-- A dedicated NOLOGIN role owns one SECURITY DEFINER function that returns only aggregate numbers,
-- so the API can enforce limits without any role gaining access to other tenants' rows.
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'amos_license') THEN CREATE ROLE amos_license NOLOGIN; END IF; END $$;
--> statement-breakpoint
GRANT amos_license TO CURRENT_USER;
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO amos_license;
--> statement-breakpoint
GRANT SELECT (id) ON companies TO amos_license;
--> statement-breakpoint
GRANT SELECT (user_id) ON memberships TO amos_license;
--> statement-breakpoint
GRANT SELECT (id, status) ON users TO amos_license;
--> statement-breakpoint
CREATE POLICY companies_license_count ON companies FOR SELECT TO amos_license USING (true);
--> statement-breakpoint
CREATE POLICY memberships_license_count ON memberships FOR SELECT TO amos_license USING (true);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_license_usage(p_user uuid)
RETURNS TABLE (companies integer, seats integer, user_has_seat boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT
    (SELECT count(*)::int FROM public.companies),
    (SELECT count(DISTINCT m.user_id)::int FROM public.memberships m
       JOIN public.users u ON u.id = m.user_id WHERE u.status = 'active'),
    EXISTS (SELECT 1 FROM public.memberships m WHERE m.user_id = p_user)
$$;
--> statement-breakpoint
-- A new owner needs CREATE on the schema at the moment of the transfer (PostgreSQL rule); the
-- right is withdrawn straight after, so amos_license can never create objects.
GRANT CREATE ON SCHEMA public TO amos_license;
--> statement-breakpoint
ALTER FUNCTION app_license_usage(uuid) OWNER TO amos_license;
--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM amos_license;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_license_usage(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_license_usage(uuid) TO amos_app;
