-- LOCAL/TEST CLUSTERS ONLY. Run once as a superuser:
--   psql -v owner=synodos -f scripts/db/create-test-roles.sql
-- Creates NOLOGIN roles used by the integration tests to emulate Supabase's Data API roles and a role
-- that inherits the schema owner's rights. Never run against staging or production.
SELECT 'CREATE ROLE anon NOLOGIN' WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') \gexec
SELECT 'CREATE ROLE authenticated NOLOGIN' WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') \gexec
SELECT 'CREATE ROLE service_role NOLOGIN' WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') \gexec
SELECT format('CREATE ROLE synodos_owner_member LOGIN PASSWORD %L IN ROLE %I', 'synodos_owner_member_local', :'owner')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'synodos_owner_member') \gexec
