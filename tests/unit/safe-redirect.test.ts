import { describe, expect, test } from "vitest";
import {
  clampPathForAudience,
  intentLoginLabel,
  readLoginRedirectParams,
  resolvePostLoginPath,
  resolveReadyLanding,
  ROLE_HOME,
  safeInternalDestination,
  safeInternalPath,
  stripLoginRedirectParams,
} from "@/lib/safe-redirect";

const ORIGIN = "https://portal.example.com";

describe("safeInternalPath", () => {
  test("allows relative portal paths", () => {
    expect(safeInternalPath("/dashboard", ORIGIN)).toBe("/dashboard");
    expect(safeInternalPath("/maintenance", ORIGIN)).toBe("/maintenance");
    expect(safeInternalPath("/properties/42", ORIGIN)).toBe("/properties/42");
    expect(safeInternalPath("/tenants/7", ORIGIN)).toBe("/tenants/7");
    expect(safeInternalPath("/", ORIGIN)).toBe("/");
  });

  test("allows same-origin absolute URLs (pathname only)", () => {
    expect(safeInternalPath("https://portal.example.com/rent", ORIGIN)).toBe("/rent");
    expect(safeInternalPath("https://portal.example.com/settings?x=1", ORIGIN)).toBe("/settings");
  });

  test("rejects external and protocol-relative open redirects", () => {
    expect(safeInternalPath("https://evil.com", ORIGIN)).toBeNull();
    expect(safeInternalPath("https://evil.com/phish", ORIGIN)).toBeNull();
    expect(safeInternalPath("//evil.com", ORIGIN)).toBeNull();
    expect(safeInternalPath("//evil.com/path", ORIGIN)).toBeNull();
    expect(safeInternalPath("///evil.com", ORIGIN)).toBeNull();
    expect(safeInternalPath("http://evil.com", ORIGIN)).toBeNull();
  });

  test("rejects schemes, credentials, and smuggled characters", () => {
    expect(safeInternalPath("javascript:alert(1)", ORIGIN)).toBeNull();
    expect(safeInternalPath("data:text/html,hi", ORIGIN)).toBeNull();
    expect(safeInternalPath("https://user:pass@portal.example.com/dashboard", ORIGIN)).toBeNull();
    expect(safeInternalPath("/dashboard\n", ORIGIN)).toBeNull();
    expect(safeInternalPath("/\\evil.com", ORIGIN)).toBeNull();
    expect(safeInternalPath(null, ORIGIN)).toBeNull();
    expect(safeInternalPath("   ", ORIGIN)).toBeNull();
  });

  test("keeps allowlisted message thread queries on notification destinations", () => {
    expect(safeInternalPath("/messages?thread=wo:12", ORIGIN)).toBe("/messages");
    expect(safeInternalDestination("/messages?thread=wo:12", ORIGIN)).toBe("/messages?thread=wo%3A12");
    expect(safeInternalDestination("/messages?thread=office:aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee", ORIGIN)).toBe(
      "/messages?thread=office%3Aaaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
    );
    expect(safeInternalDestination("/maintenance/9?thread=wo:12", ORIGIN)).toBe("/maintenance/9");
    expect(safeInternalDestination("/messages?thread=javascript:alert(1)", ORIGIN)).toBe("/messages");
    expect(safeInternalDestination("/messages?evil=1", ORIGIN)).toBe("/messages");
  });

  test("rejects paths the SPA router does not recognize", () => {
    expect(safeInternalPath("/login", ORIGIN)).toBeNull();
    expect(safeInternalPath("/api/admin", ORIGIN)).toBeNull();
    expect(safeInternalPath("/reset-password", ORIGIN)).toBeNull();
    expect(safeInternalPath("/../etc/passwd", ORIGIN)).toBeNull();
    expect(safeInternalPath("/maintenance//evil.com", ORIGIN)).toBeNull();
    expect(safeInternalPath("/properties/1/edit", ORIGIN)).toBeNull();
    expect(safeInternalPath("/users/1", ORIGIN)).toBeNull();
    expect(safeInternalPath("/settings/%3Cscript%3E", ORIGIN)).toBeNull();
  });
});

describe("intentLoginLabel", () => {
  test("maps known intents and falls back for empty/unknown", () => {
    expect(intentLoginLabel(null)).toBe("Sign in to your portal");
    expect(intentLoginLabel("")).toBe("Sign in to your portal");
    expect(intentLoginLabel("   ")).toBe("Sign in to your portal");
    expect(intentLoginLabel("tenant")).toBe("Tenant sign-in");
    expect(intentLoginLabel("Landlord")).toBe("Property owner sign-in");
    expect(intentLoginLabel("staff")).toBe("Staff and admin sign-in");
    expect(intentLoginLabel("unknown")).toBe("Sign in to your portal");
  });
});

describe("resolvePostLoginPath", () => {
  test("prefers safe redirect over intent", () => {
    expect(
      resolvePostLoginPath({
        redirect: "/properties",
        intent: "tenant",
        origin: ORIGIN,
      }),
    ).toBe("/properties");
  });

  test("falls back to intent defaults when redirect missing or unsafe", () => {
    expect(
      resolvePostLoginPath({ redirect: null, intent: "tenant", origin: ORIGIN }),
    ).toBe("/home");
    expect(
      resolvePostLoginPath({ redirect: null, intent: "staff", origin: ORIGIN }),
    ).toBe("/dashboard");
    expect(
      resolvePostLoginPath({ redirect: null, intent: "landlord", origin: ORIGIN }),
    ).toBe("/home");
    expect(
      resolvePostLoginPath({
        redirect: "https://evil.com",
        intent: "staff",
        origin: ORIGIN,
      }),
    ).toBe("/dashboard");
  });

  test("returns null when neither redirect nor intent applies", () => {
    expect(resolvePostLoginPath({ redirect: null, intent: null, origin: ORIGIN })).toBeNull();
    expect(
      resolvePostLoginPath({ redirect: "//evil.com", intent: "unknown", origin: ORIGIN }),
    ).toBeNull();
  });
});

describe("login redirect query helpers", () => {
  test("readLoginRedirectParams surfaces target and whether params were present", () => {
    expect(readLoginRedirectParams("?redirect=/rent&intent=staff", ORIGIN)).toEqual({
      target: "/rent",
      hadParams: true,
    });
    expect(readLoginRedirectParams("?intent=tenant", ORIGIN)).toEqual({
      target: "/home",
      hadParams: true,
    });
    expect(readLoginRedirectParams("", ORIGIN)).toEqual({ target: null, hadParams: false });
    expect(readLoginRedirectParams("?redirect=https://evil.com", ORIGIN)).toEqual({
      target: null,
      hadParams: true,
    });
  });

  test("stripLoginRedirectParams removes redirect, intent, and as", () => {
    expect(stripLoginRedirectParams("?redirect=/rent&foo=1&intent=staff")).toBe("?foo=1");
    expect(stripLoginRedirectParams("?redirect=/rent")).toBe("");
    expect(stripLoginRedirectParams("?as=admin&foo=1")).toBe("?foo=1");
    expect(stripLoginRedirectParams("?as=tenant")).toBe("");
    expect(stripLoginRedirectParams("")).toBe("");
  });

  test("readLoginRedirectParams treats as as a login param to strip", () => {
    expect(readLoginRedirectParams("?as=admin", ORIGIN)).toEqual({
      target: null,
      hadParams: true,
    });
  });
});


describe("clampPathForAudience / resolveReadyLanding", () => {
  test("tenant, landlord, and maintenance clamps match shell homes", () => {
    expect(clampPathForAudience("/dashboard", "tenant")).toBe(ROLE_HOME.tenant);
    expect(clampPathForAudience("/documents", "tenant")).toBe("/documents");
    expect(clampPathForAudience("/maintenance", "tenant")).toBe("/maintenance");
    expect(clampPathForAudience("/maintenance/9", "tenant")).toBe("/maintenance/9");
    expect(clampPathForAudience("/home", "tenant")).toBe("/home");
    expect(clampPathForAudience("/messages", "tenant")).toBe("/messages");
    expect(clampPathForAudience("/payments", "tenant")).toBe("/payments");
    expect(clampPathForAudience("/payments/ledger", "tenant")).toBe("/payments/ledger");
    expect(clampPathForAudience("/rent", "tenant")).toBe(ROLE_HOME.tenant);
    expect(clampPathForAudience("/rent", "landlord")).toBe("/rent");
    expect(clampPathForAudience("/rent/history/5", "landlord")).toBe("/rent/history/5");
    expect(clampPathForAudience("/properties/3", "landlord")).toBe("/properties/3");
    expect(clampPathForAudience("/documents", "landlord")).toBe("/documents");
    expect(clampPathForAudience("/home", "landlord")).toBe("/home");
    expect(clampPathForAudience("/maintenance/3", "landlord")).toBe("/maintenance/3");
    expect(clampPathForAudience("/maintenance/new", "landlord")).toBe("/maintenance/new");
    expect(clampPathForAudience("/messages", "landlord")).toBe("/messages");
    expect(clampPathForAudience("/rent", "staff")).toBe("/rent");
    // Landlord-only screen: the staff shell has no page for it.
    expect(clampPathForAudience("/maintenance/new", "staff")).toBe("/maintenance");
    expect(clampPathForAudience("/maintenance/new", "tenant")).toBe(ROLE_HOME.tenant);
    expect(clampPathForAudience("/maintenance/new", "maintenance")).toBe(ROLE_HOME.maintenance);
    expect(clampPathForAudience("/login", "staff")).toBe(ROLE_HOME.staff);
    expect(clampPathForAudience("/login", "tenant")).toBe(ROLE_HOME.tenant);
    expect(clampPathForAudience("/dashboard", "maintenance")).toBe(ROLE_HOME.maintenance);
    expect(clampPathForAudience("/rent", "maintenance")).toBe(ROLE_HOME.maintenance);
    expect(clampPathForAudience("/maintenance", "maintenance")).toBe("/maintenance");
    expect(clampPathForAudience("/maintenance/2", "maintenance")).toBe("/maintenance/2");
    expect(clampPathForAudience("/messages", "maintenance")).toBe("/messages");
    expect(clampPathForAudience("/calendar", "maintenance")).toBe("/calendar");
  });

  test("the unit page is open to landlords and staff, not tenants or workers", () => {
    expect(safeInternalPath("/properties/3/units/7", ORIGIN)).toBe("/properties/3/units/7");
    expect(clampPathForAudience("/properties/3/units/7", "landlord")).toBe("/properties/3/units/7");
    expect(clampPathForAudience("/properties/3/units/7", "staff")).toBe("/properties/3/units/7");
    expect(clampPathForAudience("/properties/3/units/7", "tenant")).toBe(ROLE_HOME.tenant);
    expect(clampPathForAudience("/properties/3/units/7", "maintenance")).toBe(ROLE_HOME.maintenance);
  });

  test("website listings is a staff-only destination", () => {
    expect(safeInternalPath("/listings", ORIGIN)).toBe("/listings");
    expect(clampPathForAudience("/listings", "staff")).toBe("/listings");
    expect(clampPathForAudience("/listings", "tenant")).toBe(ROLE_HOME.tenant);
    expect(clampPathForAudience("/listings", "landlord")).toBe(ROLE_HOME.landlord);
    expect(clampPathForAudience("/listings", "maintenance")).toBe(ROLE_HOME.maintenance);
  });

  test("ready landing applies redirect then role clamp in one step", () => {
    expect(
      resolveReadyLanding({
        search: "?redirect=/documents",
        origin: ORIGIN,
        pathname: "/",
        audience: "tenant",
      }),
    ).toEqual({ path: "/documents", search: "", shouldNavigate: true });

    expect(
      resolveReadyLanding({
        search: "?redirect=/dashboard&intent=tenant",
        origin: ORIGIN,
        pathname: "/",
        audience: "tenant",
      }),
    ).toEqual({ path: ROLE_HOME.tenant, search: "", shouldNavigate: true });

    expect(
      resolveReadyLanding({
        search: "?intent=landlord",
        origin: ORIGIN,
        pathname: "/dashboard",
        audience: "landlord",
      }),
    ).toEqual({ path: ROLE_HOME.landlord, search: "", shouldNavigate: true });

    expect(
      resolveReadyLanding({
        search: "",
        origin: ORIGIN,
        pathname: "/maintenance",
        audience: "tenant",
      }),
    ).toEqual({ path: "/maintenance", search: "", shouldNavigate: false });

    expect(
      resolveReadyLanding({
        search: "?redirect=https://evil.com&foo=1",
        origin: ORIGIN,
        pathname: "/dashboard",
        audience: "staff",
      }),
    ).toEqual({ path: "/dashboard", search: "?foo=1", shouldNavigate: true });

    expect(
      resolveReadyLanding({
        search: "?intent=staff",
        origin: ORIGIN,
        pathname: "/dashboard",
        audience: "maintenance",
      }),
    ).toEqual({ path: ROLE_HOME.maintenance, search: "", shouldNavigate: true });

    expect(
      resolveReadyLanding({
        search: "?as=admin",
        origin: ORIGIN,
        pathname: "/login",
        audience: "staff",
      }),
    ).toEqual({ path: ROLE_HOME.staff, search: "", shouldNavigate: true });

    expect(
      resolveReadyLanding({
        search: "?as=tenant",
        origin: ORIGIN,
        pathname: "/login",
        audience: "tenant",
      }),
    ).toEqual({ path: ROLE_HOME.tenant, search: "", shouldNavigate: true });

    expect(
      resolveReadyLanding({
        search: "?redirect=%2Fmessages%3Fthread%3Dwo%3A12",
        origin: ORIGIN,
        pathname: "/",
        audience: "tenant",
      }),
    ).toEqual({ path: "/messages", search: "?thread=wo%3A12", shouldNavigate: true });

    expect(
      resolveReadyLanding({
        search: "?redirect=/messages&thread=wo:12",
        origin: ORIGIN,
        pathname: "/",
        audience: "tenant",
      }),
    ).toEqual({ path: "/messages", search: "?thread=wo%3A12", shouldNavigate: true });
  });
});
