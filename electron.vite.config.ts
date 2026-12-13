import { resolve } from 'node:path'
import { readFileSync } from 'node:fs'
import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'electron-vite'

const cjs = { format: 'cjs', entryFileNames: 'index.cjs' } as const

export default defineConfig({
  main: {
    plugins: [{
      name: 'quickjs-asset',
      buildStart() {
        this.emitFile({
          type: 'asset', fileName: 'quickjs.wasm',
          source: readFileSync(resolve('node_modules/quickjs-wasi/quickjs.wasm'))
        })
      }
    }],
    build: {
      outDir: 'dist/main',
      rollupOptions: {
        input: { index: resolve('src/main/index.ts'), worker: resolve('src/main/worker.ts') },
        external: [/^@(?:google|aws-sdk|smithy)\//],
        output: { format: 'cjs', entryFileNames: '[name].cjs', chunkFileNames: 'chunks/[name]-[hash].cjs' }
      }
    }
  },
  preload: { build: { outDir: 'dist/preload', rollupOptions: { output: cjs } } },
  renderer: {
    plugins: [vue()],
    resolve: { alias: { '@': resolve('src/renderer/src') } },
    build: { outDir: 'dist/renderer' }
  }
})
