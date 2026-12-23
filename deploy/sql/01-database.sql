-- Step 1 of 3, run as a PostgreSQL superuser (once per installation):
--   psql -v ON_ERROR_STOP=1 -v owner_password=... -v backup_password=... -f 01-database.sql
-- Creates the schema-owner login (not a superuser; CREATEROLE so migrations can create the
-- application roles) and the database it owns. Passwords are passed as psql variables and quoted
-- with format(%L), never interpolated into SQL text.
SELECT format('CREATE ROLE amos_owner LOGIN CREATEROLE NOSUPERUSER NOBYPASSRLS PASSWORD %L', :'owner_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'amos_owner') \gexec
SELECT 'CREATE DATABASE amos OWNER amos_owner ENCODING ''UTF8'' TEMPLATE template0'
WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'amos') \gexec
REVOKE ALL ON DATABASE amos FROM PUBLIC;
-- amos_backup: read-only backups. pg_dump must see every row, so this login bypasses RLS but can
-- only read (pg_read_all_data); it cannot change data. Keep its password like any other secret.
SELECT format('CREATE ROLE amos_backup LOGIN NOSUPERUSER BYPASSRLS NOCREATEROLE NOCREATEDB PASSWORD %L', :'backup_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'amos_backup') \gexec
SELECT format('ALTER ROLE amos_backup PASSWORD %L', :'backup_password') \gexec
GRANT pg_read_all_data TO amos_backup;
GRANT CONNECT ON DATABASE amos TO amos_backup;
