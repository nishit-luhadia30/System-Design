import { defineConfig } from 'vitest/config';
import dotenv from 'dotenv';
import path from 'path';

// Load root .env
dotenv.config({ path: path.resolve(__dirname, '../../.env') });
dotenv.config({ path: path.resolve(__dirname, '.env') });

export default defineConfig({
  resolve: {
    alias: {
      '@notifyx/database': path.resolve(__dirname, '../../packages/database/test/runtime.ts'),
      '@notifyx/rate-limit': path.resolve(__dirname, '../../packages/rate-limit/test/mock-runtime.ts'),
    },
  },
  test: {
    environment: 'node',
    env: {
      DATABASE_URL: 'postgresql://test:test@localhost:5432/notifyx',
    },
    testTimeout: 20000,
  },
});
