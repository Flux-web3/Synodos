// Bundles the API and its workspace packages into dist/server.js; npm dependencies stay external.
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
const external = Object.keys(pkg.dependencies ?? {}).filter((d) => !d.startsWith('@synodos/'));

await build({
  entryPoints: [
    'src/server.ts',
    'src/serverless.ts',
    'src/db/migrateCli.ts',
    'src/admin/resetLinkCli.ts',
    'src/admin/stagingGateResetCli.ts',
    'src/admin/killSwitchCli.ts',
    'src/admin/replayCli.ts',
    'src/admin/jobsCli.ts',
    'src/admin/resolutionCli.ts',
    'src/admin/fundamentalScanCli.ts',
    'src/admin/fundamentalAssetCli.ts',
    'src/admin/fundamentalAliasRetireCli.ts',
    'src/worker.ts',
  ],
  outdir: 'dist',
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  sourcemap: true,
  external: [...external, 'decimal.js', 'zod'],
  banner: {
    js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
  },
  logLevel: 'info',
});
