/**
 * Supabase identifies a migration by its 14-digit version prefix, not its file
 * name. Two files that share a version would collide in
 * supabase_migrations.schema_migrations: one would be skipped or the push would
 * fail. This happened once when a stacked wave picked the same timestamps as a
 * staging PR (#127 vs W1), so it is checked here.
 */
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

const DIR = join(__dirname, "..", "..", "supabase", "migrations");

describe("supabase/migrations versions", () => {
  const files = readdirSync(DIR).filter((f) => f.endsWith(".sql")).sort();

  test("every migration file starts with a 14-digit version and a name", () => {
    const bad = files.filter((f) => !/^\d{14}_[a-z0-9_]+\.sql$/.test(f));
    expect(bad).toEqual([]);
  });

  test("no two migration files share a version", () => {
    const byVersion = new Map<string, string[]>();
    for (const f of files) {
      const version = f.slice(0, 14);
      byVersion.set(version, [...(byVersion.get(version) ?? []), f]);
    }
    const dupes = [...byVersion.entries()].filter(([, names]) => names.length > 1);
    expect(dupes).toEqual([]);
  });
});
