import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  build: {
    outDir: 'bundle',
    emptyOutDir: true,
    target: 'es2022',
    sourcemap: false,
    rollupOptions: {
      external: ['/static/anna-apps/_sdk/latest/index.js'],
    },
  },
});
