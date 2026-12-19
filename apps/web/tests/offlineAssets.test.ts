// What the app keeps for a bad connection (map tiles, pages, the font
// stylesheet), what it serves them as, and the storage it no longer uses.
import { readFileSync } from "node:fs";
import { extname, relative, resolve } from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { removeRetiredStorage, RETIRED_CACHES, RETIRED_STORAGE_KEYS } from "@/lib/bootstrap";
import { FONT_STYLESHEET_URL, keepFontStyles, responseWithin } from "@/lib/fonts";
import { pageCacheKey, precacheUrl } from "@/lib/pageCache";
import { retryFailedTiles, retryTilesWhenOnline } from "@/lib/retryTiles";
import { isOsmTileUrl, isTileUrl, tileCacheKey } from "@/lib/tileCache";

import { filesUnder, hangUntilAborted } from "./helpers/browserFakes";

const web = resolve(__dirname, "..");
const read = (path: string) => readFileSync(resolve(web, path), "utf8");

describe("map tiles", () => {
  test.each([
    ["https://a.basemaps.cartocdn.com/dark_all/10/524/351.png", true, false],
    ["https://d.basemaps.cartocdn.com/light_all/3/4/2@2x.png", true, false],
    ["https://tile.openstreetmap.org/10/524/351.png", true, true],
    ["https://tile.thunderforest.com/transport/1/0/0.png?apikey=k", true, false],
    ["https://e.basemaps.cartocdn.com/dark_all/1/0/0.png", false, false],
    ["https://basemaps.cartocdn.com.evil.test/1/0/0.png", false, false],
    ["http://tile.openstreetmap.org/1/0/0.png", false, false],
    ["https://photon.komoot.io/api?q=x", false, false],
    ["https://api.example.test/sessions", false, false],
  ])("%s is a tile: %s, an OpenStreetMap one: %s", (url, tile, osm) => {
    expect([isTileUrl(new URL(url)), isOsmTileUrl(new URL(url))]).toEqual([tile, osm]);
  });

  test("are kept under one key for every CARTO subdomain, and their URL otherwise", () => {
    const carto = ["a", "b", "c", "d"].map((s) =>
      tileCacheKey(`https://${s}.basemaps.cartocdn.com/dark_all/10/524/351.png`),
    );
    expect(new Set(carto)).toEqual(
      new Set(["https://basemaps.cartocdn.com/dark_all/10/524/351.png"]),
    );
    for (const url of [
      "https://tile.thunderforest.com/transport/1/0/0.png?apikey=k",
      "https://tile.openstreetmap.org/1/0/0.png",
    ]) {
      expect(tileCacheKey(url)).toBe(url);
    }
  });

  type Coords = { x: number; y: number; z: number };
  const at = (x: number): Coords => ({ x, y: 1, z: 15 });
  // A Leaflet tile layer as far as the retry reads it.
  function fakeLayer(keys: string[]) {
    const once = new Map<string, () => void>();
    return {
      _map: {} as unknown,
      _tiles: Object.fromEntries(keys.map((k) => [k, {}])) as Record<string, unknown>,
      removed: [] as string[],
      updates: 0,
      _tileCoordsToKey: (c: Coords) => `${c.x}:${c.y}:${c.z}`,
      _removeTile(key: string) {
        this.removed.push(key);
        delete this._tiles[key];
      },
      _update() {
        this.updates++;
      },
      once: (type: string, fn: () => void) => void once.set(type, fn),
      // Taken off the map, as react-leaflet does on unmount.
      removeFromMap() {
        this._map = undefined;
        once.get("remove")?.();
      },
    };
  }
  const on = (event: "tileerror" | "tileload" | "tileunload", layer: object, x: number) =>
    retryTilesWhenOnline[event]({ target: layer, coords: at(x) } as never);

  test("that failed are asked for again on reconnecting, once, and only those", () => {
    const layer = fakeLayer(["1:1:15", "2:1:15", "3:1:15"]);
    on("tileerror", layer, 2);
    retryFailedTiles();
    expect([layer.removed, layer.updates]).toEqual([["2:1:15"], 1]);
    retryFailedTiles();
    expect(layer.updates).toBe(1);
  });

  test("that loaded since they failed, or whose layer left the map, are left alone", () => {
    // Failed, panned away (dropped), back: it loaded this time.
    const layer = fakeLayer(["1:1:15", "2:1:15"]);
    on("tileerror", layer, 1);
    on("tileunload", layer, 1);
    on("tileerror", layer, 2);
    on("tileload", layer, 2);
    const gone = fakeLayer(["1:1:15"]);
    on("tileerror", gone, 1);
    gone.removeFromMap();
    gone._map = {}; // even were it back with the same tile
    retryFailedTiles();
    expect([layer.removed, layer.updates, gone.removed]).toEqual([[], 0, []]);
  });
});

describe("pages", () => {
  test.each([
    ["index.html", "/"],
    ["map/index.html", "/map/"],
    ["local/index.html", "/local/"],
    ["games/import/index.html", "/games/import/"],
    ["_astro/client.abc123.js", "_astro/client.abc123.js"],
    ["manifest.webmanifest", "manifest.webmanifest"],
  ])("precache %s as %s", (file, url) => {
    expect(precacheUrl(file)).toBe(url);
    if (file.endsWith(".html")) expect(pageCacheKey(new URL(url, "https://app.test"))).toBe(url);
  });

  test.each([
    ["/map", "/map/"],
    ["/map/", "/map/"],
    ["/games/import", "/games/import/"],
    ["/", "/"],
    ["/play?token=abc", "/play/"],
    ["/local?url=https%3A%2F%2Fexample.com%2Fg.json", "/local/"],
    ["/local?link=abc", "/local/"],
    ["/map/?x=1#y", "/map/"],
    ["/?returnTo=%2Fmap", "/"],
    ["/index.html", "/"],
    ["/map/index.html", "/map/"],
  ])("are found at %s as %s", (url, key) => {
    expect(pageCacheKey(new URL(url, "https://app.test"))).toBe(key);
  });
});

describe("the font stylesheet", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  test("is the one every page links, and is kept as the service worker installs", async () => {
    const layout = read("src/layouts/Layout.astro");
    expect(layout).toContain("href={FONT_STYLESHEET_URL}");
    expect(layout).not.toContain("fonts.googleapis.com/css");
    expect(FONT_STYLESHEET_URL).toMatch(
      /^https:\/\/fonts\.googleapis\.com\/css2\?.*&display=swap$/,
    );
    const put = vi.fn(async (_: Request) => {});
    await keepFontStyles({ put }, 10_000, async () => new Response("@font-face{}"));
    const [request] = put.mock.calls[0];
    expect([request.url, request.mode]).toEqual([FONT_STYLESHEET_URL, "cors"]);
  });

  test.each([
    ["Google answers with an error", async () => new Response("", { status: 503 })],
    ["offline", () => Promise.reject(new TypeError("Failed to fetch"))],
    ["on a hanging connection", (_: unknown, init?: RequestInit) => hangUntilAborted(init)],
  ])("isn't kept, nor fails the install, %s", async (_, fetcher) => {
    const put = vi.fn(async () => {});
    const keeping = keepFontStyles({ put }, 10_000, fetcher);
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(keeping).resolves.toBeUndefined();
    expect(put).not.toHaveBeenCalled();
  });

  test("is waited for by a page until it comes, it times out or there's none", async () => {
    const response = new Response("@font-face{}");
    await expect(responseWithin(Promise.resolve(response), 3_000)).resolves.toBe(response);
    expect((await responseWithin(Promise.reject(new Error("no-response")), 3_000)).type).toBe(
      "error",
    );
    let settled: Response | undefined;
    void responseWithin(new Promise(() => {}), 3_000).then((r) => (settled = r));
    await vi.advanceTimersByTimeAsync(2_999);
    expect(settled).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(settled?.type).toBe("error");
  });
});

describe("files in public/", () => {
  // nginx.conf's /skills/ location, and the types it gives each extension.
  const skillsBlock = () => {
    const conf = read("nginx.conf");
    const start = conf.indexOf("location ^~ /skills/ {");
    expect(start).toBeGreaterThan(-1);
    return conf.slice(start, conf.indexOf("\n    }\n", start));
  };
  const skillsTypes = () =>
    new Map(
      (/types \{([^}]*)\}/.exec(skillsBlock())?.[1] ?? "")
        .split(";")
        .map((line) => line.trim().split(/\s+/))
        .filter((words) => words.length === 2)
        .map(([type, ext]) => [ext, type]),
    );
  // The guide is read as text, and browsers load the scripts as modules
  // only with a JavaScript type.
  const SKILLS_TYPES = { md: "text/plain", mjs: "text/javascript" };
  // Extensions nginx's own mime.types gives a type that browsers show or use.
  const STOCK_TYPES = "css html ico jpg js json mp3 png svg txt webp woff2".split(" ");
  const ext = (file: string) => extname(file).slice(1);

  test("each have a content type nginx knows", () => {
    const pub = resolve(web, "public");
    const unknown = filesUnder(pub)
      .map((f) => relative(pub, f))
      .filter((f) => !f.startsWith("skills/") && f !== "_headers" && !STOCK_TYPES.includes(ext(f)));
    expect(unknown).toEqual([]);
  });

  test("under skills/ open in a tab, with nginx and on Cloudflare", () => {
    expect(Object.fromEntries(skillsTypes())).toEqual(SKILLS_TYPES);
    for (const file of filesUnder(resolve(web, "public/skills"))) {
      expect(Object.keys(SKILLS_TYPES), file).toContain(ext(file));
    }
    const block = skillsBlock();
    expect(block).toContain("charset utf-8;");
    expect(block).toContain("include /etc/nginx/security-headers.conf;");
    expect(block).toContain("try_files $uri =404;");
    const headers = read("public/_headers");
    for (const [ext, type] of skillsTypes()) {
      expect(headers).toContain(`/skills/*.${ext}\n  Content-Type: ${type}; charset=utf-8\n`);
    }
  });
});

describe("retired storage", () => {
  afterEach(() => vi.unstubAllGlobals());

  test("goes: old settings and OpenStreetMap caches, keeping the rest", () => {
    const store = new Map(
      [
        "mapGeoLocation",
        "customStations",
        "showTutorials",
        "jetlag-annotations-v1",
        "disabledStations",
        "disabledZones",
      ].map((key) => [key, "{}"]),
    );
    vi.stubGlobal("localStorage", { removeItem: (key: string) => store.delete(key) });
    const deleteCache = vi.fn(async (_: string) => true);
    vi.stubGlobal("caches", { delete: deleteCache });
    removeRetiredStorage();
    expect([...store.keys()]).toEqual(["disabledZones"]);
    expect(deleteCache.mock.calls.map(([name]) => name)).toEqual(RETIRED_CACHES);
  });

  test("tolerates storage that throws", () => {
    const insecure = () => new DOMException("The operation is insecure.", "SecurityError");
    vi.stubGlobal("localStorage", {
      removeItem: () => {
        throw insecure();
      },
    });
    vi.stubGlobal("caches", { delete: () => Promise.reject(insecure()) });
    expect(() => removeRetiredStorage()).not.toThrow();
  });

  test("names no key the app still stores", () => {
    const live = new Set<string>();
    const key = String.raw`(?:"([^"]+)"|(\w+))`;
    const patterns = [
      String.raw`persistent(?:Atom|Map)\s*(?:<[\s\S]*?>)?\s*\(\s*${key}`,
      String.raw`Storage\(\s*"localStorage",\s*${key}`,
      String.raw`localStorage\.\w+\(\s*${key}`,
    ].map((pattern) => new RegExp(pattern, "g"));
    for (const file of filesUnder(resolve(web, "src")).filter((f) => /\.tsx?$/.test(f))) {
      const source = readFileSync(file, "utf8");
      // A key is a string, or a constant defined in the same module.
      const constants = new Map(
        [...source.matchAll(/const (\w+) = "([^"]+)"/g)].map(([, name, value]) => [name, value]),
      );
      for (const pattern of patterns) {
        for (const [, literal, name] of source.matchAll(pattern)) {
          const value = literal ?? constants.get(name);
          if (value) live.add(value);
        }
      }
    }
    // The last one is defined as a constant.
    for (const key of ["disabledZones", "lastGameView", "taibled-last-session"]) {
      expect(live).toContain(key);
    }
    expect(RETIRED_STORAGE_KEYS.filter((key) => live.has(key))).toEqual([]);
  });
});
