// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useInboxUnread } from "./use-inbox-unread";

const mocks = vi.hoisted(() => ({ count: vi.fn(), session: vi.fn() }));
vi.mock("@/lib/inbox", () => ({ countInboxUnread: mocks.count, INBOX_CHANGED_EVENT: "inbox-changed" }));
vi.mock("@/lib/supabase", () => ({ supabase: { auth: { getSession: mocks.session } } }));
let host: HTMLDivElement;
let root: Root;
function Probe({ path, viewer }: { path: string; viewer: string }) {
  const count = useInboxUnread({ enabled: true, role: "tenant", refreshKey: path, viewerKey: viewer });
  return createElement("span", null, count === undefined ? "unavailable" : count);
}
async function render(path = "/home", viewer = "one") {
  await act(async () => root.render(createElement(Probe, { path, viewer })));
}
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  mocks.session.mockResolvedValue({ data: { session: { user: { id: "one" } } } });
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.resetAllMocks(); });

it("retries an initial read cancelled by landing-route navigation", async () => {
  let finishFirst!: (value: number) => void;
  mocks.count.mockReturnValueOnce(new Promise<number>(resolve => { finishFirst = resolve; })).mockResolvedValueOnce(6);
  await render("/login");
  expect(host.textContent).toBe("unavailable");
  await render("/home");
  expect(host.textContent).toBe("6");
  await act(async () => finishFirst(99));
  expect(host.textContent).toBe("6");
  expect(mocks.count).toHaveBeenCalledTimes(2);
});

it("keeps the last count when navigation cancels a background refresh", async () => {
  let finishRefresh!: (value: number) => void;
  let finishRetry!: (value: number) => void;
  mocks.count
    .mockResolvedValueOnce(6)
    .mockReturnValueOnce(new Promise<number>(resolve => { finishRefresh = resolve; }))
    .mockReturnValueOnce(new Promise<number>(resolve => { finishRetry = resolve; }));
  await render("/home");
  expect(host.textContent).toBe("6");
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  expect(mocks.count).toHaveBeenCalledTimes(2);
  await render("/maintenance");
  expect(host.textContent).toBe("6");
  expect(mocks.count).toHaveBeenCalledTimes(3);
  await act(async () => finishRefresh(99));
  expect(host.textContent).toBe("6");
  await act(async () => finishRetry(4));
  expect(host.textContent).toBe("4");
});

it("does not reuse another account's fresh count in the same role", async () => {
  let finishSecond!: (value: number) => void;
  mocks.count.mockResolvedValueOnce(6).mockReturnValueOnce(new Promise<number>(resolve => { finishSecond = resolve; }));
  await render();
  expect(host.textContent).toBe("6");
  await render("/home", "two");
  expect(host.textContent).toBe("unavailable");
  await act(async () => finishSecond(1));
  expect(host.textContent).toBe("1");
});
