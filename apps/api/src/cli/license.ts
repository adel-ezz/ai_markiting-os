/**
 * Vendor-side license tooling (docs/LICENSING.md). Not needed on customer installations.
 *
 *   node dist/cli/license.js keygen <private-key-output.pem>
 *       Creates the vendor Ed25519 key pair. Writes the PRIVATE key (mode 0600) to the given path,
 *       which must be outside this repository, and prints the PUBLIC key for src/licensing/vendor-key.ts.
 *   node dist/cli/license.js issue <private-key.pem> <claims.json>
 *       Prints a signed license token for the claims (see licenseClaimsSchema).
 *   node dist/cli/license.js inspect <token-file>
 *       Prints the claims of a token without verifying it (support use).
 */
import { createPrivateKey, generateKeyPairSync, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { licenseClaimsSchema } from '@amos/shared';
import { signLicense } from '../licensing/license-token.js';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');

function fail(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

const [command, a, b] = process.argv.slice(2);

if (command === 'keygen') {
  if (!a) fail('Usage: license keygen <private-key-output.pem>');
  const out = resolve(a);
  if (out.startsWith(`${repoRoot}/`) || out.startsWith(`${repoRoot}\\`))
    fail('Refusing to write the private key inside the repository. Choose a path outside it.');
  if (existsSync(out)) fail('Refusing to overwrite an existing key file.');
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  writeFileSync(out, privateKey.export({ format: 'pem', type: 'pkcs8' }), {
    mode: 0o600,
    flag: 'wx',
  });
  const pub = publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
  process.stdout.write(
    `Private key written to ${out}. Keep it offline and backed up; never commit it.\n` +
      `Public key for src/licensing/vendor-key.ts:\n${pub}\n`,
  );
} else if (command === 'issue') {
  if (!a || !b) fail('Usage: license issue <private-key.pem> <claims.json>');
  const key = createPrivateKey(readFileSync(a, 'utf8'));
  if (key.asymmetricKeyType !== 'ed25519') fail('The private key must be Ed25519.');
  const raw = JSON.parse(readFileSync(b, 'utf8')) as Record<string, unknown>;
  const claims = licenseClaimsSchema.safeParse({
    licenseId: randomUUID(),
    issuedAt: new Date().toISOString(),
    ...raw,
  });
  if (!claims.success) fail(`Invalid claims: ${claims.error.message}`);
  process.stdout.write(`${signLicense(claims.data, key)}\n`);
} else if (command === 'inspect') {
  if (!a) fail('Usage: license inspect <token-file>');
  const body = readFileSync(a, 'utf8').trim().split('.')[1] ?? '';
  process.stdout.write(`${Buffer.from(body, 'base64url').toString('utf8')}\n`);
} else {
  fail('Commands: keygen <out.pem> | issue <key.pem> <claims.json> | inspect <token-file>');
}
