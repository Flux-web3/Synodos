// Operator-assisted password recovery for environments without an email provider (zero-cost staging).
//
//   DATABASE_URL=<runtime url> APP_ENV=staging ... pnpm --filter @synodos/api admin:reset-link tester@example.com
//
// Procedure (docs/ops/staging-operations-runbook.md): verify the tester's identity OUT OF BAND first, then
// deliver the printed link OUT OF BAND (never in a public channel). The link is single-use, expires after
// PASSWORD_RESET_TTL_MINUTES, invalidates any earlier link, is stored only as a hash and is audited as
// auth.password_reset_issued_by_operator. It is printed to this terminal only: never logged.
import { IdentityService } from '../auth/service';
import { loadConfig } from '../config';
import { createPool } from '../db/pool';
import { MemoryMailer } from '../mail/mailer';

const email = process.argv[2];
if (!email) {
  console.error('usage: admin:reset-link <email>');
  process.exit(2);
}
const config = loadConfig();
const db = createPool(config);
try {
  const identity = new IdentityService(db, config, new MemoryMailer(false));
  const { link, expiresInMinutes } = await identity.issueOperatorResetLink(email);
  process.stdout.write(`${link}\n(single use; expires in ${expiresInMinutes} minutes)\n`);
} catch (err) {
  console.error((err as Error).message);
  process.exitCode = 1;
} finally {
  await db.end();
}
