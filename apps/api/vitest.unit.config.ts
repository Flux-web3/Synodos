import { defineConfig } from 'vitest/config';

/**
 * API tests that need no database (test/unit). The main config runs them too; this one exists because the
 * main config's global setup drops and recreates the test databases, which is not always possible or wanted.
 */
export default defineConfig({ test: { include: ['test/unit/**/*.test.ts'] } });
