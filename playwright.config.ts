import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './tests/e2e',
  workers: 3,
  timeout: 30_000,
  use: {
    trace: 'retain-on-failure',
  },
})
