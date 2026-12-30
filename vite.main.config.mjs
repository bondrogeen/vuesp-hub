import { fileURLToPath, URL } from 'node:url';
import { defineConfig } from 'vite';
import { copyFileSync, existsSync, readFileSync } from 'node:fs';

const root = fileURLToPath(new URL('.', import.meta.url)).replace(/\/$/, '');
const updatePublicKeyPath = `${root}/resources/update-public-key.pem`;
const updatePublicKey = existsSync(updatePublicKeyPath) ? readFileSync(updatePublicKeyPath, 'utf8') : '';

/** Runners are plain CJS files; copy them next to the bundled main process. */
const copyRunners = {
  name: 'copy-runners',
  closeBundle() {
    copyFileSync('server/module-host/module-runner.cjs', '.vite/build/module-runner.cjs');
    copyFileSync('server/modules/scripts/script-runner.cjs', '.vite/build/script-runner.cjs');
    copyFileSync('server/modules/voice/voice-worker.cjs', '.vite/build/voice-worker.cjs');
  },
};

export default defineConfig({
  plugins: [copyRunners],
  define: {
    __VUESP_UPDATE_MANIFEST_TEMPLATE__: JSON.stringify(
      'https://github.com/bondrogeen/vuesp-hub/releases/latest/download/manifest-__PLATFORM__-__ARCH__.json',
    ),
    __VUESP_UPDATE_PUBLIC_KEY__: JSON.stringify(updatePublicKey),
  },
  resolve: {
    alias: {
      '@server': `${root}/server`,
      '@shared': `${root}/server/shared`,
      '@core': `${root}/core`,
      '@root': root,
    },
  },
  build: {
    rollupOptions: {
      external: ['serialport', '@serialport/bindings-cpp', 'bufferutil', 'utf-8-validate', 'ffmpeg-static'],
      output: {
        assetFileNames: 'assets/[name][extname]',
      },
    },
  },
});
