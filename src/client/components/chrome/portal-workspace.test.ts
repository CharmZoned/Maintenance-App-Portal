// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PortalWorkspace } from "./portal-workspace";
import { ShellChromeProvider } from "./shell-chrome-context";
import { PageShell } from "@/components/page-shell";
import { navItemsForAudience } from "@/lib/portal-nav";

const media = vi.hoisted(() => ({ wide: false, listeners: new Set<() => void>() }));
vi.mock("@/hooks/use-media-query", async () => {
  const { useEffect, useState } = await import("react");
  return {
    useMediaQuery: () => {
      const [wide, setWide] = useState(media.wide);
      useEffect(() => {
        const sync = () => setWide(media.wide);
        media.listeners.add(sync);
        return () => void media.listeners.delete(sync);
      }, []);
      return wide;
    },
  };
});
const setWide = (wide: boolean) =>
  act(async () => {
    media.wide = wide;
    media.listeners.forEach((sync) => sync());
  });

let host: HTMLDivElement;
let root: Root;
const chrome = { email: "tenant@example.com", role: "tenant", onSignOut: () => {} };

async function render(onNavigate = vi.fn(), menuCount?: number, location: { role: "tenant" | "landlord"; path: string; search: string } = { role: "tenant", path: "/home", search: "" }) {
  const page = createElement(PageShell, { title: "Home", children: createElement("p", null, "Body") });
  const workspace = createElement(PortalWorkspace, {
    items: navItemsForAudience(location.role),
    path: location.path,
    search: location.search,
    active: "home",
    homeHref: "/home",
    onNavigate,
    menuCount,
    children: page,
  });
  await act(async () => root.render(createElement(ShellChromeProvider, { value: { ...chrome, role: location.role }, children: workspace })));
  return onNavigate;
}
const menuButton = () => document.querySelector<HTMLButtonElement>('button[aria-label^="Open navigation menu"]');
const menu = () => document.querySelector('[role="menu"]');
const openMenu = () =>
  act(async () => {
    menuButton()!.focus();
    menuButton()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  media.wide = false;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("portal phone navigation", () => {
  it("highlights landlord destinations from router props without changing window.location", async () => {
    const originalLocation = window.location.href;
    await render(vi.fn(), undefined, { role: "landlord", path: "/home", search: "?section=activity" });
    await openMenu();
    expect(menu()!.querySelector('[aria-current="page"]')?.textContent).toBe("Recent Activity");
    await render(vi.fn(), undefined, { role: "landlord", path: "/rent", search: "" });
    expect(menu()!.querySelector('[aria-current="page"]')?.textContent).toBe("Rent Summary");
    expect(window.location.href).toBe(originalLocation);
    expect(host.querySelector('nav a[href="/rent"]')).toBeNull();
  });

  it("puts a menu button in the page header instead of a bottom bar", async () => {
    await render();
    const button = menuButton();
    expect(button).not.toBeNull();
    expect(button!.closest("header")).not.toBeNull();
    expect(button!.getAttribute("aria-haspopup")).toBe("menu");
    expect(menu()).toBeNull();
  });

  it("drops down only the role's pages, navigates and closes", async () => {
    const onNavigate = await render();
    await openMenu();
    expect(menu()).not.toBeNull();
    // A dropdown sized to its items: no full-height panel or dialog.
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    const items = [...menu()!.querySelectorAll<HTMLAnchorElement>('[role="menuitem"]')];
    expect(items.map((a) => a.textContent)).toEqual(["Home", "Maintenance Requests", "Messages", "Documents"]);
    expect(menu()!.querySelector('[aria-current="page"]')?.textContent).toBe("Home");
    await act(async () => items.find((a) => a.textContent === "Messages")!.click());
    expect(onNavigate).toHaveBeenCalledWith("/messages");
    expect(menu()).toBeNull();
  });

  it("closes on Escape and puts focus back on the menu button", async () => {
    await render();
    await openMenu();
    expect(menu()).not.toBeNull();
    await act(async () => {
      document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(menu()).toBeNull();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(document.activeElement).toBe(menuButton());
  });

  it("shows unread conversations on the menu button", async () => {
    await render(vi.fn(), 3);
    expect(menuButton()!.getAttribute("aria-label")).toBe("Open navigation menu, 3 unread conversations");
    await render(vi.fn(), 0);
    expect(menuButton()!.getAttribute("aria-label")).toBe("Open navigation menu");
  });

  it("closes once the desktop rail shows (phone rotated past md)", async () => {
    await render();
    await openMenu();
    expect(menu()).not.toBeNull();
    await setWide(true);
    expect(menu()).toBeNull();
    // Back on a phone, the menu stays closed until it is opened again.
    await setWide(false);
    expect(menu()).toBeNull();
    await openMenu();
    expect(menu()).not.toBeNull();
  });
});
