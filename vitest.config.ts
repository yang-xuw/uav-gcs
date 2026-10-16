import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@src': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  test: {
    environment: 'jsdom',
    include: ['test/frontend/**/*.test.{ts,tsx}'],
    benchmark: { include: ['test/benchmarks/**/*.bench.ts'] },
    setupFiles: ['./test/frontend/setup.ts'],
    clearMocks: true,
  },
});
