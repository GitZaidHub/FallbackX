import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {defineConfig} from 'vitest/config';

const rootDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@fallbackx/shared': path.resolve(rootDir, 'packages/shared/src/index.ts'),
      '@fallbackx/config': path.resolve(rootDir, 'packages/config/src/index.ts'),
      '@fallbackx/database': path.resolve(rootDir, 'packages/database/src/index.ts'),
      '@fallbackx/cache': path.resolve(rootDir, 'packages/cache/src/index.ts'),
      '@fallbackx/core': path.resolve(rootDir, 'packages/core/src/index.ts'),
      '@fallbackx/providers': path.resolve(rootDir, 'packages/providers/src/index.ts'),
      '@fallbackx/rate-limiter': path.resolve(rootDir, 'packages/rate-limiter/src/index.ts'),
      '@fallbackx/usage': path.resolve(rootDir, 'packages/usage/src/index.ts'),
    },
  },
  test: {
    environment: 'node',
    globals: false,
    include: ['tests/**/*.test.ts'],
    clearMocks: true,
    restoreMocks: true,
    testTimeout: 10000,
  },
});
