import { resolve } from 'node:path'
import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'electron-vite'

export default defineConfig({
  main: {
    build: {
      outDir: 'dist/main',
      rollupOptions: {
        input: { index: resolve('src/main/index.ts') },
        external: [/^@(?:google|aws-sdk|smithy)\//],
        output: { format: 'cjs', entryFileNames: '[name].cjs', chunkFileNames: 'chunks/[name]-[hash].cjs' }
      }
    }
  },
  preload: {
    build: {
      outDir: 'dist/preload',
      rollupOptions: {
        input: { index: resolve('src/preload/index.ts'), accounts: resolve('src/preload/accounts.ts'), extensions: resolve('src/preload/extensions.ts') },
        output: { format: 'cjs', entryFileNames: '[name].cjs' }
      }
    }
  },
  renderer: {
    plugins: [vue()],
    resolve: { alias: { '@': resolve('src/renderer/src') } },
    build: { outDir: 'dist/renderer' }
  }
})
