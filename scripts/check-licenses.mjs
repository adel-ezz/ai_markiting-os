// Fails if any production dependency uses a license incompatible with proprietary distribution.
import { execSync } from 'node:child_process';

const DENY = [
  /\bAGPL/i,
  /\bGPL/i,
  /\bLGPL/i,
  /\bSSPL/i,
  /\bEUPL/i,
  /BUSL|Business Source/i,
  /CC-BY-NC/i,
];
const out = execSync('pnpm licenses list --prod --json', { encoding: 'utf8' });
const byLicense = JSON.parse(out);
const violations = [];
for (const [license, pkgs] of Object.entries(byLicense)) {
  if (DENY.some((re) => re.test(license))) {
    for (const p of pkgs) violations.push(`${p.name}@${p.versions?.join(',') ?? '?'} (${license})`);
  }
}
const total = Object.values(byLicense).reduce((n, p) => n + p.length, 0);
if (violations.length) {
  console.error(`License policy violations:\n  ${violations.join('\n  ')}`);
  process.exit(1);
}
console.log(
  `License check passed: ${total} production packages, licenses: ${Object.keys(byLicense).join(', ')}`,
);
