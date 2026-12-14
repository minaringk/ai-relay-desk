import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  main: {
    resolve: { alias: { '@core': resolve(__dirname, 'src/core') } },
    build: { externalizeDeps: true }
  },
  preload: {
    build: { externalizeDeps: true }
  },
  renderer: {
    resolve: { alias: { '@core': resolve(__dirname, 'src/core') } },
    plugins: [react()]
  }
})
