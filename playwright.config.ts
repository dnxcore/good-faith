// The whole product on Stellar testnet, in a real browser. The app is started with its own state
// folder, so a test run never touches the keys or inbox you use by hand.
import { defineConfig, devices } from '@playwright/test';

const PORT = 5299;

export default defineConfig({
  testDir: 'tests/browser',
  // Testnet closes a ledger about every five seconds, and one test waits out a two-minute deadline.
  timeout: 6 * 60_000,
  expect: { timeout: 60_000 },
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: 'list',
  use: {
    ...devices['Desktop Chrome'],
    baseURL: `http://localhost:${PORT}`,
    trace: 'retain-on-failure',
  },
  webServer: {
    command: `npm run dev -- --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}/api/config`,
    env: { GOOD_FAITH_STATE: '.testnet-e2e' },
    // First start funds accounts and, without a published contract, deploys one.
    timeout: 5 * 60_000,
    reuseExistingServer: false,
    // The server prints the demo inbox's sign-in link, which has no place in a test or CI log.
    stdout: 'ignore',
  },
});
