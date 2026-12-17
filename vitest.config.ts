import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node',
    maxWorkers: 2,
    cache: false,
    coverage: {
      provider: 'v8',
      include: ['apps/**/*.{ts,tsx}', 'packages/**/*.{ts,tsx}', 'scripts/**/*.mjs'],
      exclude: [
        '**/*.test.{ts,tsx,mjs}',
        '**/*.test-utils.{ts,tsx}',
        '**/testkit*.ts',
        '**/testing.ts',
        '**/*.d.ts',
        '**/.next/**',
        '**/dist/**',
      ],
      reporter: ['text-summary', 'json-summary', 'html', 'lcov'],
      reportsDirectory: 'coverage',
      thresholds: { lines: 90, statements: 90, functions: 90, branches: 80 },
    },
  },
})
