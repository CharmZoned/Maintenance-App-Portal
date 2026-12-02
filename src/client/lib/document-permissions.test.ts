import { describe, expect, it } from "vitest";
import {
  canChangePropertyDocumentVisibility,
  canDeletePropertyDocument,
  canUploadPropertyDocument,
} from "./document-permissions";

describe("document-permissions", () => {
  it("lets admins and landlords upload; blocks tenants", () => {
    expect(canUploadPropertyDocument({ isAdmin: true })).toBe(true);
    expect(canUploadPropertyDocument({ isLandlord: true })).toBe(true);
    expect(canUploadPropertyDocument({ isTenant: true })).toBe(false);
    expect(canUploadPropertyDocument({})).toBe(false);
  });

  it("keeps visibility changes admin-only", () => {
    expect(canChangePropertyDocumentVisibility({ isAdmin: true })).toBe(true);
    expect(canChangePropertyDocumentVisibility({ isLandlord: true })).toBe(false);
    expect(canChangePropertyDocumentVisibility({ isTenant: true })).toBe(false);
  });

  it("lets admins and landlords delete (RLS scopes landlord to own rows)", () => {
    expect(canDeletePropertyDocument({ isAdmin: true })).toBe(true);
    expect(canDeletePropertyDocument({ isLandlord: true })).toBe(true);
    expect(canDeletePropertyDocument({ isTenant: true })).toBe(false);
  });
});
