import { defineConfig, devices } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../..');

const FRONTEND_URL = 'http://localhost:5174';
const BACKEND_URL = 'http://127.0.0.1:3200';
const FRONTEND_ORIGINS = `${FRONTEND_URL},http://127.0.0.1:5174`;

/** process.env puede tener valores undefined; Playwright exige strings. */
function envWith(extra: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) out[key] = value;
  }
  return { ...out, ...extra };
}

export default defineConfig({
  testDir: './tests',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: !!process.env.CI,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: FRONTEND_URL,
    headless: true,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
    ...devices['Desktop Chrome'],
  },
  webServer: [
    {
      name: 'backend-qa',
      command:
        'node apps/e2e/scripts/with-log.mjs backend -- node apps/server/scripts/qa/isolated-server.mjs',
      cwd: repoRoot,
      url: `${BACKEND_URL}/health`,
      timeout: 120_000,
      reuseExistingServer: false,
      gracefulShutdown: { signal: 'SIGTERM', timeout: 15_000 },
      stdout: 'pipe',
      stderr: 'pipe',
      env: envWith({
        QA_PORT: '3200',
        ALLOWED_ORIGINS: FRONTEND_ORIGINS,
        // Valores explícitos: no depender del .env local del desarrollador.
        RECONNECT_GRACE_MS: '120000',
        EXPIRY_SWEEP_MS: '30000',
      }),
    },
    {
      name: 'frontend-vite',
      command:
        'node apps/e2e/scripts/with-log.mjs frontend -- npm run dev -w @party/web -- --host localhost --port 5174 --strictPort',
      cwd: repoRoot,
      url: FRONTEND_URL,
      timeout: 60_000,
      reuseExistingServer: false,
      gracefulShutdown: { signal: 'SIGTERM', timeout: 5_000 },
      stdout: 'pipe',
      stderr: 'pipe',
      env: envWith({
        VITE_API_URL: 'http://localhost:3200',
        VITE_WS_URL: 'ws://localhost:3200/ws',
      }),
    },
  ],
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
