import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  type GoogleLook,
  googleLook,
  googleMapTypeOf,
  HIDE_PLACES_STYLES,
  TILE_FADE_MS,
  viewTilesShown,
  whenDrawn,
} from "@/lib/googleMaps";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("googleLook", () => {
  /** googleLook against a fake GoogleMutant that logs what it's asked. */
  function fakeLook(initial: GoogleLook) {
    const calls: string[] = [];
    const apply = googleLook(
      {
        setMapType: (type) => calls.push(`type ${type}`),
        setStyles: (styles) => calls.push(`styles ${styles.length}`),
        addGoogleLayer: (name) => calls.push(`add ${name}`),
        removeGoogleLayer: (name) => calls.push(`remove ${name}`),
      },
      () => calls.push("redraw"),
      initial,
    );
    return { calls, apply };
  }
  const roadmap: GoogleLook = { type: "roadmap", transit: false, hidePlaces: false };
  const hidden = `styles ${HIDE_PLACES_STYLES.length}`;

  it("switches Google's transit lines only when the setting changes", () => {
    const { calls, apply } = fakeLook(roadmap);
    const transit = { ...roadmap, transit: true };
    // As created: nothing to do. A second TransitLayer would draw the lines twice.
    for (const look of [roadmap, transit, transit, roadmap, roadmap, transit]) apply(look);
    expect(calls).toEqual([
      ...["add TransitLayer", "redraw", "remove TransitLayer", "redraw"],
      ...["add TransitLayer", "redraw"],
    ]);
  });

  it("changes map type and places on the same map, one redraw per change", () => {
    const { calls, apply } = fakeLook({ ...roadmap, type: "hybrid" });
    apply({ ...roadmap, type: "hybrid" });
    expect(calls).toEqual([]); // created as hybrid already
    apply({ type: "satellite", transit: true, hidePlaces: true });
    expect(calls.splice(0)).toEqual(["type satellite", hidden, "add TransitLayer", "redraw"]);
    apply({ type: "terrain", transit: true, hidePlaces: false });
    expect(calls).toEqual(["type terrain", "styles 0", "redraw"]);
  });

  it("doesn't redraw for lines or places on Satellite, where Google shows none", () => {
    const { calls, apply } = fakeLook({ ...roadmap, type: "satellite" });
    apply({ type: "satellite", transit: true, hidePlaces: true });
    expect(calls.splice(0)).toEqual([hidden, "add TransitLayer"]);
    apply({ type: "hybrid", transit: true, hidePlaces: true });
    expect(calls).toEqual(["type hybrid", "redraw"]);
  });

  it("reads an unknown stored map type as Roadmap", () => {
    const stored = ["satellite", "terrain", "moon", "toString", "hasOwnProperty", undefined];
    expect(stored.map(googleMapTypeOf)).toEqual([
      ...["satellite", "terrain"],
      ...["roadmap", "roadmap", "roadmap", "roadmap"],
    ]);
  });
});

describe("whenDrawn", () => {
  /** Just enough of a Leaflet tile layer for whenDrawn: events and a view. */
  function fakeTileLayer() {
    const listeners = new Map<string, Set<() => void>>();
    const layer = {
      // Whether every tile of the current view has loaded.
      ready: false,
      redrawing: false,
      on: (type: string, fn: () => void) =>
        listeners.set(type, (listeners.get(type) ?? new Set()).add(fn)),
      off: (type: string, fn: () => void) => listeners.get(type)?.delete(fn),
      fire: (type: string) => [...(listeners.get(type) ?? [])].forEach((fn) => fn()),
      listening: () => [...listeners.values()].reduce((n, set) => n + set.size, 0),
    };
    const drawn = vi.fn();
    const stop = whenDrawn(
      layer,
      () => layer.ready,
      () => layer.redrawing,
      drawn,
    );
    // How often it was drawn `ms` from now.
    const drawnAfter = (ms: number) => {
      vi.advanceTimersByTime(ms);
      return drawn.mock.calls.length;
    };
    return { layer, drawnAfter, stop };
  }
  beforeEach(() => vi.useFakeTimers());

  it("counts the layer drawn once its view has loaded and faded in", () => {
    const { layer, drawnAfter } = fakeTileLayer();
    layer.fire("loading");
    expect(drawnAfter(TILE_FADE_MS * 4)).toBe(0);
    layer.ready = true;
    layer.fire("load");
    expect(drawnAfter(TILE_FADE_MS - 1)).toBe(0);
    expect(drawnAfter(1)).toBe(1);
    expect(layer.listening()).toBe(0);
    expect(drawnAfter(TILE_FADE_MS * 4)).toBe(1);
  });

  it("waits again when the view changes before the tiles have faded in", () => {
    const { layer, drawnAfter } = fakeTileLayer();
    layer.ready = true;
    layer.fire("load");
    drawnAfter(100);
    layer.ready = false; // e.g. the game's view is fitted
    layer.fire("loading");
    expect(drawnAfter(TILE_FADE_MS * 4)).toBe(0);
    layer.ready = true;
    layer.fire("tileload");
    expect(drawnAfter(TILE_FADE_MS)).toBe(1);
  });

  it("waits for the tiles of a pending redraw", () => {
    const { layer, drawnAfter } = fakeTileLayer();
    layer.ready = true;
    layer.redrawing = true; // tiles from before the transit lines
    layer.fire("load");
    expect(drawnAfter(TILE_FADE_MS * 4)).toBe(0);
    layer.redrawing = false;
    layer.fire("loading");
    layer.fire("load");
    expect(drawnAfter(TILE_FADE_MS)).toBe(1);
  });

  it("waits for a redraw that starts while the tiles fade in", () => {
    const { layer, drawnAfter } = fakeTileLayer();
    layer.ready = true;
    layer.fire("load");
    drawnAfter(100);
    layer.redrawing = true; // e.g. the server's preferences arrive
    expect(drawnAfter(TILE_FADE_MS * 4)).toBe(0);
    layer.redrawing = false;
    layer.fire("load");
    expect(drawnAfter(TILE_FADE_MS)).toBe(1);
  });

  it("notices a loaded view without a load event", () => {
    // A tile of an earlier view that never arrives keeps Leaflet from
    // firing "load"; it is dropped without an event.
    const { layer, drawnAfter } = fakeTileLayer();
    layer.fire("loading");
    drawnAfter(TILE_FADE_MS * 4);
    layer.ready = true;
    expect(drawnAfter(TILE_FADE_MS * 3)).toBe(1);
  });

  it("stops waiting when told to", () => {
    const { layer, drawnAfter, stop } = fakeTileLayer();
    layer.ready = true;
    layer.fire("load");
    stop();
    drawnAfter(TILE_FADE_MS * 8);
    layer.fire("load");
    expect(drawnAfter(TILE_FADE_MS * 8)).toBe(0);
    expect(layer.listening()).toBe(0);
  });
});

describe("viewTilesShown", () => {
  const now = 1_000_000;
  /**
   * A Leaflet GridLayer as far as viewTilesShown reads it, at zoom 15 with
   * tiles x 10-12, y 20-21 on screen, all loaded and faded in. Leaflet keeps
   * marking tiles up to two beyond the screen `current`.
   */
  function fakeGrid() {
    const tiles: Record<string, { current: boolean; loaded?: number }> = {};
    for (let x = 10; x <= 12; x++)
      for (let y = 20; y <= 21; y++)
        tiles[`${x}:${y}:15`] = { current: true, loaded: now - TILE_FADE_MS };
    const grid: any = {
      _map: { getCenter: () => "center" },
      _tileZoom: 15,
      _tiles: tiles,
      _getTiledPixelBounds: (center: unknown) => ({ center }),
      _pxBoundsToTileRange: () => ({ min: { x: 10, y: 20 }, max: { x: 12, y: 21 } }),
      _isValidTile: (c: { y: number }) => c.y >= 0,
      _tileCoordsToKey: (c: { x: number; y: number; z: number }) => `${c.x}:${c.y}:${c.z}`,
    };
    const shown = () => viewTilesShown(grid, (x, y, z) => ({ x, y, z }), now);
    return { grid, tiles, shown };
  }

  it("needs every tile on screen loaded and faded in", () => {
    const { tiles, shown } = fakeGrid();
    expect(shown()).toBe(true);
    tiles["11:21:15"] = { current: true }; // one still loading
    expect(shown()).toBe(false);
    tiles["11:21:15"] = { current: true, loaded: now - 50 }; // fading in
    expect(shown()).toBe(false);
    delete tiles["11:21:15"]; // not even requested yet (mid-drag)
    expect(shown()).toBe(false);
    for (const key in tiles) delete tiles[key]; // none yet
    expect(shown()).toBe(false);
  });

  it("ignores a tile just off screen that never arrived", () => {
    // A short pan left this tile in Leaflet's buffer, still `current`,
    // and off screen Google never delivers it.
    const { tiles, shown } = fakeGrid();
    tiles["13:21:15"] = { current: true };
    tiles["9:20:15"] = { current: true };
    expect(shown()).toBe(true);
  });

  it("leaves out columns past the world's edge on a layer that doesn't wrap", () => {
    // EPSG:3857 wraps longitudes, so Leaflet's _isValidTile accepts
    // column 12 although the world at this zoom ends at 11; Google's
    // layer (noWrap) never gets a tile there.
    const { grid, tiles, shown } = fakeGrid();
    grid.options = { noWrap: true };
    grid._globalTileRange = { min: { x: 0, y: 0 }, max: { x: 11, y: 40 } };
    delete tiles["12:20:15"];
    delete tiles["12:21:15"];
    expect(shown()).toBe(true);
    // A layer that wraps would load it: still needed there.
    grid.options.noWrap = false;
    expect(shown()).toBe(false);
  });

  it("isn't shown while the map zooms, or without a map or a tile zoom", () => {
    for (const change of [
      (grid: any) => (grid._map._animatingZoom = true),
      (grid: any) => (grid._tileZoom = undefined),
      (grid: any) => (grid._map = null),
    ]) {
      const { grid, shown } = fakeGrid();
      change(grid);
      expect(shown()).toBe(false);
    }
  });
});

describe("loading Google's API", () => {
  /** A browser with no network: a window, a navigator and a script loader. */
  async function stubBrowser(onLine: boolean) {
    const win = new EventTarget() as EventTarget & Record<string, any>;
    const scripts: { src: string; onerror?: () => void; remove(): void }[] = [];
    vi.stubGlobal("window", win);
    const nav = { onLine };
    vi.stubGlobal("navigator", nav);
    vi.stubGlobal("document", {
      createElement: () => ({ remove() {} }),
      head: { appendChild: (script: (typeof scripts)[number]) => scripts.push(script) },
    });
    // googleMaps.ts reads the connection and listens for changes on import.
    vi.resetModules();
    const google = await import("@/lib/googleMaps");
    return {
      ...google,
      win,
      scripts,
      /** The browser's connection changes, as the browser reports it. */
      setOnline: (online: boolean) => {
        nav.onLine = online;
        win.dispatchEvent(new Event(online ? "online" : "offline"));
      },
      /** Google's loader arriving: the API, then its ready callback. */
      arrive: () => {
        win.google = { maps: { importLibrary: async () => ({}) } };
        win.__searchlightGoogleMapsReady();
      },
      /** A script failing to load, as the window sees it. */
      scriptFailed: (
        path: string,
        host = "https://maps.googleapis.com/maps-api-v3/api/js/66/12d",
      ) => {
        const failed = new Event("error");
        Object.defineProperty(failed, "target", {
          value: { tagName: "SCRIPT", src: `${host}/${path}`, remove() {} },
        });
        win.dispatchEvent(failed);
      },
      /** A load that times out. */
      timedOut: async () => {
        const first = google.loadGoogleMapsApi();
        vi.advanceTimersByTime(google.GOOGLE_MAPS_LOAD_TIMEOUT_MS);
        await expect(first).rejects.toThrow();
      },
    };
  }

  it("falls back while offline, but not once Google's map has drawn", async () => {
    const { googleMapsProblem, googleMapDrawn, setOnline } = await stubBrowser(false);
    expect(googleMapsProblem.get()).toBe("offline");
    setOnline(true);
    expect(googleMapsProblem.get()).toBeNull();
    setOnline(false);
    expect(googleMapsProblem.get()).toBe("offline");
    setOnline(true);
    // CARTO, as the stand-in, has hardly any tiles cached for a Google user.
    googleMapDrawn();
    setOnline(false);
    expect(googleMapsProblem.get()).toBeNull();
  });

  it("loads Google's quarterly release once, and retries a failed script once back online", async () => {
    const { googleMapsProblem, loadGoogleMapsApi, scripts, setOnline } = await stubBrowser(true);
    const first = loadGoogleMapsApi();
    expect(loadGoogleMapsApi()).toBe(first); // one load per page
    expect(new URL(scripts[0].src).searchParams.get("v")).toBe("quarterly");
    scripts[0].onerror?.();
    await expect(first).rejects.toThrow();
    expect(googleMapsProblem.get()).toBe("load-failed");

    setOnline(true);
    expect(googleMapsProblem.get()).toBeNull();
    void loadGoogleMapsApi().catch(() => {});
    expect(scripts).toHaveLength(2);
  });

  it("gives up on a stalled load, then waits for that script on retry", async () => {
    vi.useFakeTimers();
    const { googleMapsProblem, loadGoogleMapsApi, scripts, setOnline, arrive, timedOut } =
      await stubBrowser(true);
    await timedOut();
    expect(googleMapsProblem.get()).toBe("load-failed");
    // Back online, the stalled script finally arrives: no second script.
    setOnline(true);
    const retry = loadGoogleMapsApi();
    expect(scripts).toHaveLength(1);
    arrive();
    await expect(retry).resolves.toBeUndefined();
    expect(googleMapsProblem.get()).toBeNull();
  });

  it("shows Google after all when a timed-out load finishes late", async () => {
    vi.useFakeTimers();
    const { googleMapsProblem, loadGoogleMapsApi, scripts, arrive, timedOut } =
      await stubBrowser(true);
    await timedOut();
    expect(googleMapsProblem.get()).toBe("load-failed");
    // No offline/online in between: the browser never noticed.
    arrive();
    await vi.waitFor(() => expect(googleMapsProblem.get()).toBeNull());
    await expect(loadGoogleMapsApi()).resolves.toBeUndefined();
    expect(scripts).toHaveLength(1);
  });

  // Offline when it times out, or once it has: it finishes while offline.
  it.each([true, false])(
    "stays on CARTO until back online when a timed-out load finishes offline (offline first: %s)",
    async (offlineFirst) => {
      vi.useFakeTimers();
      const google = await stubBrowser(true);
      const { googleMapsProblem, loadGoogleMapsApi, scripts, setOnline, arrive } = google;
      if (offlineFirst) setOnline(false);
      await google.timedOut();
      // Not "load-failed" while offline.
      expect(googleMapsProblem.get()).toBe(offlineFirst ? "offline" : "load-failed");
      setOnline(false);
      arrive();
      await vi.runAllTimersAsync();
      expect(googleMapsProblem.get()).toBe(offlineFirst ? "offline" : "load-failed");

      // Back online: Google again, from the script already in the page.
      setOnline(true);
      expect(googleMapsProblem.get()).toBeNull();
      await expect(loadGoogleMapsApi()).resolves.toBeUndefined();
      expect(scripts).toHaveLength(1);
    },
  );

  it("stops trying after Google rejects the key, also when the load times out", async () => {
    vi.useFakeTimers();
    const google = await stubBrowser(true);
    const { googleMapsProblem, win, setOnline, arrive } = google;
    const first = google.loadGoogleMapsApi();
    win.gm_authFailure();
    expect(googleMapsProblem.get()).toBe("auth-failed");
    setOnline(true);
    expect(googleMapsProblem.get()).toBe("auth-failed");
    vi.advanceTimersByTime(google.GOOGLE_MAPS_LOAD_TIMEOUT_MS);
    await expect(first).rejects.toThrow();
    expect(googleMapsProblem.get()).toBe("auth-failed");
    arrive();
    await vi.runAllTimersAsync();
    expect(googleMapsProblem.get()).toBe("auth-failed");
  });

  it("starts a new loader once Google's main script has failed", async () => {
    const google = await stubBrowser(true);
    const { googleMapsProblem, loadGoogleMapsApi, win, scripts, scriptFailed, arrive } = google;
    const first = loadGoogleMapsApi();
    // The loader ran, defining what it does before the main script...
    win.google = { maps: { __gjsload__() {}, Load() {}, modules: {} } };
    // ...but the main script it added failed: no timeout wait.
    scriptFailed("main.js");
    await expect(first).rejects.toThrow();
    expect(googleMapsProblem.get()).toBe("load-failed");

    google.setOnline(true);
    const retry = loadGoogleMapsApi();
    expect(scripts).toHaveLength(2);
    arrive();
    await expect(retry).resolves.toBeUndefined();
    expect(googleMapsProblem.get()).toBeNull();
  });

  it("ignores errors from other scripts", async () => {
    const { googleMapsProblem, loadGoogleMapsApi, scriptFailed, arrive } = await stubBrowser(true);
    const first = loadGoogleMapsApi();
    scriptFailed("other.js", "https://example.com");
    arrive();
    await expect(first).resolves.toBeUndefined();
    expect(googleMapsProblem.get()).toBeNull();
  });

  it("notes a module failing before the map has drawn, until it draws after all", async () => {
    const google = await stubBrowser(true);
    const { googleMapsProblem, googleModuleFailed, googleMapDrawn, scriptFailed } = google;
    const load = google.loadGoogleMapsApi();
    google.arrive();
    await expect(load).resolves.toBeUndefined();
    // Maybe a module the map needs to draw, maybe not (stats). CARTO
    // stands in either way; Google stays on.
    scriptFailed("map.js");
    expect(googleModuleFailed.get()).toBe(true);
    expect(googleMapsProblem.get()).toBeNull();
    googleMapDrawn();
    expect(googleModuleFailed.get()).toBe(false);
    // Once drawn, a failing module changes nothing.
    scriptFailed("map.js");
    expect(googleModuleFailed.get()).toBe(false);
  });
});
