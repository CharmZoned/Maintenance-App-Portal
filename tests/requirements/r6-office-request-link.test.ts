/**
 * R6 — Office chat: "Regarding #MR-…" (owner decision D6).
 *
 * A landlord who messages the office from a request page sends that message
 * with the request linked; both sides see the request number on it. Uses the
 * same data functions as the Messages pages, against the emulator's RLS.
 */
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import * as data from "@/lib/data";
import { resetWorld, signInApp, signOutApp, sql, type World } from "../support/harness";

let world: World;
let ownRequestId: number;
let otherRequestId: number;
let ownNumber: string;

const insertRequest = async (title: string, propertyId: number) =>
  (
    await sql<{ id: number; request_number: string }>(
      `insert into public."MaintenanceRequests" (title, description, category, unit_id, property_id, status)
       values ($1, 'Common area', 'Other', null, $2, 'Open')
       returning id, request_number`,
      [title, propertyId],
    )
  )[0];

beforeAll(async () => {
  world = await resetWorld();
  const own = await insertRequest("Lobby door sticks", world.property.id);
  ownRequestId = Number(own.id);
  ownNumber = own.request_number;
  otherRequestId = Number((await insertRequest("Birch roof", world.otherProperty.id)).id);
});

afterAll(async () => {
  await signOutApp();
});

describe("[R6] Office chat · Regarding a request", () => {
  test("Landlord · a message sent about their request carries the link", async () => {
    await signInApp("landlord");
    const sent = await data.sendOfficeMessage(world.users.landlord.id, "Can someone look at the lobby door?", {
      requestId: ownRequestId,
    });
    expect(sent.request_id).toBe(ownRequestId);
    const thread = await data.listOfficeMessages(world.users.landlord.id);
    expect(thread.map((m) => m.request_id)).toEqual([ownRequestId]);
    expect(await data.listRequestNumbers([ownRequestId])).toEqual(new Map([[ownRequestId, ownNumber]]));
  });

  test("Landlord · a plain message has no link", async () => {
    await signInApp("landlord");
    const sent = await data.sendOfficeMessage(world.users.landlord.id, "Thanks!");
    expect(sent.request_id).toBeNull();
  });

  test("Landlord · cannot link another landlord's request, or read its number", async () => {
    await signInApp("landlord");
    await expect(
      data.sendOfficeMessage(world.users.landlord.id, "Sneaky", { requestId: otherRequestId }),
    ).rejects.toThrow();
    expect(await data.listRequestNumbers([otherRequestId])).toEqual(new Map());
  });

  test("Admin · sees the link and the request number in the landlord's thread", async () => {
    await signInApp("admin");
    const thread = await data.listOfficeMessages(world.users.landlord.id);
    expect(thread.map((m) => [m.body, m.request_id])).toEqual([
      ["Can someone look at the lobby door?", ownRequestId],
      ["Thanks!", null],
    ]);
    expect((await data.listRequestNumbers([ownRequestId])).get(ownRequestId)).toBe(ownNumber);
  });
});
