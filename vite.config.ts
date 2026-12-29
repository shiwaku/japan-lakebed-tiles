import { defineConfig } from 'vite'

export default defineConfig({
  root: 'viewer',
  base: './',
  build: {
    // Keep the existing static host and any user-generated PMTiles beside the viewer.
    outDir: '../web',
    emptyOutDir: false,
    target: 'es2022',
    license: { fileName: 'licenses.md' },
    chunkSizeWarningLimit: 1200,
  },
})
