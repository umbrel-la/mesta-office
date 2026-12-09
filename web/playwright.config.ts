import { defineConfig, devices } from '@playwright/test'

export default defineConfig({
  testDir: './tests',
  workers: 1,
  timeout: 80_000,
  expect: { timeout: 12_000 },
  use: {
    ...devices['Desktop Chrome'],
    channel: process.env.PLAYWRIGHT_CHANNEL || undefined,
    baseURL: process.env.E2E_BASE_URL || 'http://127.0.0.1:5173',
    locale: 'ru-RU',
    trace: 'retain-on-failure',
  },
})
