/**
 * Settings plan (docs/settings-implementation-plan.md) — pure client rules:
 * section allowlist, OfficeContact fallback, one-time phone prefill and
 * inline validation.
 */
import { describe, expect, test } from "vitest";
import {
  accountSectionFromSearch,
  accountSectionsForRole,
  isAccountSection,
} from "@/lib/account-sections";
import { allowlistedSearch } from "@/lib/notification-navigation";
import { resolveReadyLanding } from "@/lib/safe-redirect";
import { resolveOfficeSupportContact, SUPPORT_PLACEHOLDER } from "@/lib/support-contact";
import {
  directoryPhoneKind,
  phonePrefill,
  validateName,
  validatePhone,
} from "@/components/account/account-profile-section";
import {
  validateDueDay,
  validateLateFee,
  validateOfficeEmail,
  validateOfficePhone,
} from "@/components/settings/settings-page";
import { categoryCopy } from "@/lib/notification-contract";

const ORIGIN = "https://portal.example.com";
const OFF = { staffWorkProfile: false };

describe("account sections", () => {
  test("each role gets the shared sections plus its own", () => {
    expect(accountSectionsForRole("tenant", OFF)).toEqual(["profile", "home", "notifications", "security", "help"]);
    expect(accountSectionsForRole("landlord", OFF)).toEqual(["profile", "properties", "notifications", "security", "help"]);
    expect(accountSectionsForRole("maintenance", { staffWorkProfile: true })).toEqual([
      "profile",
      "work",
      "notifications",
      "security",
      "help",
    ]);
    expect(accountSectionsForRole("admin", OFF)).toEqual(["profile", "notifications", "security", "help"]);
  });

  test("maintenance Work profile waits for the staff schema flag", () => {
    expect(accountSectionsForRole("maintenance", { staffWorkProfile: false })).toEqual([
      "profile",
      "notifications",
      "security",
      "help",
    ]);
    expect(accountSectionFromSearch("?section=work", "maintenance", { staffWorkProfile: false })).toBeNull();
    expect(accountSectionFromSearch("?section=work", "maintenance", { staffWorkProfile: true })).toBe("work");
  });

  test("a section from another role or an unknown id falls back to the default", () => {
    expect(accountSectionFromSearch("?section=notifications", "tenant", OFF)).toBe("notifications");
    expect(accountSectionFromSearch("?section=work", "tenant", OFF)).toBeNull();
    expect(accountSectionFromSearch("?section=billing", "admin", OFF)).toBeNull();
    expect(accountSectionFromSearch("", "landlord", OFF)).toBeNull();
    expect(isAccountSection("profile")).toBe(true);
    expect(isAccountSection("javascript:alert(1)")).toBe(false);
  });

  test("only known section ids survive the search allowlist", () => {
    expect(allowlistedSearch("/account", "?section=notifications&utm=x")).toBe("?section=notifications");
    expect(allowlistedSearch("/account", "?section=evil")).toBe("");
    expect(allowlistedSearch("/maintenance", "?section=notifications")).toBe("");
  });

  test("a sign-in redirect keeps an allowlisted section", () => {
    const landing = resolveReadyLanding({
      search: `?redirect=${encodeURIComponent("/account?section=security&x=1")}`,
      origin: ORIGIN,
      pathname: "/",
      audience: "tenant",
    });
    expect(landing).toMatchObject({ path: "/account", search: "?section=security", shouldNavigate: true });

    const bad = resolveReadyLanding({
      search: `?redirect=${encodeURIComponent("/account?section=https://evil.example")}`,
      origin: ORIGIN,
      pathname: "/",
      audience: "landlord",
    });
    expect(bad).toMatchObject({ path: "/account", search: "" });
  });
});

describe("office contact fallback", () => {
  const env = {
    VITE_SUPPORT_OFFICE_PHONE: "(555) 010-2000",
    VITE_SUPPORT_OFFICE_EMAIL: "env@example.com",
  };

  test("uses the office row field by field and the env value for anything missing", () => {
    const contact = resolveOfficeSupportContact({ office_phone: "555-0100", office_email: "  ", after_hours_phone: null }, env);
    expect(contact.officePhone.value).toBe("555-0100");
    expect(contact.officeEmail.value).toBe("env@example.com");
    expect(contact.afterHoursPhone.value).toBe(SUPPORT_PLACEHOLDER);
  });

  test("no row (pending user or failed read) is the env values", () => {
    const contact = resolveOfficeSupportContact(null, env);
    expect(contact.officePhone.value).toBe("(555) 010-2000");
    expect(contact.officeEmail.href).toBe("mailto:env@example.com");
  });
});

describe("profile phone", () => {
  test("only tenants, owners and (behind the flag) staff get a directory phone", () => {
    expect(directoryPhoneKind("tenant")).toBe("tenant");
    expect(directoryPhoneKind("landlord")).toBe("landlord");
    expect(directoryPhoneKind("admin")).toBeNull();
    expect(directoryPhoneKind("maintenance", { workerSelfClaim: false, staffWorkProfile: false })).toBeNull();
    expect(directoryPhoneKind("maintenance", { workerSelfClaim: false, staffWorkProfile: true })).toBe("staff");
  });

  test("offers the old Auth phone once, only into an empty directory phone", () => {
    expect(phonePrefill(null, { phone: "555-1234" })).toBe("555-1234");
    expect(phonePrefill("", { phone: " 555-1234 " })).toBe("555-1234");
    expect(phonePrefill("555-9999", { phone: "555-1234" })).toBeNull();
    expect(phonePrefill(null, { phone: "" })).toBeNull();
    expect(phonePrefill(null, {})).toBeNull();
    expect(phonePrefill(null, { phone: "555-1234", phone_prefilled_at: "2026-12-02T00:00:00Z" })).toBeNull();
  });

  test("inline validation", () => {
    expect(validateName("  ")).toMatch(/Enter your name/);
    expect(validateName("x".repeat(81))).toMatch(/80/);
    expect(validateName("Tina Tenant")).toBeNull();
    expect(validatePhone("")).toBeNull();
    expect(validatePhone("(555) 010-2000")).toBeNull();
    expect(validatePhone("+44 20 7946 0958")).toBeNull();
    expect(validatePhone("12")).toMatch(/full phone/);
    expect(validatePhone("call me")).not.toBeNull();
    expect(validatePhone("1".repeat(41))).toMatch(/40/);
  });
});

describe("office settings validation", () => {
  test("due day is a whole number 1–31", () => {
    expect(validateDueDay("1")).toBeNull();
    expect(validateDueDay("31")).toBeNull();
    for (const bad of ["0", "32", "1.5", "", "-1", "abc"]) expect(validateDueDay(bad), bad).not.toBeNull();
  });

  test("late fee is 0 or more with up to two decimals", () => {
    for (const ok of ["0", "50", "37.5", "37.50"]) expect(validateLateFee(ok), ok).toBeNull();
    for (const bad of ["-1", "1.234", "", "abc"]) expect(validateLateFee(bad), bad).not.toBeNull();
  });

  test("office contact lines are optional and checked like the database", () => {
    expect(validateOfficePhone("")).toBeNull();
    expect(validateOfficePhone("555-0100")).toBeNull();
    expect(validateOfficePhone("1".repeat(41))).not.toBeNull();
    expect(validateOfficeEmail("")).toBeNull();
    expect(validateOfficeEmail("office@example.com")).toBeNull();
    expect(validateOfficeEmail("office@example")).not.toBeNull();
  });
});

describe("notification copy", () => {
  test("owners see the emergency category, shown as Emergency rather than Urgent", () => {
    const copy = categoryCopy("new_requests", "landlord");
    expect(copy.title).toContain("Emergency");
    expect(copy.title).not.toMatch(/urgent/i);
    expect(copy.title).toBe("High-Priority and Emergency Requests");
    expect(copy.hint).toMatch(/Notifications/);
  });
});
