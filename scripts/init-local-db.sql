-- Docker first-boot initialisation for LOCAL development only (runs as the container superuser).
-- Creates the disposable test databases and the least-privilege runtime role with a local placeholder
-- password. Staging/production never use this file: an administrator runs scripts/db/create-app-role.sql
-- with a secret password from the platform secret manager.
CREATE DATABASE synodos_test OWNER synodos;
CREATE DATABASE synodos_e2e OWNER synodos;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'synodos_app') THEN
    CREATE ROLE synodos_app LOGIN PASSWORD 'synodos_app_local' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
END $$;
