import { defineConfig, devices } from '@playwright/test'

// The built page, as a browser has it (#78), in each engine. `npm run build:page` first.
const PORT = 5311
export default defineConfig({
  testDir: 'page-test',
  testMatch: '*.e2e.ts',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: { baseURL: `http://127.0.0.1:${PORT}/studio/`, viewport: { width: 1200, height: 800 }, trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1200, height: 800 } } },
    { name: 'firefox', use: { ...devices['Desktop Firefox'], viewport: { width: 1200, height: 800 } } },
    { name: 'webkit', use: { ...devices['Desktop Safari'], viewport: { width: 1200, height: 800 } } },
  ],
  webServer: { command: `node page-test/serve.mjs ${process.env.PAGE ?? 'dist-page'} ${PORT}`, url: `http://127.0.0.1:${PORT}/studio/`, reuseExistingServer: false },
})
