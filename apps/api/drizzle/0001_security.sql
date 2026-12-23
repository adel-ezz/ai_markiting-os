-- Phase 01 security migration (hand-written). See docs/DATABASE_DESIGN.md and ADR-0005.
-- 1. Least-privilege application role. The API executes every transaction as `amos_app`
--    (SET LOCAL ROLE), so RLS applies even if the login user is privileged.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'amos_app') THEN
    CREATE ROLE amos_app NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
  IF NOT pg_has_role(current_user, 'amos_app', 'SET') THEN
    BEGIN
      EXECUTE format('GRANT amos_app TO %I', current_user);
    EXCEPTION WHEN insufficient_privilege THEN
      RAISE EXCEPTION 'Role amos_app exists but % cannot use it', current_user
        USING HINT = format('As a superuser run: GRANT amos_app TO %I;', current_user);
    END;
  END IF;
END
$$;
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO amos_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON users, sessions, companies, memberships, secrets TO amos_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON audit_events TO amos_app;
--> statement-breakpoint
GRANT USAGE ON SEQUENCE audit_events_id_seq TO amos_app;
--> statement-breakpoint
-- 2. Tenant context helpers (set per transaction with set_config(..., true)).
CREATE OR REPLACE FUNCTION app_company_id() RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT NULLIF(current_setting('app.company_id', true), '')::uuid $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_user_id() RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT NULLIF(current_setting('app.user_id', true), '')::uuid $$;
--> statement-breakpoint
-- 3. Row-Level Security. FORCE applies policies to the table owner too. Missing context => no rows.
ALTER TABLE companies ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE companies FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY companies_select ON companies FOR SELECT USING (
  id = app_company_id()
  OR EXISTS (SELECT 1 FROM memberships m WHERE m.company_id = companies.id AND m.user_id = app_user_id())
);
--> statement-breakpoint
CREATE POLICY companies_insert ON companies FOR INSERT WITH CHECK (id = app_company_id());
--> statement-breakpoint
CREATE POLICY companies_update ON companies FOR UPDATE USING (id = app_company_id()) WITH CHECK (id = app_company_id());
--> statement-breakpoint
CREATE POLICY companies_delete ON companies FOR DELETE USING (id = app_company_id());
--> statement-breakpoint
ALTER TABLE memberships ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE memberships FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY memberships_select ON memberships FOR SELECT USING (company_id = app_company_id() OR user_id = app_user_id());
--> statement-breakpoint
CREATE POLICY memberships_write ON memberships FOR ALL USING (company_id = app_company_id()) WITH CHECK (company_id = app_company_id());
--> statement-breakpoint
ALTER TABLE secrets ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE secrets FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY secrets_tenant ON secrets FOR ALL USING (company_id = app_company_id()) WITH CHECK (company_id = app_company_id());
--> statement-breakpoint
ALTER TABLE audit_events ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE audit_events FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY audit_select ON audit_events FOR SELECT USING (company_id = app_company_id());
--> statement-breakpoint
CREATE POLICY audit_insert ON audit_events FOR INSERT WITH CHECK (company_id IS NULL OR company_id = app_company_id());
--> statement-breakpoint
-- 4. Append-only audit log: blocks UPDATE/DELETE for every role, including the owner.
CREATE OR REPLACE FUNCTION audit_events_immutable() RETURNS trigger LANGUAGE plpgsql AS
$$ BEGIN RAISE EXCEPTION 'audit_events is append-only'; END $$;
--> statement-breakpoint
CREATE TRIGGER audit_events_no_update_delete BEFORE UPDATE OR DELETE ON audit_events
FOR EACH ROW EXECUTE FUNCTION audit_events_immutable();
--> statement-breakpoint
CREATE TRIGGER audit_events_no_truncate BEFORE TRUNCATE ON audit_events
FOR EACH STATEMENT EXECUTE FUNCTION audit_events_immutable();
--> statement-breakpoint
-- 5. Domain constraints.
ALTER TABLE memberships ADD CONSTRAINT memberships_role_chk CHECK (role IN ('company_owner','marketing_manager','marketer','creative','analyst','viewer'));
--> statement-breakpoint
ALTER TABLE companies ADD CONSTRAINT companies_autonomy_chk CHECK (autonomy_level BETWEEN 0 AND 3);
--> statement-breakpoint
ALTER TABLE users ADD CONSTRAINT users_email_lower_chk CHECK (email = lower(email));
