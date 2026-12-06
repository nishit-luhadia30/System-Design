import { defineConfig } from 'vitest/config';
import path from 'path';

export default defineConfig({
  resolve: {
    alias: {
      '@notifyx/database': path.resolve(__dirname, '../../packages/database/test/runtime.ts'),
    },
  },
  test: {
    environment: 'node',
    testTimeout: 20000,
  },
});
