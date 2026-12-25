import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const templatePath = path.join(rootDir, 'resources/linux/com.vuesp.hub.metainfo.xml');
const packagePath = path.join(rootDir, 'package.json');

function runDpkgDeb(args) {
  try {
    return execFileSync('dpkg-deb', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (error) {
    if (error.code === 'ENOENT') {
      throw new Error('dpkg-deb is required to patch Debian packages but was not found in PATH');
    }
    const details = error.stderr?.trim() || error.message;
    throw new Error(`dpkg-deb ${args[0]} failed: ${details}`);
  }
}

export async function patchDeb(debPath) {
  if (!debPath.endsWith('.deb')) return false;

  const [template, packageJson] = await Promise.all([readFile(templatePath, 'utf8'), readFile(packagePath, 'utf8')]);
  const { version } = JSON.parse(packageJson);
  const date = new Date().toISOString().slice(0, 10);
  const metainfo = template.replaceAll('{{VERSION}}', version).replaceAll('{{DATE}}', date);
  const workDir = await mkdtemp(path.join(tmpdir(), 'vuesp-hub-deb-'));
  const outputPath = `${debPath}.tmp-${process.pid}`;

  try {
    runDpkgDeb(['-R', debPath, workDir]);
    const metainfoDir = path.join(workDir, 'usr/share/metainfo');
    await mkdir(metainfoDir, { recursive: true, mode: 0o755 });
    await writeFile(path.join(metainfoDir, 'com.vuesp.hub.metainfo.xml'), metainfo, { encoding: 'utf8', mode: 0o644 });
    runDpkgDeb(['--root-owner-group', '-Zxz', '-b', workDir, outputPath]);
    await rename(outputPath, debPath);
  } finally {
    await rm(outputPath, { force: true });
    await rm(workDir, { recursive: true, force: true });
  }

  return true;
}

export async function patchDebResults(makeResults = []) {
  const debPaths = makeResults.flatMap(result => result.artifacts ?? []).filter(artifact => typeof artifact === 'string' && artifact.endsWith('.deb'));
  for (const debPath of debPaths) {
    await patchDeb(debPath);
  }
  return debPaths;
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  try {
    let patched = 0;
    for (const debPath of process.argv.slice(2)) {
      if (await patchDeb(debPath)) patched += 1;
    }
    console.log(`Patched ${patched} Debian package(s).`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
