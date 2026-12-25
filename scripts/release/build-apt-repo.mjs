#!/usr/bin/env node
/**
 * Builds a static Debian/Ubuntu APT repository for vuesp-hub.
 *
 * Output layout (under --out, default ./apt-publish):
 *   apt/pool/main/v/vuesp-hub/<debs>
 *   apt/dists/stable/Release
 *   apt/dists/stable/InRelease            (when signed)
 *   apt/dists/stable/Release.gpg          (when signed)
 *   apt/dists/stable/main/binary-amd64/Packages
 *   apt/dists/stable/main/binary-amd64/Packages.gz
 *   apt/dists/stable/main/binary-amd64/Release
 *
 * Existing pool files are preserved, so the repository can be rebuilt with
 * newer releases while keeping older versions available.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { gzipSync } from 'node:zlib';

const fail = (message) => {
  console.error(`build-apt-repo: ${message}`);
  process.exit(1);
};

const { values, positionals } = parseArgs({
  options: {
    out: { type: 'string', default: 'apt-publish' },
    deb: { type: 'string', multiple: true },
    help: { type: 'boolean', short: 'h', default: false },
  },
  allowPositionals: true,
});

if (values.help) {
  console.log(`Usage: node scripts/release/build-apt-repo.mjs [options] <deb-or-dir...>

Options:
  --out <dir>     Publish directory that receives the apt/ tree
                  (default: apt-publish)
  --deb <path>    Another .deb file or directory to include (repeatable)

Environment:
  APT_GPG_PRIVATE_KEY   ASCII-armored private key to import for signing
  APT_GPG_KEY_ID        Existing key id/fingerprint in the gpg keyring
  APT_GPG_PASSPHRASE    Optional passphrase for the signing key

Without APT_GPG_PRIVATE_KEY / APT_GPG_KEY_ID the repository stays unsigned
(use the apt source with [trusted=yes]).
`);
  process.exit(0);
}

const POOL_RELATIVE = 'pool/main/v/vuesp-hub';
const DIST_RELATIVE = 'dists/stable';
const BINARY_RELATIVE = `${DIST_RELATIVE}/main/binary-amd64`;
const FIELD_ORDER = [
  'Package',
  'Version',
  'Architecture',
  'Section',
  'Priority',
  'Maintainer',
  'Installed-Size',
  'Depends',
  'Pre-Depends',
  'Recommends',
  'Suggests',
  'Conflicts',
  'Breaks',
  'Replaces',
  'Provides',
  'Enhances',
  'Homepage',
  'Description',
];
const OVERRIDDEN_FIELDS = new Set(['filename', 'size', 'sha256', 'md5sum', 'sha1', 'sha512', 'status']);

const walkDebs = (input) => {
  const resolved = path.resolve(input);
  if (!existsSync(resolved)) fail(`path not found: ${resolved}`);
  const info = statSync(resolved);
  if (info.isFile()) {
    if (!resolved.toLowerCase().endsWith('.deb')) fail(`not a .deb file: ${resolved}`);
    return [resolved];
  }
  if (!info.isDirectory()) return [];
  return readdirSync(resolved, { withFileTypes: true })
    .flatMap((entry) => {
      const child = path.join(resolved, entry.name);
      if (entry.isDirectory()) return walkDebs(child);
      return entry.isFile() && entry.name.toLowerCase().endsWith('.deb') ? [child] : [];
    })
    .sort();
};

const inputs = [...(values.deb ?? []), ...positionals];
if (inputs.length === 0) fail('no .deb files or directories given');
const newDebs = [...new Set(inputs.flatMap(walkDebs))];
if (newDebs.length === 0) fail('no .deb files found in the provided paths');

const checkCommand = (command, args, message) => {
  const result = spawnSync(command, args, { encoding: 'utf8' });
  if (result.error) fail(message);
  return result;
};
checkCommand('dpkg-deb', ['--version'], 'dpkg-deb is required to read package metadata (install dpkg)');

const outRoot = path.resolve(values.out);
const aptRoot = path.join(outRoot, 'apt');
const poolDir = path.join(aptRoot, POOL_RELATIVE);
const binaryDir = path.join(aptRoot, BINARY_RELATIVE);
const distDir = path.join(aptRoot, DIST_RELATIVE);
mkdirSync(poolDir, { recursive: true });
mkdirSync(binaryDir, { recursive: true });

for (const file of newDebs) {
  const destination = path.join(poolDir, path.basename(file));
  if (path.resolve(file) !== destination) copyFileSync(file, destination);
}

const poolDebs = readdirSync(poolDir, { withFileTypes: true })
  .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.deb'))
  .map((entry) => entry.name)
  .sort((left, right) => left.localeCompare(right));
if (poolDebs.length === 0) fail(`no packages in ${poolDir}`);

const parseControl = (text) => {
  const fields = [];
  for (const line of text.replace(/\r\n/g, '\n').split('\n')) {
    if (!line.trim()) continue;
    if (/^[ \t]/.test(line)) {
      if (fields.length) fields[fields.length - 1].lines.push(line);
      continue;
    }
    const colon = line.indexOf(':');
    if (colon === -1) continue;
    fields.push({ name: line.slice(0, colon).trim(), lines: [line.slice(colon + 1).trimStart()] });
  }
  return fields;
};

const formatField = ({ name, lines }) => `${name}: ${lines[0]}${lines.length > 1 ? `\n${lines.slice(1).join('\n')}` : ''}`;

const stanzas = [];
for (const filename of poolDebs) {
  const filePath = path.join(poolDir, filename);
  const result = spawnSync('dpkg-deb', ['-f', filePath], { encoding: 'utf8' });
  if (result.error) fail(`dpkg-deb failed for ${filename}: ${result.error.message}`);
  if (result.status !== 0) fail(`dpkg-deb failed for ${filename}: ${result.stderr.trim()}`);

  const fields = parseControl(result.stdout);
  const byName = new Map(fields.map((field) => [field.name, field]));
  const known = new Set(FIELD_ORDER);
  const ordered = [];
  for (const name of FIELD_ORDER) {
    const field = byName.get(name);
    if (field) ordered.push(formatField(field));
  }
  for (const field of fields) {
    if (known.has(field.name) || OVERRIDDEN_FIELDS.has(field.name.toLowerCase())) continue;
    ordered.push(formatField(field));
  }

  const content = readFileSync(filePath);
  const sha256 = createHash('sha256').update(content).digest('hex');
  ordered.push(`Filename: ${POOL_RELATIVE}/${filename}`);
  ordered.push(`Size: ${content.length}`);
  ordered.push(`SHA256: ${sha256}`);
  stanzas.push(`${ordered.join('\n')}\n`);
}

const packages = Buffer.from(stanzas.join('\n'), 'utf8');
const packagesGz = gzipSync(packages, { level: 9 });
const packagesPath = path.join(binaryDir, 'Packages');
const packagesGzPath = path.join(binaryDir, 'Packages.gz');
writeFileSync(packagesPath, packages);
writeFileSync(packagesGzPath, packagesGz);

const checksumLine = (relativePath, buffer) =>
  ` ${createHash('sha256').update(buffer).digest('hex')} ${buffer.length} ${relativePath}`;

const releaseContent = [
  'Origin: Vuesp Hub',
  'Label: Vuesp Hub',
  'Suite: stable',
  'Codename: stable',
  'Architectures: amd64',
  'Components: main',
  `Date: ${new Date().toUTCString()}`,
  'SHA256:',
  checksumLine('main/binary-amd64/Packages', packages),
  checksumLine('main/binary-amd64/Packages.gz', packagesGz),
  '',
].join('\n');
const releasePath = path.join(distDir, 'Release');
writeFileSync(releasePath, releaseContent);

const binaryRelease = [
  'Archive: stable',
  'Component: main',
  'Origin: Vuesp Hub',
  'Label: Vuesp Hub',
  'Architecture: amd64',
  '',
].join('\n');
writeFileSync(path.join(binaryDir, 'Release'), binaryRelease);

const signRelease = () => {
  const keyIdEnv = (process.env.APT_GPG_KEY_ID ?? '').trim();
  const privateKeyEnv = (process.env.APT_GPG_PRIVATE_KEY ?? '').trim();
  const shouldSign = Boolean(keyIdEnv || privateKeyEnv);
  const releaseDetached = path.join(distDir, 'Release.gpg');
  const inRelease = path.join(distDir, 'InRelease');

  if (!shouldSign) {
    for (const file of [releaseDetached, inRelease]) {
      if (existsSync(file)) unlinkSync(file);
    }
    return false;
  }

  const gpgCheck = spawnSync('gpg', ['--version'], { encoding: 'utf8' });
  if (gpgCheck.error) fail('gpg is required for signing the APT repository but was not found');

  let gnupgHome;
  try {
    const env = { ...process.env };
    if (privateKeyEnv) {
      gnupgHome = mkdtempSync(path.join(tmpdir(), 'vuesp-apt-gpg-'));
      chmodSync(gnupgHome, 0o700);
      env.GNUPGHOME = gnupgHome;
      const imported = spawnSync('gpg', ['--batch', '--yes', '--import'], {
        encoding: 'utf8',
        env,
        input: `${privateKeyEnv.replace(/\\n/g, '\n')}\n`,
      });
      if (imported.status !== 0) fail(`gpg key import failed: ${(imported.stderr || '').trim()}`);
    }

    let keyId = keyIdEnv;
    if (!keyId) {
      const listed = spawnSync('gpg', ['--batch', '--with-colons', '--list-secret-keys'], { encoding: 'utf8', env });
      if (listed.status !== 0) fail(`gpg key lookup failed: ${(listed.stderr || '').trim()}`);
      const fingerprintLine = listed.stdout.split('\n').find((line) => line.startsWith('fpr:'));
      if (!fingerprintLine) fail('no secret GPG key found; set APT_GPG_KEY_ID or APT_GPG_PRIVATE_KEY');
      keyId = fingerprintLine.split(':')[9];
    }

    const passphrase = process.env.APT_GPG_PASSPHRASE;
    const passArgs = passphrase ? ['--pinentry-mode', 'loopback', '--passphrase-fd', '0'] : [];
    const input = passphrase ? `${passphrase}\n` : undefined;
    const commonArgs = ['--batch', '--yes', '--local-user', keyId, ...passArgs];

    const detached = spawnSync(
      'gpg',
      [...commonArgs, '--armor', '--detach-sign', '--output', 'Release.gpg', 'Release'],
      { cwd: distDir, encoding: 'utf8', env, input },
    );
    if (detached.status !== 0) fail(`gpg Release.gpg signing failed: ${(detached.stderr || '').trim()}`);

    const clearsigned = spawnSync(
      'gpg',
      [...commonArgs, '--clearsign', '--output', 'InRelease', 'Release'],
      { cwd: distDir, encoding: 'utf8', env, input },
    );
    if (clearsigned.status !== 0) fail(`gpg InRelease signing failed: ${(clearsigned.stderr || '').trim()}`);
    return true;
  } finally {
    if (gnupgHome) rmSync(gnupgHome, { recursive: true, force: true });
  }
};

const signed = signRelease();

console.log(`APT repository built at ${aptRoot}`);
console.log(`  packages: ${poolDebs.length} (${poolDebs.join(', ')})`);
console.log(`  Packages: ${path.relative(outRoot, packagesPath)}`);
console.log(`  Release: ${path.relative(outRoot, releasePath)} (${signed ? 'signed' : 'unsigned'})`);
