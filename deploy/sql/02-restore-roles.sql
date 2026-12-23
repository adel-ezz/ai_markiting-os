-- Restore path only (instead of a fresh `db:migrate`), run as a PostgreSQL superuser on the target
-- cluster after 01-database.sql and before pg_restore. Recreates the cluster-wide NOLOGIN roles a
-- dump references (roles are not part of pg_dump) and the owner's admin rights over them, exactly as
-- the migrations left them on the original installation.
SELECT format('CREATE ROLE %I NOLOGIN', r) FROM unnest(ARRAY['amos_app', 'amos_maintenance', 'amos_license']) AS r
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) \gexec
GRANT amos_app, amos_maintenance, amos_license TO amos_owner WITH ADMIN OPTION;
