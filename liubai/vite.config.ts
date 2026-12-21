import { defineConfig } from 'vite'

export default defineConfig({
  cacheDir: '.vite-cache',
  server: {
    host: '127.0.0.1',
    fs: { strict: false },
    watch: { ignored: ['**/.shots/**', '**/.vite-cache/**'] },
  },
  build: { target: 'es2022', chunkSizeWarningLimit: 2000 },
})
