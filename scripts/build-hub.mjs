import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';

import { build } from 'esbuild';
import { build as viteBuild } from 'vite';

const rootPackage = JSON.parse(await readFile('package.json', 'utf8'));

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

await rm('dist', { recursive: true, force: true });

await build({
  ...common,
  entryPoints: ['src/headless.ts'],
  outfile: 'dist/index.cjs',
});

await viteBuild({ configFile: 'vite.web.config.mjs', logLevel: 'info' });

await mkdir('dist/web/display', { recursive: true });
for (const file of ['index.html', 'display.css', 'display.js', 'preview.html', 'preview.css', 'preview.js']) {
  await copyFile(`frontend/display/${file}`, `dist/web/display/${file}`);
}

await copyFile('server/module-host/module-runner.cjs', 'dist/module-runner.cjs');
await copyFile('server/modules/scripts/script-runner.cjs', 'dist/script-runner.cjs');
await copyFile('server/modules/voice/voice-worker.cjs', 'dist/voice-worker.cjs');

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

const hubPackage = {
  name: 'vuesp-hub',
  version: rootPackage.version,
  description: 'Local-first Vuesp hub server with web UI and device integrations',
  license: rootPackage.license,
  author: rootPackage.author,
  repository: {
    type: 'git',
    url: 'https://github.com/bondrogeen/vuesp-hub.git',
  },
  main: 'index.cjs',
  bin: {
    'vuesp-hub': 'bin/vuesp-hub.js',
  },
  engines: {
    node: '>=22.13.0',
  },
  files: ['index.cjs', 'index.cjs.map', 'script-runner.cjs', 'module-runner.cjs', 'voice-worker.cjs', 'web', 'bin'],
  dependencies: {
    acorn: rootPackage.dependencies.acorn,
    express: rootPackage.dependencies.express,
    'ffmpeg-static': rootPackage.dependencies['ffmpeg-static'],
    'quickjs-emscripten': rootPackage.dependencies['quickjs-emscripten'],
    serialport: rootPackage.dependencies.serialport,
    'sherpa-onnx-node': rootPackage.dependencies['sherpa-onnx-node'],
    'socket.io': rootPackage.dependencies['socket.io'],
    'vuesp-dashboard-core': rootPackage.dependencies['vuesp-dashboard-core'],
    'vuesp-struct': rootPackage.dependencies['vuesp-struct'],
    tar: rootPackage.dependencies.tar,
    ws: rootPackage.dependencies.ws,
  },
};

await writeFile('dist/package.json', `${JSON.stringify(hubPackage, null, 2)}\n`);
await writeFile(
  'dist/README.md',
  `# vuesp-hub

Local-first Vuesp hub: HTTP API, Socket.IO, device runtime and the browser UI.

## Install

\`\`\`bash
npm install -g vuesp-hub
\`\`\`

## Run

\`\`\`bash
VUESP_SECRET_KEY="long random passphrase" vuesp-hub --port 8888
\`\`\`

Open http://127.0.0.1:8888 in a browser.

The master key encrypts device credentials on disk (AES-256-GCM) and is never
written by the hub. Without it the server still starts, but saving or reading
device credentials is refused with an explicit error.

## Options

- \`--host <address>\` — bind address, default \`127.0.0.1\`
- \`--port <port>\` — HTTP/Socket.IO port, default \`8888\`
- \`--data-dir <path>\` — database and settings directory
- \`--static-dir <path>\` — override the bundled web UI directory
- \`--script-runner <path>\` — override the script runner process
- \`--secret-key <key>\` — master key (alternative to \`VUESP_SECRET_KEY\`)

Data defaults to \`$XDG_DATA_HOME/vuesp-hub\` (\`~/.local/share/vuesp-hub\` on Linux).
The HTTP API is loopback-only by default. LAN access requires a TLS-terminating
reverse proxy; the API itself is authenticated (HttpOnly session cookie).

## Update

\`\`\`bash
vuesp-hub update status --release-root /opt/vuesp-hub --data-dir /var/lib/vuesp-hub
vuesp-hub update check  --manifest https://updates.example/stable.json --public-key /etc/vuesp-hub/update.pub
vuesp-hub update apply  --manifest https://updates.example/stable.json --public-key /etc/vuesp-hub/update.pub
vuesp-hub update apply  --manifest ./stable.json --artifact ./vuesp-hub.tgz --public-key ./update.pub
vuesp-hub update rollback --to 1.0.0
\`\`\`

Updates are Ed25519-signed, verified by SHA-256 and installed into an atomic
\`releases/<version>\` layout with a \`current\` symlink. Stop the service before
\`apply\` unless a supervisor restarts it.

## Environment

- \`VUESP_SECRET_KEY\` — master key for device credentials
- \`VUESP_BACKUP_PASSPHRASE\` — encrypt backups (AES-256-GCM)
- \`VUESP_MODULE_PUBLIC_KEYS\`, \`VUESP_MODULE_ALLOWLIST\`, \`VUESP_MODULE_REQUIRE_SIGNATURE\` — module trust
- \`VUESP_RELEASE_ROOT\`, \`VUESP_UPDATE_MANIFEST_URL\`, \`VUESP_UPDATE_PUBLIC_KEY\` — updates
- \`VUESP_ALLOW_SELF_UPDATE=1\` — allow apply/rollback from the UI (hub restarts)
`,
);
