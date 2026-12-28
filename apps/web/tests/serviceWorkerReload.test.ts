import { beforeEach, afterEach, expect, test, vi } from "vitest";

vi.mock("react-toastify", () => ({ toast: vi.fn() }));
vi.mock("virtual:pwa-register", () => ({ registerSW: vi.fn(() => vi.fn()) }));

import { createServiceWorkerReloader, RELOAD_FALLBACK_MS } from "@/lib/serviceWorker";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

// A waiting worker in `state`, and a tab's reloader for it.
function tab({
  controlled = false,
  state = "installed" as ServiceWorkerState | null,
  editingElsewhere = false,
} = {}) {
  const listeners = new Set<() => void>();
  const waiting = state && {
    state,
    addEventListener: (_: string, listener: () => void) => void listeners.add(listener),
    removeEventListener: (_: string, listener: () => void) => void listeners.delete(listener),
  };
  const updateServiceWorker = vi.fn();
  const reloadPage = vi.fn();
  const reloader = createServiceWorkerReloader({
    hasController: controlled,
    isEditingInOtherTab: () => editingElsewhere,
    getWaiting: () => waiting,
    updateServiceWorker,
    reloadPage,
  });
  const becomes = (next: ServiceWorkerState) => {
    waiting!.state = next;
    for (const listener of [...listeners]) listener();
  };
  return { reloader, becomes, updateServiceWorker, reloadPage };
}

test("reloads a controlled tab once on controllerchange, not again when the worker activates", () => {
  const { reloader, becomes, updateServiceWorker, reloadPage } = tab({ controlled: true });
  reloader.onUpdateAvailable();
  reloader.reload();
  expect(updateServiceWorker.mock.calls).toEqual([[true]]);
  expect(reloadPage).not.toHaveBeenCalled();
  reloader.onControllerChange();
  expect(reloadPage).toHaveBeenCalledOnce();
  becomes("activated");
  vi.advanceTimersByTime(RELOAD_FALLBACK_MS * 2);
  expect(reloadPage).toHaveBeenCalledOnce();
});

// A Shift+Reloaded tab has no controller, and controllerchange never fires.
test("reloads an uncontrolled tab once the waiting worker activates", () => {
  const { reloader, becomes, updateServiceWorker, reloadPage } = tab();
  reloader.onUpdateAvailable();
  reloader.reload();
  expect(updateServiceWorker.mock.calls).toEqual([[true]]);
  becomes("activating");
  expect(reloadPage).not.toHaveBeenCalled();
  becomes("activated");
  expect(reloadPage).toHaveBeenCalledOnce();
  // The fallback timer is cleared.
  vi.advanceTimersByTime(RELOAD_FALLBACK_MS * 2);
  expect(reloadPage).toHaveBeenCalledOnce();
});

test("reloads an uncontrolled tab after a timeout if the waiting worker stays stuck", () => {
  const { reloader, becomes, updateServiceWorker, reloadPage } = tab();
  reloader.onUpdateAvailable();
  reloader.reload();
  expect(updateServiceWorker).toHaveBeenCalledWith(true);
  vi.advanceTimersByTime(RELOAD_FALLBACK_MS - 1);
  expect(reloadPage).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(reloadPage).toHaveBeenCalledOnce();
  // A late activation doesn't reload again.
  becomes("activated");
  expect(reloadPage).toHaveBeenCalledOnce();
});

test.each(["activated", "redundant"] as const)(
  "reloads at once if the waiting worker is %s already",
  (state) => {
    const { reloader, updateServiceWorker, reloadPage } = tab({ state });
    reloader.reload();
    expect(updateServiceWorker).toHaveBeenCalledWith(true);
    expect(reloadPage).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  },
);

test("reloads at once, once, without updating when no worker waits", () => {
  const { reloader, updateServiceWorker, reloadPage } = tab({ state: null });
  reloader.reload();
  reloader.reload();
  expect(updateServiceWorker).not.toHaveBeenCalled();
  expect(reloadPage).toHaveBeenCalledOnce();
});

test("doesn't reload on the first install, nor a tab that lost the session, unless Reload is tapped", () => {
  // The first install claims an uncontrolled page without reloading it; an
  // update taking over later reloads it.
  const firstInstall = tab({ state: null });
  firstInstall.reloader.onControllerChange();
  expect(firstInstall.reloadPage).not.toHaveBeenCalled();
  firstInstall.reloader.onControllerChange();
  expect(firstInstall.reloadPage).toHaveBeenCalledOnce();

  // Another tab took over editing: its update doesn't reload this one.
  const otherTab = tab({ controlled: true, editingElsewhere: true });
  otherTab.reloader.onControllerChange();
  expect(otherTab.reloadPage).not.toHaveBeenCalled();
  // Tapping Reload in this tab does.
  otherTab.reloader.reload();
  otherTab.reloader.onControllerChange();
  expect(otherTab.reloadPage).toHaveBeenCalledOnce();
});
