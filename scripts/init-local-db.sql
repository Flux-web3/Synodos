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
-- Test-only roles used by the integration suite (Supabase Data API emulation and an owner-member role
-- the runtime privilege check must reject). Local placeholders; never created on staging/production.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'synodos_owner_member') THEN
    CREATE ROLE synodos_owner_member LOGIN PASSWORD 'synodos_owner_member_local' IN ROLE synodos;
  END IF;
END $$;
