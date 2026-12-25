#!/usr/bin/env node
/**
 * Builds and signs a desktop release manifest with the Ed25519 private key.
 *
 * The canonical JSON form matches canonicalManifest() in
 * server/modules/update/application/releaseService.ts. Keep both in sync.
 */
import { createHash, createPrivateKey, sign } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const fail = (message) => {
  console.error(`make-manifest: ${message}`);
  process.exit(1);
};

const { values } = parseArgs({
  options: {
    platform: { type: 'string' },
    artifact: { type: 'string' },
    url: { type: 'string' },
    'notes-url': { type: 'string' },
    version: { type: 'string' },
    out: { type: 'string' },
    help: { type: 'boolean', short: 'h', default: false },
  },
});

if (values.help) {
  console.log(`Usage: node scripts/release/make-manifest.mjs [options]

Required (or env PLATFORM / ARTIFACT / URL):
  --platform <platform>  Manifest platform, e.g. linux-x64, win32-x64, darwin-arm64
  --artifact <path>      Built artifact file (sha256 and size are computed)
  --url <url>            Public download URL of the artifact

Optional:
  --version <version>    App version (default: package.json version or env VERSION)
  --notes-url <url>      Release notes URL (or env NOTES_URL)
  --out <path>           Output manifest path (default: manifest-<platform>.json or env OUT)

Environment:
  UPDATE_SIGNING_KEY     Ed25519 private key PEM or path to it (required)
`);
  process.exit(0);
}

const platform = (values.platform ?? process.env.PLATFORM ?? '').trim();
if (!platform) fail('--platform is required');
if (!/^[a-z0-9]+-[a-z0-9]+$/i.test(platform)) fail(`invalid platform: ${platform}`);

const artifactValue = values.artifact ?? process.env.ARTIFACT;
if (!artifactValue) fail('--artifact is required');
const artifactPath = path.resolve(artifactValue);
if (!existsSync(artifactPath) || !statSync(artifactPath).isFile()) fail(`artifact not found: ${artifactPath}`);

const url = (values.url ?? process.env.URL ?? '').trim();
if (!url) fail('--url is required');
try {
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') fail(`--url must be HTTP(S): ${url}`);
} catch {
  fail(`invalid --url: ${url}`);
}

const notesUrl = (values['notes-url'] ?? process.env.NOTES_URL ?? '').trim() || undefined;
const version = (values.version ?? process.env.VERSION ?? '').trim()
  || JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).version;
if (!version) fail('version is empty');

const keySource = (process.env.UPDATE_SIGNING_KEY ?? '').trim();
if (!keySource) {
  fail('UPDATE_SIGNING_KEY is required: set it to an Ed25519 private key PEM or a path to the key file');
}
let keyPem;
if (keySource.includes('-----BEGIN')) {
  keyPem = keySource.replace(/\\n/g, '\n');
} else {
  const keyPath = path.resolve(keySource);
  if (!existsSync(keyPath)) fail(`signing key file not found: ${keyPath}`);
  keyPem = readFileSync(keyPath, 'utf8');
}

let privateKey;
try {
  privateKey = createPrivateKey(keyPem);
} catch (error) {
  fail(`invalid UPDATE_SIGNING_KEY: ${error instanceof Error ? error.message : String(error)}`);
}
if (privateKey.asymmetricKeyType !== 'ed25519') fail(`UPDATE_SIGNING_KEY must be an Ed25519 key, got ${privateKey.asymmetricKeyType}`);

const canonical = (value) => {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, item]) => [key, canonical(item)]),
    );
  }
  return value;
};

const canonicalManifest = (manifest) => {
  const { signature: _signature, ...rest } = manifest;
  return JSON.stringify(canonical(rest));
};

const artifact = readFileSync(artifactPath);
const sha256 = createHash('sha256').update(artifact).digest('hex');
const size = statSync(artifactPath).size;

const manifest = {
  appVersion: version,
  channel: 'stable',
  releasedAt: new Date().toISOString(),
  platform,
  url,
  sha256,
  size,
  dataSchema: 1,
  moduleApiVersion: 1,
  cloudProtocol: 1,
  ...(notesUrl ? { notesUrl } : {}),
  signature: '',
};
manifest.signature = sign(null, Buffer.from(canonicalManifest(manifest)), privateKey).toString('base64');

const outPath = path.resolve(values.out ?? process.env.OUT ?? `manifest-${platform}.json`);
mkdirSync(path.dirname(outPath), { recursive: true });
writeFileSync(outPath, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o644 });

console.log(`Manifest written to ${outPath}`);
console.log(`  version: ${version}`);
console.log(`  platform: ${platform}`);
console.log(`  size: ${size}`);
console.log(`  sha256: ${sha256}`);
