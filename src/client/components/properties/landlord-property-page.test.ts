import { describe, expect, it } from "vitest";
import { documentSendHelp, documentShareHelp } from "./landlord-property-page";

describe("documentShareHelp", () => {
  it("tells owners they can share with the tenant or the office", () => {
    const text = documentShareHelp();
    expect(text).toContain("Share a lease, notice, or other file");
    expect(text).toContain("Landlord Gopher");
    expect(text).not.toContain("You can't upload files here");
  });

  it("keeps documentSendHelp as an alias during Wave B", () => {
    expect(documentSendHelp()).toBe(documentShareHelp());
  });
});
