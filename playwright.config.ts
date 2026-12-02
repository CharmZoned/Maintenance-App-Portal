import { defineConfig, type Project } from "@playwright/test";
import { ANON_KEY } from "./tests/emulator/jwt";
import { E2E_APP_PORT, E2E_APP_URL, E2E_EMULATOR_PORT, E2E_EMULATOR_URL } from "./tests/support/ports";

/**
 * Browser tests: the real portal UI in Chromium, backed by the local Supabase
 * emulator. Nothing here can reach the live project — the dev server is started
 * with VITE_SUPABASE_URL pointing at 127.0.0.1, and tests/e2e/support.ts aborts
 * any request to another host.
 */
/**
 * Phone viewport (plan §18.5: 390×844). The same tests/e2e specs on a touch
 * phone-sized Chromium. Off by default, so `pnpm test:browser` stays the
 * desktop run; `pnpm test:browser:phone` turns it on (PLAYWRIGHT_PHONE=1) and
 * selects it. Known phone failures on today's screens are UX follow-ups
 * (docs/ops/ci-required-checks.md).
 */
const PHONE: Project = {
  name: "phone",
  use: {
    browserName: "chromium",
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
  },
};
const withPhone = process.env.PLAYWRIGHT_PHONE === "1";

export default defineConfig({
  testDir: "tests/e2e",
  outputDir: "tests/.results/playwright",
  fullyParallel: false,
  workers: 1,
  timeout: 45_000,
  expect: { timeout: 8_000 },
  reporter: [["list"]],
  use: {
    baseURL: E2E_APP_URL,
    viewport: { width: 1280, height: 860 },
    trace: "off",
    screenshot: "only-on-failure",
  },
  // Without the phone project there is no `projects` list: the default run is unchanged.
  projects: withPhone ? [{ name: "desktop" }, PHONE] : undefined,
  webServer: [
    {
      command: `pnpm exec tsx tests/emulator/cli.ts --port ${E2E_EMULATOR_PORT}`,
      url: `${E2E_EMULATOR_URL}/__emulator/health`,
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: `pnpm exec vite --port ${E2E_APP_PORT} --strictPort --host 127.0.0.1`,
      url: E2E_APP_URL,
      reuseExistingServer: false,
      timeout: 60_000,
      env: { VITE_SUPABASE_URL: E2E_EMULATOR_URL, VITE_SUPABASE_ANON_KEY: ANON_KEY },
    },
  ],
});
