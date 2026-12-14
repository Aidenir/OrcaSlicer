import { defineConfig, devices } from '@playwright/test';

const port = 5180;

// End-to-end tests drive the client in a real browser. They mock the API with page.route,
// so no orca-server needs to run.
export default defineConfig({
  testDir: 'e2e',
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    trace: 'off',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: `npm run dev -- --host 127.0.0.1 --port ${port} --strictPort`,
    url: `http://127.0.0.1:${port}`,
    reuseExistingServer: !process.env.CI,
    // Nothing listens behind the proxy: keep its connection errors out of the output.
    env: { ORCA_SERVER: 'http://127.0.0.1:9' },
  },
});
