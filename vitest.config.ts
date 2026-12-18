import { defineConfig } from 'vitest/config';
import path from 'node:path';

export default defineConfig({
  resolve: {
    alias: {
      '@databridge/shared': path.resolve(__dirname, 'packages/shared/src/index.ts'),
      '@databridge/migration-core': path.resolve(__dirname, 'packages/migration-core/src/index.ts'),
      '@databridge/api': path.resolve(__dirname, 'apps/api/src/app.ts'),
      '@databridge/worker': path.resolve(__dirname, 'apps/worker/src/index.ts')
    }
  },
  test: {
    globals: true,
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      include: ['packages/migration-core/src/**/*.ts', 'packages/shared/src/**/*.ts'],
      exclude: ['**/*.d.ts', '**/index.ts']
    }
  }
});
