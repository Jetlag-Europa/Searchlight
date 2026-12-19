import "./helpers/fakeDom";

import type { GameDefinition } from "@searchlight/shared";
import * as turf from "@turf/turf";
import type { Feature, Polygon } from "geojson";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { act, fire, nodes, pageText, props, render, settle, unmountAll } from "./helpers/fakeDom";

const env = vi.hoisted(() => ({
  requestGeometry: vi.fn(),
  importPanel: null as {
    definition: GameDefinition;
    busy: boolean;
    blocked: string | null;
  } | null,
}));

vi.mock("leaflet/dist/leaflet.css", () => ({}));
vi.mock("leaflet", () => ({ circleMarker: vi.fn() }));
vi.mock("react-leaflet", () => ({
  GeoJSON: () => null,
  MapContainer: ({ children }: { children?: ReactNode }) => <>{children}</>,
  Rectangle: () => null,
  ScaleControl: () => null,
  TileLayer: () => null,
  useMap: () => ({ fitBounds: vi.fn() }),
}));
vi.mock("@/components/ui/checkbox", () => ({ Checkbox: () => null }));
vi.mock("@/components/ImportPanel", () => ({
  ImportPanel: (p: NonNullable<typeof env.importPanel>) => {
    env.importPanel = p;
    return null;
  },
}));
vi.mock("@/game-definition/inspect", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/game-definition/inspect")>()),
  checkGameQuality: vi.fn(async () => []),
}));
vi.mock("@/maps/geo-utils/geometryClient", () => ({
  requestGeometry: (...args: unknown[]) => env.requestGeometry(...args),
}));

import { GameImporter } from "@/components/GameImporter";
import { findRegionOverlaps, removeRegionOverlaps } from "@/maps/geo-utils/regionOverlaps";

const box = (west: number, east: number, name: string): Feature<Polygon> =>
  turf.bboxPolygon([west, 50, east, 51], { properties: { name }, id: name });
const makeDef = (id: string, regions: Feature<Polygon>[], noOverlaps = false) =>
  ({
    id,
    name: id,
    serverId: "home-games",
    map: {
      center: [1, 50.5],
      bounds: [-0.1, 49.9, 2.1, 51.1],
      playArea: turf.featureCollection([box(0, 2, "area")]),
    },
    hidingZones: {
      radius: 400,
      features: turf.featureCollection([turf.point([0.5, 50.5], { name: "Z1" }, { id: "z1" })]),
    },
    radars: [400],
    thermometer: true,
    features: [
      {
        name: "Districts",
        enabledFor: ["matching", "measuring"],
        ...(noOverlaps ? { noOverlaps: true } : {}),
        data: turf.featureCollection(regions),
      },
    ],
  }) as unknown as GameDefinition;
const asFile = (def: GameDefinition) => {
  const text = JSON.stringify(def);
  return {
    name: `${def.id}.game.json`,
    size: text.length,
    text: async () => text,
  } as unknown as File;
};

describe("GameImporter & RegionOverlapsPanel", () => {
  beforeEach(async () => {
    env.importPanel = null;
    env.requestGeometry
      .mockReset()
      .mockImplementation(async (req: any) =>
        req.kind === "regionOverlaps" ? findRegionOverlaps(req) : removeRegionOverlaps(req),
      );
    await render(<GameImporter />);
  });
  afterEach(() => unmountAll());

  const pickFile = (file: File) =>
    fire(nodes("INPUT")[0], "onChange", { target: { files: [file], value: "" } });
  const findBtn = (label: string) => nodes("BUTTON").find((n) => n.textContent.includes(label));

  it("discards a stale fix from file A after loading file B", async () => {
    let resolveFix!: (regions: ReturnType<typeof removeRegionOverlaps>) => void;
    env.requestGeometry.mockImplementation(async (req: any) =>
      req.kind === "regionOverlaps"
        ? findRegionOverlaps(req)
        : new Promise((r) => (resolveFix = r)),
    );
    const fileA = makeDef("game-a", [box(0, 1.01, "a"), box(1, 2, "b")]);
    await pickFile(asFile(fileA));
    let fixing!: Promise<void>;
    await act(async () => {
      fixing = props(findBtn("Fix overlaps")).onClick();
    });
    await settle();
    await pickFile(asFile(makeDef("game-b", [box(0, 1, "c"), box(1, 2, "d")])));
    expect(env.importPanel?.definition.id).toBe("game-b");
    await act(async () => {
      resolveFix(
        removeRegionOverlaps({ regions: fileA.features![0].data.features as Feature<Polygon>[] }),
      );
      await fixing;
    });
    await settle();
    expect(env.importPanel).toMatchObject({ definition: { id: "game-b" }, busy: false });
    expect(pageText()).not.toContain("The file was changed");
  });

  it.each([
    ["a failed check", [box(0, 1, "a"), box(1, 2, "b")], true],
    ["identical regions", [box(0, 1, "a"), box(0, 1, "b")], false],
  ])(
    "blocks a marked layer on %s, and unblocks it by removing the mark",
    async (_, regions, fails) => {
      if (fails) env.requestGeometry.mockRejectedValueOnce(new Error(""));
      await pickFile(asFile(makeDef("marked", regions, true)));
      expect(env.importPanel?.busy).toBe(false);
      expect(env.importPanel?.blocked).toContain("Districts");
      if (!fails) expect(pageText()).toContain("Can't fix:");
      expect(findBtn("Remove mark")).toBeDefined();
      if (fails) env.requestGeometry.mockRejectedValueOnce(new Error("worker down"));
      await fire(findBtn("Remove mark"), "onClick");
      expect(env.importPanel).toMatchObject({ busy: false, blocked: null });
      expect(findBtn("Remove mark")).toBeUndefined();
    },
  );

  it("reports an unreadable file without crashing", async () => {
    const text = () => Promise.reject(new Error("permission denied"));
    await pickFile({ name: "broken.game.json", size: 10, text } as unknown as File);
    expect(pageText()).toContain("Couldn't read file: permission denied");
  });
});
