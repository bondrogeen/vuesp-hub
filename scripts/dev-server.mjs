import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { watchFile, unwatchFile } from 'node:fs';
import { spawn } from 'node:child_process';

import { context } from 'esbuild';

const runners = [
  ['server/module-host/module-runner.cjs', 'dist/module-runner.cjs'],
  ['server/modules/scripts/script-runner.cjs', 'dist/script-runner.cjs'],
  ['server/modules/voice/voice-worker.cjs', 'dist/voice-worker.cjs'],
];

const common = {
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  packages: 'external',
  tsconfig: 'tsconfig.json',
  sourcemap: true,
  logLevel: 'info',
};

let child = null;
let shuttingDown = false;
let restartTimer = null;
let chain = Promise.resolve();
let restartQueued = false;

async function copyRunners() {
  for (const [from, to] of runners) {
    await copyFile(from, to);
  }
}

async function writeWrapper() {
  await mkdir('dist/bin', { recursive: true });
  await writeFile(
    'dist/bin/vuesp-hub.js',
    `#!/usr/bin/env node
const { main } = require('../index.cjs');

main().catch(error => {
  console.error('Vuesp hub failed to start:', error);
  process.exit(1);
});
`,
    { mode: 0o755 },
  );
}

function killChild() {
  const proc = child;
  child = null;
  if (!proc || proc.exitCode !== null) return Promise.resolve();
  return new Promise(resolve => {
    const timer = setTimeout(() => {
      try {
        proc.kill('SIGKILL');
      } catch {
        // already gone
      }
    }, 3000);
    proc.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    try {
      proc.kill('SIGTERM');
    } catch {
      clearTimeout(timer);
      resolve();
    }
  });
}

function startChild() {
  const proc = spawn(process.execPath, ['--env-file-if-exists=.env', 'dist/bin/vuesp-hub.js'], {
    cwd: process.cwd(),
    stdio: 'inherit',
  });
  child = proc;
  proc.once('exit', (code, signal) => {
    if (child === proc) child = null;
    if (!shuttingDown && code && code !== 0) {
      console.error(`[dev-server] hub exited with code ${code}${signal ? ` (${signal})` : ''}`);
    }
  });
}

function requestRestart() {
  if (shuttingDown) return;
  restartQueued = true;
  clearTimeout(restartTimer);
  restartTimer = setTimeout(() => {
    chain = chain.then(async () => {
      if (shuttingDown) return;
      if (!restartQueued) return;
      restartQueued = false;
      await killChild();
      if (shuttingDown) return;
      await copyRunners();
      startChild();
    });
  }, 150);
}

const rebuildPlugin = {
  name: 'dev-restart',
  setup(build) {
    build.onEnd(result => {
      if (result.errors.length > 0) {
        console.error('[dev-server] build failed, waiting for changes');
        return;
      }
      requestRestart();
    });
  },
};

const ctx = await context({
  ...common,
  entryPoints: ['src/headless.ts'],
  outfile: 'dist/index.cjs',
  plugins: [rebuildPlugin],
});

await copyRunners();
await writeWrapper();
await ctx.watch();

for (const [from] of runners) {
  watchFile(from, { interval: 300 }, (curr, prev) => {
    if (curr.mtimeMs !== prev.mtimeMs) {
      console.log(`[dev-server] ${from} changed`);
      requestRestart();
    }
  });
}

async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  clearTimeout(restartTimer);
  console.log(`[dev-server] ${signal}, stopping`);
  for (const [from] of runners) {
    unwatchFile(from);
  }
  try {
    await ctx.dispose();
  } catch {
    // ignore
  }
  await chain.catch(() => {});
  await killChild();
  process.exit(0);
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
