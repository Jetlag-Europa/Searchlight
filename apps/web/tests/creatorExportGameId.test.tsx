import { validateGameDefinition } from "@searchlight/shared";
import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { CreatorExportStep } from "@/components/CreatorExportStep";
import { compileGameDefinition } from "@/game-definition/compile";
import { assembleGameDefinition } from "@/lib/creator/assemble";
import { rectanglePlayArea } from "@/lib/creator/overpass";

const draft = (name: string, id?: string) =>
  assembleGameDefinition({
    name,
    id,
    size: "medium",
    unit: "meters",
    hidingRadius: 400,
    tierOverrides: {},
    radars: true,
    thermometer: false,
    playArea: rectanglePlayArea([-0.5, 51.3, 0.3, 51.7], "London"),
    stations: [{ uid: "1", name: "Bank", lng: -0.088, lat: 51.513, enabled: true }],
    layers: [],
  });

const renderExport = (assembled: ComponentProps<typeof CreatorExportStep>["assembled"]) => {
  const noop = () => {};
  const props = {
    assembled,
    activeStationCount: 1,
    extraHidingZones: [],
    activeLayerCount: 0,
    fileStem: "l",
    customId: "",
    setCustomId: noop,
    preservedMetadata: null,
    setPreservedMetadata: noop,
    replaceTarget: null,
    onDetachReplaceTarget: noop,
    checkingQuality: false,
    qualityIssues: [],
    handleDecodeAllEntities: noop,
    handleQuickSimplifyLayer: noop,
    handleQuickSingularizeLayer: noop,
    launchingAction: null,
    assemblyPending: false,
    handleTestLocally: async () => {},
    handleDownloadJson: noop,
    handleDownloadKml: noop,
    handleDownloadSingleKmlFolder: noop,
    handleImportToSearchlight: async () => {},
    maxKmlLayers: 10,
    setMaxKmlLayers: noop,
    includePlayAreaKml: true,
    setIncludePlayAreaKml: noop,
    includeCirclesKml: true,
    setIncludeCirclesKml: noop,
    kmlPlan: null,
    showKmlGrouping: false,
    setShowKmlGrouping: noop,
    layers: [],
    setLayers: noop,
    newFolderForLayer: null,
    setNewFolderForLayer: noop,
    newFolderDraft: "",
    setNewFolderDraft: noop,
  } satisfies ComponentProps<typeof CreatorExportStep>;
  return renderToStaticMarkup(<CreatorExportStep {...props} />);
};

describe("Map Creator export Game ID", () => {
  it("a one-letter name gives a too-short ID that a custom Game ID fixes", () => {
    const short = draft("L");
    expect(short.id).toBe("l");
    expect(validateGameDefinition(short).errors.map((e) => e.path)).toContain("/id");

    const fixed = draft("L", "london-game");
    expect(fixed.id).toBe("london-game");
    expect(validateGameDefinition(fixed).valid).toBe(true);
  });

  it("shows the Game ID field while the game is invalid", () => {
    const html = renderExport({
      definition: draft("L"),
      compiled: null,
      validationErrors: ["/id: Game id (or slug derived from name) must be at least 2 characters"],
      jsonSize: 0,
    });
    expect(html).toContain("Finish these before exporting");
    expect(html.split('id="creator-custom-id"')).toHaveLength(2);
  });

  it("shows the Game ID field when assembly failed before a definition exists", () => {
    const html = renderExport({
      definition: null,
      compiled: null,
      validationErrors: ['Duplicate layer name "Museum"; every layer needs its own name.'],
      jsonSize: 0,
    });
    expect(html.split('id="creator-custom-id"')).toHaveLength(2);
  });

  it("shows the Game ID field once in a valid game's summary", () => {
    const definition = draft("London");
    const html = renderExport({
      definition,
      compiled: compileGameDefinition(definition),
      validationErrors: [],
      jsonSize: 1,
    });
    expect(html).not.toContain("Finish these before exporting");
    expect(html.split('id="creator-custom-id"')).toHaveLength(2);
  });
});
