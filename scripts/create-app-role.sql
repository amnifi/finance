-- Creates the least-privilege login role finance_app for the application.
--
-- docker-compose.prod.yml runs it on every deploy, after migrations, with the
-- password from POSTGRES_APP_PASSWORD. To run it by hand, as the superuser
-- (which owns the database and its tables):
--
--   APP_PASSWORD='...' psql "$SUPERUSER_URL" -f scripts/create-app-role.sql
--
-- The password is set on every run, so rerunning rotates it.
--
-- What the role may do: connect to finance; read and write the rows of
-- every table in public; use the sequences those tables draw ids from; use
-- the public schema, where the pgvector extension lives. It may not create
-- objects, alter tables, or drop anything. The drizzle migration bookkeeping
-- table lives in its own schema and is not granted.
--
-- Migrations must keep running as the superuser; the web app and the worker
-- connect as finance_app.
--
-- Default privileges below apply to objects later created by the role that
-- runs this script. Run it as the migration owner so future migrations'
-- tables are granted automatically.

\getenv app_password APP_PASSWORD

-- 1. Create the role once; the ALTER below sets its attributes and password.
SELECT 'CREATE ROLE finance_app LOGIN'
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'finance_app')
\gexec

ALTER ROLE finance_app WITH
  LOGIN
  NOSUPERUSER
  NOCREATEDB
  NOCREATEROLE
  NOREPLICATION
  NOBYPASSRLS
  PASSWORD :'app_password';

-- 2. Connect to the database and use the public schema (pgvector lives here).
--    Usage only: the role cannot create anything in public.
GRANT CONNECT ON DATABASE finance TO finance_app;
GRANT USAGE ON SCHEMA public TO finance_app;

-- 3. Row access on every existing table and sequence.
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO finance_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO finance_app;

-- 4. The same for tables and sequences created later by this role.
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO finance_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO finance_app;
