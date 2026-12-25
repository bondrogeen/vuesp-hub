#!/usr/bin/env node
/**
 * Generates the Ed25519 release manifest keypair.
 *
 * The public key is written into the repository (resources/update-public-key.pem)
 * and is embedded into the desktop build. The private key is written outside
 * the repository and is used only by the release workflow.
 */
import { generateKeyPairSync } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DEFAULT_PRIVATE_KEY_PATH = '/home/brg/vuesp-hub-release/update-signing-key.pem';

const { values } = parseArgs({
  options: {
    'private-key': { type: 'string' },
    out: { type: 'string' },
    'public-key': { type: 'string' },
    force: { type: 'boolean', default: false },
    help: { type: 'boolean', short: 'h', default: false },
  },
});

if (values.help) {
  console.log(`Usage: node scripts/release/generate-keys.mjs [options]

Options:
  --private-key <path>  Private key path (default: $UPDATE_SIGNING_KEY_PATH or
                        ${DEFAULT_PRIVATE_KEY_PATH})
  --out <path>          Alias for --private-key
  --public-key <path>   Public key path (default: resources/update-public-key.pem)
  --force               Overwrite existing key files
`);
  process.exit(0);
}

const fail = (message) => {
  console.error(`generate-keys: ${message}`);
  process.exit(1);
};

const privateKeyPath = path.resolve(
  values['private-key'] ?? values.out ?? process.env.UPDATE_SIGNING_KEY_PATH ?? DEFAULT_PRIVATE_KEY_PATH,
);
const publicKeyPath = path.resolve(values['public-key'] ?? path.join(root, 'resources', 'update-public-key.pem'));

if (privateKeyPath === publicKeyPath) fail('private and public key paths must differ');

if (!values.force) {
  for (const file of [privateKeyPath, publicKeyPath]) {
    if (existsSync(file)) {
      fail(`${file} already exists; pass --force to rotate the keypair`);
    }
  }
}

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const publicPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

mkdirSync(path.dirname(privateKeyPath), { recursive: true, mode: 0o700 });
writeFileSync(privateKeyPath, privatePem, { mode: 0o600 });
chmodSync(privateKeyPath, 0o600);

mkdirSync(path.dirname(publicKeyPath), { recursive: true });
writeFileSync(publicKeyPath, publicPem, { mode: 0o644 });

console.log(`Public key written to ${publicKeyPath}`);
console.log(`Private key written to ${privateKeyPath} (chmod 600, keep outside the repository)`);
