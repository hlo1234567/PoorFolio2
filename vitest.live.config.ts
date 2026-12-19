import { defineConfig } from 'vitest/config';

// 需要網路的真實資料驗證 (npm run test:live)
export default defineConfig({
  test: {
    include: ['tests/live/**/*.test.ts'],
    testTimeout: 30000,
  },
});
