import { spawn } from 'node:child_process';

const children = [
  ['server', spawn(process.execPath, ['scripts/dev-server.mjs'], { stdio: 'inherit' })],
  [
    'web',
    spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--config', 'vite.web.config.mjs', '--port', '5173'], {
      stdio: 'inherit',
    }),
  ],
];

let shuttingDown = false;

function stop(code) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const [, proc] of children) {
    if (proc.exitCode === null) {
      try {
        proc.kill('SIGTERM');
      } catch {
        // already gone
      }
    }
  }
  setTimeout(() => {
    for (const [, proc] of children) {
      if (proc.exitCode === null) {
        try {
          proc.kill('SIGKILL');
        } catch {
          // already gone
        }
      }
    }
    process.exit(code);
  }, 3000).unref();
}

for (const [name, proc] of children) {
  proc.once('exit', (code, signal) => {
    if (shuttingDown) return;
    console.error(`[dev-hub] ${name} exited (${signal ?? code}), stopping`);
    stop(code ?? 1);
  });
}

process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));

console.log('[dev-hub] UI:  http://localhost:5173');
console.log('[dev-hub] API: http://localhost:8888');
