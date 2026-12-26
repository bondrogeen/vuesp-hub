import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import tailwindcss from '@tailwindcss/vite'
import { fileURLToPath, URL } from 'node:url';
import VueRouter from "vue-router/vite";

const pathPages = fileURLToPath(new URL('./frontend/pages', import.meta.url))
const pathFrontend = fileURLToPath(new URL('./frontend', import.meta.url))

export default defineConfig({
    plugins: [VueRouter({ routesFolder: pathPages }), vue(), tailwindcss()],
    optimizeDeps: {
        exclude: ['vuesp-components'],
    },
    publicDir: fileURLToPath(new URL('./frontend/public', import.meta.url)),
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
    server: {
        allowedHosts: [],
        host: '0.0.0.0',
        proxy: {
            '/api/v1': {
                target: 'http://localhost:8888',
                changeOrigin: true,
            },
            '/proxy': {
                target: 'http://localhost:8888',
                changeOrigin: true,
            },
            '/modules': {
                target: 'http://localhost:8888',
                changeOrigin: true,
            },
            '/ws/': {
                target: 'ws://localhost:8888',
                ws: true,
                changeOrigin: true
            },
        },
    },
});
