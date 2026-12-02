/**
 * Unit checks for the R6 RLS write probe in `tests/support/notification-contract.ts`.
 *
 * A stub PostgREST client models the failure the probe must catch: a write
 * that commits (no WITH CHECK, or a permissive UPDATE) and then comes back as
 * success with an empty RETURNING because the caller's SELECT policy hides
 * the row. "Invisible afterward" must never count as a denial.
 */
import { describe, expect, test } from "vitest";
import { expectRlsWriteDenied } from "../support/notification-contract";

type Row = { id: string; owner: string };
type Result = { data: Row[] | null; error: { code?: string; message?: string } | null };

/** Committed rows, readable only through `privileged` (service role). */
function stubTable(policy: {
  /** INSERT/UPDATE commit even when the new row belongs to someone else. */
  writeCheck: "missing" | "enforced";
  /** UPDATE has no matching USING policy, so RLS filters it to zero rows. */
  updateFiltered?: boolean;
}) {
  const rows = new Map<string, Row>();
  const visibleTo = (caller: string, row: Row) => row.owner === caller;
  const rlsError = { code: "42501", message: 'new row violates row-level security policy for table "t"' };
  return {
    privileged: (id: string) => rows.get(id) ?? null,
    seed: (row: Row) => rows.set(row.id, { ...row }),
    as(caller: string) {
      return {
        insertReturning(row: Row): Result {
          if (policy.writeCheck === "enforced" && row.owner !== caller) return { data: null, error: rlsError };
          rows.set(row.id, { ...row });
          return { data: visibleTo(caller, row) ? [row] : [], error: null };
        },
        updateReturning(id: string, patch: Partial<Row>): Result {
          const current = rows.get(id);
          if (!current || policy.updateFiltered) return { data: [], error: null };
          const next = { ...current, ...patch };
          if (policy.writeCheck === "enforced" && next.owner !== caller) return { data: null, error: rlsError };
          rows.set(id, next);
          return { data: visibleTo(caller, next) ? [next] : [], error: null };
        },
      };
    },
  };
}

/** The d97e111 rule this change removes: `error === null && rows === 0` counted as denied. */
function legacyDenied(result: Result): boolean {
  const rows = Array.isArray(result.data) ? result.data.length : result.data == null ? 0 : 1;
  return result.error?.code === "42501" || (result.error === null && rows === 0);
}

describe("expectRlsWriteDenied", () => {
  test("fails a committed cross-user insert hidden from RETURNING (legacy rule passed it)", async () => {
    const table = stubTable({ writeCheck: "missing" });
    const forged = table.as("landlord").insertReturning({ id: "p1", owner: "tenant" });
    expect(forged).toEqual({ data: [], error: null });
    expect(table.privileged("p1"), "the forged row really committed").not.toBeNull();
    expect(legacyDenied(forged), "old helper treated this as a denial").toBe(true);

    await expect(
      expectRlsWriteDenied(forged, "forged preference", {
        op: "insert",
        verifyUnchanged: () => table.privileged("p1") === null,
      }),
    ).rejects.toThrow(/empty RETURNING/);
  });

  test("fails a committed reassign hidden from RETURNING (legacy rule passed it)", async () => {
    const table = stubTable({ writeCheck: "missing" });
    table.seed({ id: "a1", owner: "tenant" });
    const moved = table.as("tenant").updateReturning("a1", { owner: "landlord" });
    expect(moved).toEqual({ data: [], error: null });
    expect(table.privileged("a1")?.owner).toBe("landlord");
    expect(legacyDenied(moved), "old helper treated this as a denial").toBe(true);

    await expect(
      expectRlsWriteDenied(moved, "reassign activity", {
        op: "update",
        verifyUnchanged: () => table.privileged("a1")?.owner === "tenant",
      }),
    ).rejects.toThrow(/privileged read shows the update was written/);
  });

  test("passes an insert rejected with 42501 when the privileged read finds no row", async () => {
    const table = stubTable({ writeCheck: "enforced" });
    const forged = table.as("landlord").insertReturning({ id: "p1", owner: "tenant" });
    expect(forged.error?.code).toBe("42501");
    await expectRlsWriteDenied(forged, "forged preference", {
      op: "insert",
      verifyUnchanged: () => table.privileged("p1") === null,
    });
  });

  test("passes an update that RLS silently filters when the privileged read shows it unchanged", async () => {
    const table = stubTable({ writeCheck: "enforced", updateFiltered: true });
    table.seed({ id: "a1", owner: "tenant" });
    const moved = table.as("tenant").updateReturning("a1", { owner: "landlord" });
    expect(moved).toEqual({ data: [], error: null });
    await expectRlsWriteDenied(moved, "reassign activity", {
      op: "update",
      verifyUnchanged: () => table.privileged("a1")?.owner === "tenant",
    });
  });

  test("passes an update rejected by WITH CHECK", async () => {
    const table = stubTable({ writeCheck: "enforced" });
    table.seed({ id: "a1", owner: "tenant" });
    const moved = table.as("tenant").updateReturning("a1", { owner: "landlord" });
    expect(moved.error?.code).toBe("42501");
    await expectRlsWriteDenied(moved, "reassign activity", {
      op: "update",
      verifyUnchanged: () => table.privileged("a1")?.owner === "tenant",
    });
  });

  test("an RLS error is not enough if the privileged read shows the row written", async () => {
    await expect(
      expectRlsWriteDenied({ data: null, error: { code: "42501", message: "denied" } }, "x", {
        op: "insert",
        verifyUnchanged: () => false,
      }),
    ).rejects.toThrow(/privileged read/);
  });

  test("rejects returned rows, schema mismatches, and non-RLS errors", async () => {
    const ok = { op: "update" as const, verifyUnchanged: () => true };
    await expect(expectRlsWriteDenied({ data: [{ id: "a1" }], error: null }, "x", ok)).rejects.toThrow(
      /returned 1 row/,
    );
    await expect(
      expectRlsWriteDenied({ data: null, error: { code: "42703", message: "undefined column" } }, "x", ok),
    ).rejects.toThrow(/schema mismatch/);
    await expect(
      expectRlsWriteDenied({ data: null, error: { code: "23505", message: "duplicate key" } }, "x", ok),
    ).rejects.toThrow(/expected 42501/);
  });
});
