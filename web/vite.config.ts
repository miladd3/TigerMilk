import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  plugins: [vue()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      '@shared': fileURLToPath(new URL('../shared', import.meta.url)),
    },
  },
  server: {
    proxy: {
      '/html': `http://127.0.0.1:${process.env.PORT ?? 4317}`,
      '/api': {
        target: `http://127.0.0.1:${process.env.PORT ?? 4317}`,
        // Vite's proxy rewrites Host to the target, but the browser's Origin stays the Vite host, so the
        // server's Origin/Host check refused every write. Forward the browser's own Host instead.
        configure: (proxy) => proxy.on('proxyReq', (proxyReq, req) => req.headers.host && proxyReq.setHeader('host', req.headers.host)),
      },
    },
  },
})
