-- Run ONCE per database cluster by an administrator with CREATEROLE (not by the application).
--   psql "$ADMIN_DATABASE_URL" -v app_password="$SYNODOS_APP_DB_PASSWORD" -f scripts/db/create-app-role.sql
-- Then run migrations (pnpm db:migrate with DATABASE_MIGRATION_URL); they apply the grants.
-- The runtime DATABASE_URL must use this role. It must NOT be a superuser, owner or BYPASSRLS role.
SELECT format('CREATE ROLE synodos_app LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS', :'app_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'synodos_app') \gexec
