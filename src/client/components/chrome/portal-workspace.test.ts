// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PortalWorkspace } from "./portal-workspace";
import { ShellChromeProvider } from "./shell-chrome-context";
import { PageShell } from "@/components/page-shell";
import { navItemsForAudience } from "@/lib/portal-nav";

const media = vi.hoisted(() => ({ wide: false }));
vi.mock("@/hooks/use-media-query", () => ({ useMediaQuery: () => media.wide }));

let host: HTMLDivElement;
let root: Root;
const chrome = { email: "tenant@example.com", role: "tenant", onSignOut: () => {} };

async function render(onNavigate = vi.fn(), menuCount?: number) {
  const page = createElement(PageShell, { title: "Home", children: createElement("p", null, "Body") });
  const workspace = createElement(PortalWorkspace, {
    items: navItemsForAudience("tenant"),
    active: "home",
    homeHref: "/home",
    onNavigate,
    menuCount,
    children: page,
  });
  await act(async () => root.render(createElement(ShellChromeProvider, { value: chrome, children: workspace })));
  return onNavigate;
}
const menuButton = () => document.querySelector<HTMLButtonElement>('button[aria-label^="Open navigation menu"]');
const drawer = () => document.querySelector('[role="dialog"]');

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
  it("puts a menu button in the page header instead of a bottom bar", async () => {
    await render();
    const button = menuButton();
    expect(button).not.toBeNull();
    expect(button!.closest("header")).not.toBeNull();
    expect(button!.getAttribute("aria-haspopup")).toBe("dialog");
    expect(drawer()).toBeNull();
  });

  it("opens the role's pages in a drawer, navigates and closes", async () => {
    const onNavigate = await render();
    await act(async () => menuButton()!.click());
    expect(drawer()).not.toBeNull();
    const links = [...drawer()!.querySelectorAll("nav a")].map((a) => a.textContent);
    expect(links).toEqual(["Home", "Requests", "Messages", "Documents"]);
    expect(drawer()!.querySelector('[aria-current="page"]')?.textContent).toBe("Home");
    const messages = [...drawer()!.querySelectorAll<HTMLAnchorElement>("nav a")].find((a) => a.textContent === "Messages")!;
    await act(async () => messages.click());
    expect(onNavigate).toHaveBeenCalledWith("/messages");
    expect(drawer()).toBeNull();
  });

  it("closes on Escape and puts focus back on the menu button", async () => {
    await render();
    menuButton()!.focus();
    await act(async () => menuButton()!.click());
    expect(drawer()).not.toBeNull();
    await act(async () => {
      document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(drawer()).toBeNull();
    // Radix returns focus on the task after the dialog unmounts.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(document.activeElement).toBe(menuButton());
  });

  it("shows unread conversations on the menu button", async () => {
    await render(vi.fn(), 3);
    expect(menuButton()!.getAttribute("aria-label")).toBe("Open navigation menu, 3 unread conversations");
    await render(vi.fn(), 0);
    expect(menuButton()!.getAttribute("aria-label")).toBe("Open navigation menu");
  });

  it("does not open the drawer once the desktop rail is showing", async () => {
    await render();
    await act(async () => menuButton()!.click());
    expect(drawer()).not.toBeNull();
    media.wide = true;
    await render();
    expect(drawer()).toBeNull();
  });
});
