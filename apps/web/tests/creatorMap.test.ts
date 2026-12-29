import { afterEach, describe, expect, it, vi } from "vitest";

import { whatWentOff } from "@/components/creator/area/finishArea";
import {
  addSelected,
  countText,
  itemAt,
  itemsWhere,
  joining,
  keepOnlyAction,
  moveAction,
  onlySelected,
  removal,
  togglePin,
  toggleSelected,
} from "@/components/creator/map/items";
import { Arrivals } from "@/components/creator/map/motion";
import { findSpots, nameNearby } from "@/components/creator/map/spots";
import { latOf, lngOf, worldPerMeter, worldX, worldY } from "@/components/creator/map/world";
import {
  type Area,
  areaFromCorners,
  areaKm2,
  combineAreas,
  isTownIn,
  neighborsOf,
  reachesBeyond,
  renameArea,
  simplifyArea,
} from "@/lib/creator/areaOps";
import { boundsToShow, withoutFarIslands } from "@/lib/creator/playArea";
import { mainTownIn } from "@/lib/creator/sources/mainTown";
import { emptyDoc } from "@/lib/creator/state/defaults";
import {
  type CreatorDoc,
  type Layer,
  railPlaceOf,
  reduce,
  type Station,
} from "@/lib/creator/state/doc";

import { areaOf, box, stubFetch } from "./helpers/creatorFixtures";

const square = (w: number, s: number, e: number, n: number): Area => ({
  type: "Polygon",
  coordinates: [box(w, s, e, n)],
});
const holes = (area: Area | null) => (area?.type === "Polygon" ? area.coordinates.length - 1 : -1);

describe("changing the play area", () => {
  const city = square(8.5, 47.3, 8.6, 47.4);
  const east = { outline: square(8.6, 47.3, 8.7, 47.4) };
  const far = { outline: square(8.8, 47.3, 8.9, 47.4) };

  it("adds, cuts out and replaces", () => {
    const both = combineAreas(city, east.outline, "add");
    expect(areaKm2(both!)).toBeCloseTo(2 * areaKm2(city), 1);
    expect(areaKm2(combineAreas(both, east.outline, "cut")!)).toBeCloseTo(areaKm2(city), 1);
    expect(areaKm2(combineAreas(city, far.outline, "only")!)).toBeCloseTo(areaKm2(city), 1);
    expect(combineAreas(city, city, "cut")).toBeNull();
    expect(combineAreas(null, city, "cut")).toBeNull();
  });

  it("closes the gaps where outlines don't quite meet, but keeps real holes", () => {
    // About 15 m apart, inside a frame that joins them at both ends.
    const almost = square(8.6002, 47.31, 8.7, 47.39);
    const frame = combineAreas(
      square(8.5, 47.39, 8.7, 47.4),
      square(8.5, 47.3, 8.7, 47.31),
      "add",
    )!;
    const joined = combineAreas(combineAreas(city, almost, "add"), frame, "add");
    expect(holes(joined)).toBe(0);
    expect(holes(combineAreas(city, square(8.54, 47.34, 8.55, 47.35), "cut"))).toBe(1);
  });

  it("makes something of any corners drawn", () => {
    expect(
      areaFromCorners([
        [8, 47],
        [8.1, 47],
      ]),
    ).toBeNull();
    expect(
      areaFromCorners([
        [8, 47],
        [8.1, 47],
        [8.2, 47],
      ]),
    ).toBeNull();
    const crossed = areaFromCorners([
      [8, 47],
      [8.1, 47.1],
      [8.1, 47],
      [8, 47.1],
    ]);
    expect(crossed?.type).toBe("MultiPolygon");
  });

  it("knows which towns are in it, and which touch it", () => {
    expect(isTownIn(city, square(8.44, 47.3, 8.54, 47.4))).toBe(false);
    expect(isTownIn(city, square(8.48, 47.3, 8.58, 47.4))).toBe(true);
    expect(neighborsOf(city, [{ outline: city }, east, far])).toEqual([east]);
  });

  it("knows when it reaches beyond what is downloaded", () => {
    expect(reachesBeyond(city, city)).toBe(false);
    expect(reachesBeyond(combineAreas(city, east.outline, "add")!, city)).toBe(true);
  });

  it("names the area after what is in it", () => {
    const town = (name: string, areaKm2 = 10) => ({ name, areaKm2 });
    const [boston, salem, lynn] = [town("Boston", 200), town("Salem", 40), town("Lynn", 30)];
    expect(renameArea("Boston", [boston], [boston, salem], "town")).toBe("Boston + 1 town");
    const three = "Boston + 2 towns";
    expect(renameArea("Boston + 1 town", [boston, salem], [boston, salem, lynn], "town")).toBe(
      three,
    );
    expect(renameArea(three, [boston, salem, lynn], [boston], "town")).toBe("Boston");
    expect(renameArea(three, [boston, salem, lynn], [salem, lynn], "town")).toBe("Salem + 1 town");
    // In another language than the map's.
    expect(renameArea("Geneva", [town("Genève")], [town("Carouge")], "town")).toBe("Carouge");
    // A canton isn't one of its towns.
    const canton = [salem, lynn];
    expect(renameArea("Canton", canton, [...canton, boston], "town")).toBe("Canton + 1 town");
    expect(renameArea("Canton", canton, [salem], "town")).toBe("Salem");
    const manchester = ["Manchester", "Bury", "Bolton", "Wigan"].map((name) => town(name));
    const [city, bury, bolton, wigan] = manchester;
    const warrington = town("Warrington", 180);
    const rename = (now: typeof manchester) =>
      renameArea("Greater Manchester", manchester, now, "town");
    expect(rename([city, bury, bolton, warrington])).toBe("Greater Manchester");
    expect(rename([...manchester, warrington])).toBe("Greater Manchester + 1 town");
    expect(rename([city, wigan, warrington])).toBe("Manchester + 2 towns");
    const around = [boston, salem, lynn];
    const added = ["Hull", "Quincy", "Milton"].map((name) => town(name));
    const swapped = [boston, ...added];
    expect(renameArea("Boston and around", around, swapped, "town")).toBe("Boston + 3 towns");
    expect(renameArea("Boston and around", around, [boston, salem], "town")).toBe(
      "Boston and around",
    );
  });

  it("drops needless detail", () => {
    const [ring] = square(8.5, 47.3, 8.6, 47.4).coordinates as [number, number][][];
    const detailed = ring.flatMap(([x, y], i) => [[x, y], ...(i === 0 ? [[x + 0.05, y]] : [])]);
    expect(simplifyArea({ type: "Polygon", coordinates: [detailed] })).toEqual(city);
  });
});

const station = (uid: string, lng: number, more = {}) => ({
  uid,
  name: uid,
  lng,
  lat: 47.35,
  enabled: true,
  osmId: uid,
  modePriority: 3,
  modes: ["tram" as const],
  ...more,
});
const museums: Layer = {
  id: "museums",
  name: "Museum",
  family: "points",
  enabledFor: ["matching"],
  color: "#0288D1",
  vertexCount: 2,
  items: [8.52, 8.58].map((lng, i) => ({
    uid: `m${i}`,
    name: `m${i}`,
    ref: `node/${i}`,
    enabled: true,
    geometry: { type: "Point", coordinates: [lng, 47.35] },
  })),
};
const doc: CreatorDoc = {
  ...emptyDoc(),
  playArea: areaOf(box(8.5, 47.3, 8.6, 47.4)),
  stationRules: { modes: ["tram"], spacing: 0, keepRail: false },
  stations: [station("a", 8.51), station("b", 8.53), station("c", 8.57)],
  layers: [museums],
};
/** With a question whose places are the stations themselves. */
const withTrains: CreatorDoc = {
  ...doc,
  layers: [
    museums,
    {
      ...{ ...museums, id: "trains", name: "Rail Station", source: { key: "rail_station" } },
      items: doc.stations.map(({ uid, name, lng, lat }) => ({
        ...{ uid: railPlaceOf(uid), name, enabled: true },
        geometry: { type: "Point", coordinates: [lng, lat] },
      })),
    },
  ],
};
const home = {
  panel: { id: "home" },
  highlight: null,
  showRemoved: false,
  tool: { id: "select" },
  selection: { places: {} },
  hasPlaces: true,
  workedOn: null,
} as const;
const on = (d: CreatorDoc) => d.stations.filter((s) => s.enabled).map((s) => s.uid);

describe("selecting on the map", () => {
  const west = itemsWhere(doc, home, (lng) => lng < 8.55);

  it("finds stations and the places of the questions shown", () => {
    expect(west).toEqual({ stations: ["a", "b"], places: { museums: ["m0"] } });
    const inQuestion = { ...home, panel: { id: "question", layerId: "other" } } as const;
    expect(itemsWhere(doc, inQuestion, () => true).places).toEqual({});
  });

  it("leaves places out while they aren't on the map, except those worked on", () => {
    const shown = (more: object) =>
      Object.keys(itemsWhere(doc, { ...home, hasPlaces: false, ...more }, () => true).places);
    expect(shown({})).toEqual([]);
    expect(shown({ highlight: { layerId: "museums" } })).toEqual(["museums"]);
    expect(shown({ selection: { places: { museums: ["m0"] } } })).toEqual(["museums"]);
    expect(shown({ tool: { id: "place", layerId: "museums" } })).toEqual(["museums"]);
    expect(shown({ workedOn: "museums" })).toEqual(["museums"]);
  });

  it("finds a pin by all that is drawn of it, and small ones from beside too", () => {
    const zoom = 14;
    const scale = 2 ** zoom;
    const view = { scale, zoom, left: worldX(8.5), top: worldY(47.4), width: 9000, height: 9000 };
    const beside = (lng: number, px: number, reach: number, more: object = {}) => {
      const ui = { ...home, selection: { stations: [], places: {} }, ...more };
      const x = (worldX(lng) - view.left) * scale + px;
      return itemAt(doc, ui, view, [x, (worldY(47.35) - view.top) * scale], reach)?.uid;
    };
    // An icon pin in its open question, else a dot.
    const open = { panel: { id: "question", layerId: "museums" } };
    expect([12, 14].map((px) => beside(8.52, px, 0, open))).toEqual(["m0", undefined]);
    expect([6, 8].map((px) => beside(8.52, px, 0))).toEqual(["m0", undefined]);
    // A selected station is drawn larger.
    const selection = { stations: ["b"], places: {} };
    expect([8, 10].map((px) => beside(8.53, px, 0, { selection }))).toEqual(["b", undefined]);
    expect([8, 11].map((px) => beside(8.53, px, 10))).toEqual(["b", undefined]);
  });

  it("takes a train station and its place in a question for one pin", () => {
    const zoom = 15;
    const scale = 2 ** zoom;
    const view = { scale, zoom, left: worldX(8.5), top: worldY(47.4), width: 9000, height: 9000 };
    const at = (px: number, more: object = {}) => {
      const ui = { ...home, selection: { stations: [], places: {} }, ...more };
      const x = (worldX(8.51) - view.left) * scale + px;
      return itemAt(withTrains, ui, view, [x, (worldY(47.35) - view.top) * scale], 10)?.uid;
    };
    expect([0, 6, 9, 12].map((px) => at(px))).toEqual(["a", "a", "a", "a"]);
    // Its question is about the places.
    expect(at(9, { panel: { id: "question", layerId: "trains" } })).toBe(railPlaceOf("a"));
    const place = railPlaceOf("a");
    const selection = { stations: [], places: { trains: [place] } };
    expect([0, 3, 9].map((px) => at(px, { selection }))).toEqual([place, place, place]);

    // Both go when it is taken out of what is selected, wherever it is clicked.
    const both = { stations: ["a", "b"], places: { trains: [place] } };
    expect([0, 3, 9].map((px) => at(px, { selection: both }))).toEqual(["a", "a", "a"]);
    const left = togglePin(withTrains, both, { uid: "a" });
    expect(left).toEqual({ stations: ["b"], places: { trains: [] } });
    expect(togglePin(withTrains, left, { uid: "a" }).stations).toEqual(["b", "a"]);
    // A place somewhere else is a pin of its own.
    const by: [number, number] = [0.01, 0];
    const apart = reduce(withTrains, { type: "places/edit", id: "trains", uids: [place], patch: { by } }); // prettier-ignore
    expect(togglePin(apart, both, { uid: "a" }).places).toEqual({ trains: [place] });
  });

  it("adds, toggles and counts", () => {
    const less = toggleSelected(west, { uid: "a" });
    expect(less.stations).toEqual(["b"]);
    expect(onlySelected(less)).toBeNull();
    const place = toggleSelected(less, { uid: "b" });
    expect(onlySelected(place)).toEqual({ uid: "m0", layerId: "museums" });
    expect(addSelected(place, west)).toEqual(west);
    expect(countText(west)).toBe("3 items");
    expect(countText(place)).toBe("1 place");
  });

  it("removes the selected ones or all others, of the selected kinds only", () => {
    const { action, label } = removal(doc, { stations: ["a"], places: {} });
    expect(label).toBe("a removed");
    expect(on(reduce(doc, action))).toEqual(["b", "c"]);
    const kept = reduce(doc, keepOnlyAction(doc, { stations: ["a"], places: {} }));
    expect(on(kept)).toEqual(["a"]);
    expect(kept.layers[0].items.every((p) => p.enabled)).toBe(true);
  });
});

describe("changing several at once", () => {
  const all = { stations: ["a", "b"], places: { museums: ["m0"] } };

  it("moves them together", () => {
    const next = reduce(doc, moveAction(doc, all, { by: [0.01, -0.01] }));
    expect(next.stations.map((s) => [s.lng, s.lat])).toEqual([
      [8.52, 47.34],
      [8.54, 47.34],
      [8.57, 47.35],
    ]);
    expect(next.layers[0].items[0].geometry.coordinates).toEqual([8.53, 47.34]);
  });

  it("moves the places of train stations along once, also when both are selected", () => {
    const place = railPlaceOf("a");
    const atOnce = { stations: ["a"], places: { trains: [place] } };
    for (const selection of [atOnce, { ...atOnce, places: {} }]) {
      const next = reduce(withTrains, moveAction(withTrains, selection, { by: [0.01, 0] }));
      expect(next.stations[0].lng).toBe(8.52);
      expect(next.layers[1].items[0].geometry.coordinates).toEqual([8.52, 47.35]);
    }
    const alone = { stations: ["b"], places: { trains: [place] } };
    const next = reduce(withTrains, moveAction(withTrains, alone, { by: [0.01, 0] }));
    expect(next.layers[1].items[0].geometry.coordinates).toEqual([8.52, 47.35]);
  });

  it("keeps what is moved out of the play area, but not what the area leaves behind", () => {
    const moved = reduce(doc, moveAction(doc, { ...all, places: {} }, { by: [0.08, 0] }));
    expect(on(moved)).toEqual(["a", "b", "c"]);
    const back = reduce(moved, moveAction(moved, { ...all, places: {} }, { by: [-0.08, 0] }));
    const playArea = areaOf(box(8.55, 47.3, 8.6, 47.4));
    expect(on(reduce(back, { type: "area", playArea }))).toEqual(["c"]);
    expect(on(reduce(moved, { type: "area", playArea }))).toEqual(["a", "b", "c"]);
  });

  it("tells stations outside a changed area from those left out for the spacing", () => {
    const off = (uid: string, reason: Station["off"]) => ({
      ...doc.stations.find((s) => s.uid === uid)!,
      ...{ enabled: false, off: reason },
    });
    const [a, b, c] = doc.stations;
    expect(whatWentOff([a, b, c], [a, b, c])).toBe("");
    expect(whatWentOff([a, b, c], [off("a", "spacing"), b, c])).toBe(
      "1 station is now left out for the spacing",
    );
    expect(whatWentOff([a, b, c], [off("a", "area"), off("b", "area"), off("c", "spacing")])).toBe(
      "2 stations are now outside\n1 station is now left out for the spacing",
    );
    expect(whatWentOff([off("a", "user"), b], [off("a", "area"), b])).toBe("");
  });

  it("joins stations into the most important one, when they are near each other", () => {
    const stations = [station("bus", 8.51), station("hub", 8.512, { modePriority: 6 })];
    const both = { stations: ["bus", "hub"], places: {} };
    const joined = joining({ stations }, both);
    expect(joined?.kept.uid).toBe("hub");
    expect(on(reduce({ ...doc, stations }, joined!.action))).toEqual(["hub"]);
    expect(joining(doc, { stations: ["a", "c"], places: {} })).toBeNull();
    expect(joining(doc, all)).toBeNull();
  });
});

describe("finding an address", () => {
  const area = areaOf(box(8.5, 47.3, 8.6, 47.4));
  afterEach(() => vi.restoreAllMocks());

  it("tells spots of the same name apart, and lists each once", async () => {
    const spot = (properties: object) => ({ geometry: { coordinates: [8.54, 47.37] }, properties });
    const kunsthaus = { name: "Kunsthaus", street: "Heimplatz", housenumber: "1", city: "Zürich" };
    stubFetch({ features: [spot(kunsthaus), spot(kunsthaus), spot({ street: "Heimplatz" })] });
    expect(await findSpots("heimplatz", { area }, new AbortController())).toEqual([
      { name: "Kunsthaus", where: "Heimplatz 1, Zürich", lng: 8.54, lat: 47.37 },
      { name: "Heimplatz", where: "", lng: 8.54, lat: 47.37 },
    ]);
  });

  it("names a new station after its street when there is no stop, but not a place", async () => {
    const street = { geometry: { coordinates: [8.54, 47.37] }, properties: { name: "Heimplatz" } };
    stubFetch((url: string) => ({ features: url.includes("layer=street") ? [street] : [] }));
    const { signal } = new AbortController();
    expect(await nameNearby([8.54, 47.37], "station", signal)).toBe("Heimplatz");
    expect(await nameNearby([8.54, 47.37], "place", signal)).toBeNull();
  });

  it("asks Nominatim only when asked to by hand", async () => {
    const calls = stubFetch((url: string) =>
      url.includes("photon")
        ? { features: [] }
        : [
            {
              lon: "8.54",
              lat: "47.37",
              name: "",
              address: { road: "Heimplatz", city: "Zürich" },
              boundingbox: ["47.36", "47.38", "8.53", "8.55"],
            },
          ],
    );
    const find = (thorough?: boolean) =>
      findSpots("heimplatz 1", { area }, { signal: new AbortController().signal, thorough });
    expect(await find()).toEqual([]);
    expect(calls.map((c) => new URL(c.url).host)).toEqual(["photon.komoot.io"]);
    expect(await find(true)).toEqual([
      {
        name: "Heimplatz",
        where: "Zürich",
        lng: 8.54,
        lat: 47.37,
        bounds: [8.53, 47.36, 8.55, 47.38],
      },
    ]);
  });
});

describe("naming a drawn area", () => {
  const area = areaOf(box(8.5, 47.3, 8.6, 47.4));
  const town = (name: string, osm_value: string, lng: number, width: number) => ({
    geometry: { coordinates: [lng, 47.35] },
    properties: { name, osm_value, extent: [lng, 47.36, lng + width, 47.35] },
  });
  afterEach(() => vi.restoreAllMocks());

  it("takes the main town in it, not the nearest or one outside", async () => {
    const features = [
      town("Dorf", "village", 8.55, 0.1),
      town("Kleinstadt", "town", 8.56, 0.01),
      town("Grossstadt", "town", 8.51, 0.05),
      town("Nachbar", "city", 8.7, 0.2),
    ];
    stubFetch({ features });
    expect(await mainTownIn(area)).toBe("Grossstadt");
    stubFetch({ features: features.slice(3) });
    expect(await mainTownIn(areaOf(box(8.5, 47.31, 8.6, 47.4)))).toBe("Nachbar");
  });

  it("goes without when nobody answers", async () => {
    stubFetch(new Response("", { status: 503 }));
    expect(await mainTownIn(areaOf(box(8.5, 47.32, 8.6, 47.4)))).toBeNull();
  });
});

describe("what editing by hand keeps", () => {
  it("doesn't fill the place of a removed station with the next best", () => {
    const rules = { modes: ["tram" as const], spacing: 600, keepRail: false };
    const near = {
      ...doc,
      stations: [station("big", 8.51, { importance: 9 }), station("x", 8.512)],
    };
    const spaced = reduce(near, { type: "stations/rules", patch: rules });
    expect(on(spaced)).toEqual(["big"]);
    expect(on(reduce(spaced, { type: "stations/on", uids: ["big"], on: false }))).toEqual([]);
  });

  it("brings back the original name after several others", () => {
    const rename = (d: CreatorDoc, name: string | null) =>
      reduce(d, { type: "stations/edit", uids: ["a"], patch: { name } }).stations[0];
    const once = { ...doc, stations: [rename(doc, "One")] };
    const twice = { ...doc, stations: [rename(once, "Two")] };
    expect(twice.stations[0]).toMatchObject({ name: "Two", originalName: "a", nameEdited: true });
    expect(rename(twice, null)).toEqual(doc.stations[0]);
  });

  it("leaves places made by hand outside the play area in the game", () => {
    const outside = {
      uid: "own",
      name: "Own",
      enabled: true,
      pinned: true,
      geometry: { type: "Point" as const, coordinates: [9, 47.35] as [number, number] },
    };
    const next = reduce(doc, { type: "places/add", id: "museums", places: [outside] });
    expect(next.layers[0].items[0].enabled).toBe(true);
  });
});

it("draws where Leaflet would", () => {
  expect([worldX(0), worldY(0)]).toEqual([128, 128]);
  expect(lngOf(worldX(8.54))).toBeCloseTo(8.54, 10);
  expect(latOf(worldY(47.37))).toBeCloseTo(47.37, 10);
  const meter = 1 / 111_195;
  expect(worldY(60) - worldY(60 + 1000 * meter)).toBeCloseTo(1000 * worldPerMeter(60), 5);
});

it("lets new stations arrive from the middle outwards, and known ones stay", () => {
  vi.stubGlobal("window", { matchMedia: () => ({ matches: false }) });
  const arrivals = new Arrivals();
  const at = (uid: string, x: number) => ({ uid, x, y: 0 });
  arrivals.update([at("old", 0)], 0);
  arrivals.update([at("old", 0), at("far", 9), at("near", 3)], 5000);
  expect(arrivals.elapsed("old", 5000)).toBe(Infinity);
  expect(arrivals.elapsed("near", 5010)).toBeGreaterThan(arrivals.elapsed("far", 5010));
  expect(arrivals.isMoving(5010)).toBe(true);
  expect(arrivals.isMoving(9000)).toBe(false);
  vi.unstubAllGlobals();
});

it("shows the land with the stations rather than islands far away", () => {
  const island = box(4, 0, 4.1, 0.1);
  const taiwan = areaOf(box(9, 0, 10, 3), island);
  expect(boundsToShow(taiwan)).toEqual([9, 0, 10, 3]);
  const zones = Array.from({ length: 9 }, () => ({ lng: 9.5, lat: 1, enabled: true }));
  const harbour = { lng: 4.05, lat: 0.05, enabled: true };
  expect(boundsToShow(taiwan, [...zones, { ...harbour, enabled: false }])).toEqual([9, 0, 10, 3]);
  // A tenth of the zones is too much to leave out.
  expect(boundsToShow(taiwan, [...zones, harbour])).toEqual([4, 0, 10, 3]);
  // Close by, all of it fits.
  expect(boundsToShow(areaOf(box(9, 0, 10, 3), box(8, 0, 8.1, 0.1)))).toEqual([8, 0, 10, 3]);
});

it("leaves out far islands without a station, but not one people can hide on", () => {
  const taiwan = areaOf(box(9, 0, 10, 3), box(4, 0, 4.1, 0.1), box(9.9, 3.1, 10, 3.2));
  const zones = Array.from({ length: 30 }, () => ({ lng: 9.5, lat: 1, enabled: true }));
  expect(withoutFarIslands(taiwan, zones)?.features).toHaveLength(1);
  const harbour = { lng: 4.05, lat: 0.05, enabled: true };
  expect(withoutFarIslands(taiwan, [...zones, harbour])?.features).toHaveLength(2);
  expect(withoutFarIslands(areaOf(box(9, 0, 10, 3)), zones)).toBeNull();
});
