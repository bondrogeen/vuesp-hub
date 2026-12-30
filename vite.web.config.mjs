import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath, URL } from 'node:url';
import VueRouter from 'vue-router/vite';

const pathPages = fileURLToPath(new URL('./frontend/pages', import.meta.url));
const pathFrontend = fileURLToPath(new URL('./frontend', import.meta.url));

export default defineConfig({
  plugins: [VueRouter({ routesFolder: pathPages }), vue(), tailwindcss()],
  optimizeDeps: {
    exclude: ['vuesp-components'],
  },
  resolve: {
    dedupe: ['vue', 'vue-router', 'pinia'],
    alias: {
      '@': pathFrontend,
      '@root': fileURLToPath(new URL('./', import.meta.url)),
      '@shared': fileURLToPath(new URL('./server/shared', import.meta.url)),
      '@server': fileURLToPath(new URL('./server', import.meta.url)),
      '@core': fileURLToPath(new URL('./core', import.meta.url)),
    },
  },
  publicDir: fileURLToPath(new URL('./frontend/public', import.meta.url)),
  server: {
    host: '0.0.0.0',
    allowedHosts: true,
    proxy: {
      '/api/v1': {
        target: 'http://127.0.0.1:8888',
      },
      '/proxy': {
        target: 'http://127.0.0.1:8888',
      },
      '/modules': {
        target: 'http://127.0.0.1:8888',
      },
      '/ws/': {
        target: 'ws://127.0.0.1:8888',
        ws: true,
      },
    },
  },
  build: {
    outDir: 'dist/web',
    emptyOutDir: true,
    target: ['es2019', 'chrome81'],
  },
});
