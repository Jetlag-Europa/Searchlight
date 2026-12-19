import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";

// Capture the handlers the controls hand down: Radix's toggle group root, the radius field, and
// each button by its text.
const handlers = vi.hoisted(() => ({
  toggle: undefined as ((value: string) => void) | undefined,
  field: (_: unknown) => {},
  buttons: new Map<string, () => void>(),
}));
vi.mock("@radix-ui/react-toggle-group", () => ({
  Root: (props: { onValueChange: (value: string) => void; children: ReactNode }) => {
    handlers.toggle = props.onValueChange;
    return <>{props.children}</>;
  },
  Item: () => null,
}));
vi.mock("@/components/ui/input", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/ui/input")>()),
  Input: (props: { onChange: (e: unknown) => void }) => {
    handlers.field = props.onChange;
    return null;
  },
}));
vi.mock("@/components/ui/button", () => ({
  Button: ({ children, onClick }: { children: ReactNode; onClick: () => void }) => {
    handlers.buttons.set(String(children), onClick);
    return null;
  },
}));
// Only the radius field matters here; the rest reads `document`. Load doesn't paste.
vi.mock("@/components/cards/base", () => ({
  QuestionCard: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock("@/components/LatLngPicker", () => ({ LatitudeLongitude: () => null }));
vi.mock("@/components/PasteFallback", () => ({
  usePasteText: () => ({ readPaste: async () => null, pasteDialog: null }),
}));

import { RadiusQuestionComponent } from "@/components/cards/radius";
import CustomPresets from "@/components/CustomPresets";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { setActiveGameDefinition } from "@/game-definition/store";
import { customPresets, questions } from "@/lib/context";

afterEach(() => {
  questions.set([]);
  customPresets.set([]);
  setActiveGameDefinition(null);
});

it("keeps the pressed answer when it is tapped again", () => {
  const onValueChange = vi.fn();
  renderToStaticMarkup(
    <ToggleGroup type="single" value="inside" onValueChange={onValueChange}>
      <ToggleGroupItem value="outside">Outside</ToggleGroupItem>
      <ToggleGroupItem value="inside">Inside</ToggleGroupItem>
    </ToggleGroup>,
  );
  // Radix sends "" for a tap on the pressed item.
  handlers.toggle!("");
  expect(onValueChange).not.toHaveBeenCalled();
  handlers.toggle!("outside");
  expect(onValueChange).toHaveBeenCalledWith("outside");
});

it("renders a stored radar radius of 0 or less, and ignores one typed", () => {
  // A game that declares radar radii, compared with this card's.
  const file = readFileSync(resolve("tests/fixtures/games/stockholm-2026.game.json"), "utf8");
  setActiveGameDefinition(JSON.parse(file));
  const radar = (key: number, radius: unknown): any => ({
    id: "radius",
    key,
    data: { lat: 59.33, lng: 18.06, radius, unit: "kilometers", drag: true },
  });
  const bad = radar(2, -3);
  questions.set([radar(1, 2), bad, radar(3, null)]);
  renderToStaticMarkup(<RadiusQuestionComponent data={bad.data} questionKey={2} />);
  for (const value of ["0", "-1", ""]) {
    handlers.field({ target: { value } });
    expect(bad.data.radius).toBe(-3);
  }
  handlers.field({ target: { value: "0.5" } });
  expect(bad.data.radius).toBe(0.5);
});

it("Load replaces only a preset's points, not the position, answer or colour", () => {
  const points = [{ type: "Feature", geometry: { type: "Point", coordinates: [8.5, 47.4] } }];
  const saved = {
    type: "custom-points",
    lat: 47.55,
    lng: 8.64,
    same: true,
    color: "red",
    geo: points,
  };
  customPresets.set([
    {
      id: "p1",
      name: "Stations",
      type: "custom-points",
      createdAt: "2026-11-25T00:00:00Z",
      data: saved,
    },
  ]);
  const data = {
    type: "custom-points",
    lat: 51.5,
    lng: -0.12,
    same: false,
    color: "blue",
    geo: [],
  };
  renderToStaticMarkup(<CustomPresets data={data} presetTypeHint="custom-points" />);
  handlers.buttons.get("Load")!();
  expect(data).toMatchObject({ lat: 51.5, lng: -0.12, same: false, color: "blue", geo: points });
});
