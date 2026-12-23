import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { INSTANCES, stagingEnv } from './settings';

const REPO = fileURLToPath(new URL('../../..', import.meta.url));
const ROUTE = join(REPO, 'apps/web/.next/server/app/api/[...path]');

// A serverless host receives only the files in the build trace. A local server finds missing ones in the
// repository, so no other test notices an incomplete package (`pg` was once packaged without `pg-types`).
test('the embedded API starts from the traced files alone', () => {
  const { files } = JSON.parse(readFileSync(join(ROUTE, 'route.js.nft.json'), 'utf8')) as {
    files: string[];
  };
  const root = mkdtempSync(join(tmpdir(), 'synodos-package-'));
  try {
    for (const file of files) {
      const source = resolve(ROUTE, file);
      const target = join(root, relative(REPO, source));
      mkdirSync(dirname(target), { recursive: true });
      const stat = lstatSync(source);
      if (stat.isSymbolicLink()) symlinkSync(readlinkSync(source), target);
      else if (stat.isFile()) copyFileSync(source, target);
    }
    const out = execFileSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `const { createFetchHandler } = await import(process.env.API_EMBEDDED_MODULE);
         const handler = createFetchHandler();
         const res = await handler(new Request('http://synodos-api.internal/health/ready', {
           headers: { 'x-synodos-proxy-auth': process.env.INTERNAL_PROXY_SECRET },
         }));
         console.log('status', res.status);
         await handler.close();`,
      ],
      {
        cwd: root,
        encoding: 'utf8',
        env: {
          PATH: process.env.PATH,
          NODE_ENV: 'production',
          ...stagingEnv(INSTANCES.A.origin, join(root, 'apps/api/dist/serverless.js')),
        },
      },
    );
    expect(out).toContain('status 200');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
