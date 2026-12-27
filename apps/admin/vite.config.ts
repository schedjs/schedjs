import { defineConfig } from 'vite';
import tailwindcss from '@tailwindcss/vite';

// base: './' — the built dist/ must work when hosted under any mount path
// (embedded at /sched/, standalone at /). See requirements:168 п.2.
export default defineConfig({
  base: './',
  plugins: [tailwindcss()],
  esbuild: { jsx: 'automatic' },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
});
