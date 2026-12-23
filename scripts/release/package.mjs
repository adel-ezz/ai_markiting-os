#!/usr/bin/env node
/**
 * Builds a self-contained release folder (Phase 14). Run on the TARGET platform after `pnpm build`
 * (native modules such as Argon2 are platform-specific: build Windows releases on Windows).
 *
 *   node scripts/release/package.mjs [outDir]      → release/amos-<version>-<platform>-<arch>/
 *
 * Layout: app/ (API with production node_modules and migrations), web/ (static build),
 * deploy/ (installer scripts and SQL), docs/ (operator docs), MANIFEST.sha256 (integrity list
 * checked by the upgrade script). Contains no secrets, keys or licenses.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const out = resolve(
  process.argv[2] ?? join(root, 'release', `amos-${version}-${process.platform}-${process.arch}`),
);

for (const required of [
  'apps/api/dist/main.js',
  'apps/web/dist/index.html',
  'packages/shared/dist/index.js',
])
  if (!existsSync(join(root, required)))
    throw new Error(`Missing ${required}: run pnpm build first`);
if (existsSync(out)) rmSync(out, { recursive: true });

const pnpm = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
execFileSync(
  pnpm,
  [
    '--filter',
    '@amos/api',
    'deploy',
    '--prod',
    '--legacy',
    '--config.node-linker=hoisted',
    join(out, 'app'),
  ],
  {
    cwd: root,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  },
);
for (const dev of [
  'src',
  'test',
  'scripts',
  'vitest.config.ts',
  'tsconfig.json',
  'tsconfig.build.json',
  'drizzle.config.ts',
])
  rmSync(join(out, 'app', dev), { recursive: true, force: true });

cpSync(join(root, 'apps/web/dist'), join(out, 'web'), { recursive: true });
cpSync(join(root, 'deploy'), join(out, 'deploy'), { recursive: true });
for (const doc of [
  'DEPLOYMENT.md',
  'WINDOWS_DEPLOYMENT.md',
  'SECURITY_OPERATIONS.md',
  'LICENSING.md',
  'TROUBLESHOOTING.md',
  'FOUNDER_CHECKLIST.md',
  'ADMIN_GUIDE.md',
  'USER_GUIDE.md',
])
  if (existsSync(join(root, 'docs', doc))) cpSync(join(root, 'docs', doc), join(out, 'docs', doc));
cpSync(join(root, 'LICENSE'), join(out, 'LICENSE'));
// Double-click entry point for Windows (guided setup, deploy/windows/setup.ps1).
cpSync(join(root, 'deploy/windows/setup.cmd'), join(out, 'Install AI Marketing OS.cmd'));
writeFileSync(join(out, 'VERSION'), `${version}\n`);

const lines = [];
const walk = (dir) => {
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (name !== 'MANIFEST.sha256')
      lines.push(
        `${createHash('sha256').update(readFileSync(p)).digest('hex')}  ${relative(out, p).split(sep).join('/')}`,
      );
  }
};
walk(out);
writeFileSync(join(out, 'MANIFEST.sha256'), `${lines.join('\n')}\n`);
process.stdout.write(`Release ${version}: ${out} (${lines.length} files)\n`);
