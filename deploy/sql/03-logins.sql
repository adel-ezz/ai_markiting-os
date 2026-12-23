-- Step 3 of 3, run as amos_owner after `db:migrate` (step 2) created amos_app / amos_maintenance:
--   psql -v ON_ERROR_STOP=1 -v api_password=... -v maint_password=... -d amos -f 03-logins.sql
-- amos_api: the API's login (member of amos_app only; RLS applies; startup check verifies this).
-- amos_maint: retention purge and key rotation (adds amos_maintenance). Neither owns tables.
SELECT format('CREATE ROLE amos_api LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB PASSWORD %L', :'api_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'amos_api') \gexec
SELECT format('ALTER ROLE amos_api PASSWORD %L', :'api_password') \gexec
SELECT format('CREATE ROLE amos_maint LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB PASSWORD %L', :'maint_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'amos_maint') \gexec
SELECT format('ALTER ROLE amos_maint PASSWORD %L', :'maint_password') \gexec
GRANT CONNECT ON DATABASE amos TO amos_api, amos_maint;
GRANT amos_app TO amos_api;
GRANT amos_app, amos_maintenance TO amos_maint;
