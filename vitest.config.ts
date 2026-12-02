import path from "node:path";
import { configDefaults, defineConfig } from "vitest/config";
import { ANON_KEY } from "./tests/emulator/jwt";
import { EMULATOR_PORT, EMULATOR_URL } from "./tests/support/ports";

/**
 * Everything `pnpm test` runs, in two groups (ADR-0011, tests/README.md):
 *
 *   db    tests that use the shared Supabase emulator (tests/emulator). They
 *         share one database, so they run one file at a time.
 *   unit  everything else, files in parallel. That includes tests that build a
 *         database of their own (tests/migrations, the staging guards).
 *
 * The suite never talks to the live project.
 *
 * A new test folder must be added to exactly one of the two lists below. A
 * folder in neither list silently stops running.
 */

/** Emulator-backed tests that live outside the db folders are named `*.db.test.ts`. */
const DB_NAMED = "{tests/unit,src}/**/*.db.test.ts";

/**
 * Where the unit group's Supabase and emulator addresses point: nowhere. Port 9
 * is on fetch's blocked-port list, so a request fails at once without touching
 * the network. A unit test that reaches for the shared emulator therefore fails
 * on its first run, instead of passing by accident and racing the db group.
 */
const NOWHERE_PORT = 9;

export default defineConfig({
  resolve: {
    alias: { "@": path.resolve(__dirname, "./src/client") },
  },
  test: {
    environment: "node",
    testTimeout: 20_000,
    hookTimeout: 30_000,
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          include: ["tests/{unit,migrations}/**/*.test.ts", "src/**/*.test.ts"],
          exclude: [...configDefaults.exclude, DB_NAMED],
          env: {
            EMULATOR_PORT: String(NOWHERE_PORT),
            VITE_SUPABASE_URL: `http://127.0.0.1:${NOWHERE_PORT}`,
            VITE_SUPABASE_ANON_KEY: ANON_KEY,
          },
        },
      },
      {
        extends: true,
        test: {
          name: "db",
          include: [
            "tests/{requirements,workflows,harness,catalogue,concurrency}/**/*.test.ts",
            DB_NAMED,
          ],
          globalSetup: ["tests/support/global-setup.ts"],
          // One shared database → one test file at a time. `fileParallelism: false`
          // is not honoured per project while another project runs in parallel
          // (vitest 3.2.4), so the group is pinned to a single worker instead.
          pool: "forks",
          poolOptions: { forks: { singleFork: true } },
          env: {
            EMULATOR_PORT: String(EMULATOR_PORT),
            VITE_SUPABASE_URL: EMULATOR_URL,
            VITE_SUPABASE_ANON_KEY: ANON_KEY,
          },
        },
      },
    ],
  },
});
