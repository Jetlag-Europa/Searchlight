import type { FeatureIcon, GameDefinition, GeoJsonGeometry, Position } from "@searchlight/shared";
import * as turf from "@turf/turf";
import type { MultiPolygon, Polygon } from "geojson";

import { compileGameDefinition } from "@/game-definition/compile";
import { round6 } from "@/lib/creator/geometry/positions";
import {
  type KmlExportOptions,
  type KmlFolderPlanResult,
  planKmlFolders,
} from "@/lib/creator/kmlPlan";
import { SETTINGS_KEY, settingsOf } from "@/lib/creator/kmlSettings";
import {
  FEATURE_ICON_META,
  inferLayerColor,
  inferLayerIcon,
  REGION_POLY_PALETTE,
} from "@/lib/creator/presets";
import { hidingZoneCircles } from "@/maps/geo-utils/hidingZones";

export interface KmlExportResult {
  kml: string;
  folderCount: number;
  plan: KmlFolderPlanResult;
}

// XML 1.0 forbids C0 control chars except TAB (0x09), LF (0x0A), CR (0x0D).
// eslint-disable-next-line no-control-regex
const XML_FORBIDDEN_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g;

function escapeXml(text: string): string {
  return text
    .replace(XML_FORBIDDEN_RE, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** Converts `#rrggbb` + alpha hex (`ff`) into KML's `aabbggrr` format. */
export function hexToKmlColor(hex: string, alpha = "ff"): string {
  if (typeof hex !== "string") return `${alpha}d86325`;
  const clean = hex.replace(/^#/, "");
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return `${alpha}d86325`;
  const r = clean.slice(0, 2);
  const g = clean.slice(2, 4);
  const b = clean.slice(4, 6);
  return `${alpha}${b}${g}${r}`.toLowerCase();
}

function coordsText(coords: readonly Position[]): string {
  // KML 2.2 §16.9: altitude is optional and defaults to 0. Rounding to 6
  // decimals (~0.11 m) avoids 15-decimal bloat from external GeoJSON imports.
  return coords.map(([lng, lat]) => `${round6(lng)},${round6(lat)}`).join(" ");
}

function orientRingForKml(ring: readonly Position[], clockwise: boolean): readonly Position[] {
  if (ring.length < 4) return ring;
  try {
    const isCw = turf.booleanClockwise(ring as Position[]);
    return isCw === clockwise ? ring : [...ring].reverse();
  } catch {
    return ring;
  }
}

function polygonKml(rings: readonly Position[][]): string {
  const [outer, ...holes] = rings;
  // KML 2.2 expects counter-clockwise outer rings and clockwise inner holes.
  const ccwOuter = orientRingForKml(outer, false);
  const holeXml = holes
    .map(
      (ring) =>
        `<innerBoundaryIs><LinearRing><coordinates>${coordsText(orientRingForKml(ring, true))}</coordinates></LinearRing></innerBoundaryIs>`,
    )
    .join("");
  return `<Polygon><outerBoundaryIs><LinearRing><coordinates>${coordsText(ccwOuter)}</coordinates></LinearRing></outerBoundaryIs>${holeXml}</Polygon>`;
}

function geometryKml(geometry: GeoJsonGeometry): string {
  switch (geometry.type) {
    case "Point":
      return `<Point><coordinates>${round6(geometry.coordinates[0])},${round6(geometry.coordinates[1])}</coordinates></Point>`;
    case "LineString":
      return `<LineString><coordinates>${coordsText(geometry.coordinates)}</coordinates></LineString>`;
    case "MultiLineString":
      return `<MultiGeometry>${geometry.coordinates
        .map((line) => `<LineString><coordinates>${coordsText(line)}</coordinates></LineString>`)
        .join("")}</MultiGeometry>`;
    case "Polygon":
      return polygonKml(geometry.coordinates);
    case "MultiPolygon":
      return `<MultiGeometry>${geometry.coordinates
        .map((poly) => polygonKml(poly))
        .join("")}</MultiGeometry>`;
  }
}

function outlineOf(area: Polygon | MultiPolygon): GeoJsonGeometry {
  const rings = (
    area.type === "Polygon" ? area.coordinates : area.coordinates.flat()
  ) as Position[][];
  return rings.length === 1
    ? { type: "LineString", coordinates: rings[0] }
    : { type: "MultiLineString", coordinates: rings };
}

const dataXml = (data: Record<string, string>): string =>
  `<ExtendedData>${Object.entries(data)
    .map(([k, v]) => `<Data name="${escapeXml(k)}"><value>${escapeXml(v)}</value></Data>`)
    .join("")}</ExtendedData>`;

function placemarkXml(
  name: string,
  styleId: string,
  geometry: GeoJsonGeometry,
  extraData?: Record<string, string>,
): string {
  const ext = extraData && Object.keys(extraData).length > 0 ? dataXml(extraData) : "";
  return `<Placemark><name>${escapeXml(name)}</name><styleUrl>#${escapeXml(styleId)}</styleUrl>${ext}${geometryKml(geometry)}</Placemark>`;
}

const MY_MAPS_BLANK_PIN_HREF =
  "https://www.gstatic.com/mapspro/images/stock/503-wht-blank_maps.png";

function normalizeHex6(hex: string, fallback = "0288D1"): string {
  const clean = hex.replace(/^#/, "");
  return /^[0-9a-fA-F]{6}$/.test(clean) ? clean.toUpperCase() : fallback;
}

/**
 * Emits Google My Maps's native `<Style>` + `<StyleMap>` pair for a built-in
 * POI icon (`icon-<id>-<RRGGBB>`), with hover-only labels (`LabelStyle` 0 → 1)
 * and the stock tintable pin fallback URL for Google Earth / other viewers.
 */
function myMapsPointStyleXml(
  icon: FeatureIcon,
  hexColor: string,
): { styleId: string; xml: string } {
  const iconId = FEATURE_ICON_META[icon]?.myMapsId ?? 1899;
  const hex6 = normalizeHex6(hexColor);
  const styleId = `icon-${iconId}-${hex6}`;
  const kmlColor = hexToKmlColor(`#${hex6}`, "ff");
  const xml = [
    `    <Style id="${styleId}-normal">`,
    `      <IconStyle>`,
    `        <color>${kmlColor}</color>`,
    `        <scale>1</scale>`,
    `        <Icon><href>${MY_MAPS_BLANK_PIN_HREF}</href></Icon>`,
    `      </IconStyle>`,
    `      <LabelStyle><scale>0</scale></LabelStyle>`,
    `    </Style>`,
    `    <Style id="${styleId}-highlight">`,
    `      <IconStyle>`,
    `        <color>${kmlColor}</color>`,
    `        <scale>1</scale>`,
    `        <Icon><href>${MY_MAPS_BLANK_PIN_HREF}</href></Icon>`,
    `      </IconStyle>`,
    `      <LabelStyle><scale>1</scale></LabelStyle>`,
    `    </Style>`,
    `    <StyleMap id="${styleId}">`,
    `      <Pair><key>normal</key><styleUrl>#${styleId}-normal</styleUrl></Pair>`,
    `      <Pair><key>highlight</key><styleUrl>#${styleId}-highlight</styleUrl></Pair>`,
    `    </StyleMap>`,
  ].join("\n");
  return { styleId, xml };
}

function lineStyleXml(hexColor: string, lineWidth: number): { styleId: string; xml: string } {
  const hex6 = normalizeHex6(hexColor, "000000");
  const widthTag = Math.round(lineWidth * 1000);
  const styleId = `line-${hex6}-${widthTag}`;
  const xml = [
    `    <Style id="${styleId}">`,
    `      <LineStyle><color>${hexToKmlColor(`#${hex6}`, "ff")}</color><width>${lineWidth}</width></LineStyle>`,
    `    </Style>`,
  ].join("\n");
  return { styleId, xml };
}

function polyStyleXml(
  hexColor: string,
  lineWidth: number,
  fillAlpha: string,
): { styleId: string; xml: string } {
  const hex6 = normalizeHex6(hexColor, "000000");
  const widthTag = Math.round(lineWidth * 1000);
  const alphaDec = parseInt(fillAlpha, 16);
  const styleId = `poly-${hex6}-${widthTag}-${alphaDec}`;
  const xml = [
    `    <Style id="${styleId}">`,
    `      <LineStyle><color>${hexToKmlColor(`#${hex6}`, "ff")}</color><width>${lineWidth}</width></LineStyle>`,
    `      <PolyStyle><color>${hexToKmlColor(`#${hex6}`, fillAlpha)}</color></PolyStyle>`,
    `    </Style>`,
  ].join("\n");
  return { styleId, xml };
}

/**
 * Generates a Google My Maps-compatible KML 2.2 document for a Searchlight
 * GameDefinition.
 */
export function buildGameKml(
  definition: GameDefinition,
  options: KmlExportOptions = {},
): KmlExportResult {
  const plan = planKmlFolders(definition, options);
  const includePlayArea = options.includePlayArea ?? true;
  const includeCircles = options.includeHidingZoneCircles ?? false;
  const onlyFolder = options.onlyFolder?.trim() || undefined;
  const wantFolder = (name: string) => !onlyFolder || name === onlyFolder;

  const styles: string[] = [];
  const emittedStyleIds = new Set<string>();
  const ensureStyle = (defStyle: { styleId: string; xml: string }) => {
    if (!emittedStyleIds.has(defStyle.styleId)) {
      emittedStyleIds.add(defStyle.styleId);
      styles.push(defStyle.xml);
    }
    return defStyle.styleId;
  };

  const folders: Array<{ name: string; placemarks: string[] }> = [];

  // 1. Play area folder (optional)
  if (includePlayArea && wantFolder("Play Area") && definition.map.playArea.features.length > 0) {
    // As a line: a filled shape would catch every tap in Google Maps.
    const playAreaStyleId = ensureStyle(lineStyleXml("#111827", 2.5));
    folders.push({
      name: "Play Area",
      placemarks: definition.map.playArea.features.map((f, i) =>
        placemarkXml(
          typeof f.properties?.name === "string" && f.properties.name
            ? f.properties.name
            : `${definition.name} Play Area${i > 0 ? ` ${i + 1}` : ""}`,
          playAreaStyleId,
          outlineOf(f.geometry),
        ),
      ),
    });
  }

  const compiled = compileGameDefinition(definition);

  // 2. Hiding zones (stations) folder
  if (wantFolder("Stations") && definition.hidingZones.features.features.length > 0) {
    const hasPointZones = definition.hidingZones.features.features.some(
      (f) => f.geometry.type === "Point",
    );
    const hasPolyZones = definition.hidingZones.features.features.some(
      (f) => f.geometry.type !== "Point",
    );
    const stationStyleId = hasPointZones
      ? ensureStyle(myMapsPointStyleXml("station", "#1A237E"))
      : "";
    const polyZoneStyleId = hasPolyZones ? ensureStyle(polyStyleXml("#1A237E", 1.5, "26")) : "";
    folders.push({
      name: "Stations",
      placemarks: definition.hidingZones.features.features.map((f, i) => {
        const name =
          typeof f.properties?.name === "string" && f.properties.name
            ? f.properties.name
            : `Zone ${i + 1}`;
        const extra: Record<string, string> = {};
        const rawTier = f.properties?.tier;
        if (rawTier !== undefined && rawTier !== null && String(rawTier).trim() !== "") {
          extra.tier = String(rawTier).trim();
        }
        // The radius goes with each station, so re-importing the file keeps it.
        const radius = compiled.hidingZones.stations?.[i]?.radius;
        if (f.geometry.type === "Point" && radius) {
          // Exact: convertDistanceUnit rounds miles to 2 significant figures.
          extra.radius_m = String(turf.convertLength(radius.value, radius.unit, "meters"));
        }
        const styleId = f.geometry.type === "Point" ? stationStyleId : polyZoneStyleId;
        return placemarkXml(name, styleId, f.geometry, extra);
      }),
    });
  }

  // 3. Optional hiding zone circle outlines (line rings keep My Maps readable)
  if (
    includeCircles &&
    wantFolder("Hiding Zone Circles") &&
    definition.hidingZones.features.features.length > 0
  ) {
    const zoneCircleStyleId = ensureStyle(lineStyleXml("#1A237E", 1.5));
    const circles = hidingZoneCircles(compiled);
    const circlePlacemarks: string[] = [];
    for (const circle of circles) {
      const simplified = turf.truncate(circle, { precision: 6 });
      const stationName = circle.properties?.properties?.name;
      const name = typeof stationName === "string" && stationName ? stationName : "Hiding Zone";
      circlePlacemarks.push(placemarkXml(name, zoneCircleStyleId, outlineOf(simplified.geometry)));
    }
    if (circlePlacemarks.length > 0) {
      folders.push({
        name: "Hiding Zone Circles",
        placemarks: circlePlacemarks,
      });
    }
  }

  // 4. Feature layers grouped according to `plan.layerAssignments`
  const featureFolderBuckets = new Map<string, string[]>();
  const layers = (definition.features ?? []).filter((l) => l.data.features.length > 0);

  layers.forEach((layer, idx) => {
    const folderName = plan.layerAssignments[layer.name] ?? layer.name;
    if (!wantFolder(folderName)) return;

    const color = layer.color ?? inferLayerColor(layer.name, idx);
    const icon = layer.icon ?? inferLayerIcon(layer.name);

    const allPoints = layer.data.features.every((f) => f.geometry.type === "Point");
    const allLines = layer.data.features.every(
      (f) => f.geometry.type === "LineString" || f.geometry.type === "MultiLineString",
    );
    // Uncolored small multi-region polygon layers (2-15 regions) get distinct
    // per-region colors automatically; an explicit layer color is always honored.
    const usePerRegionColors =
      !layer.color &&
      !allPoints &&
      !allLines &&
      layer.data.features.length >= 2 &&
      layer.data.features.length <= REGION_POLY_PALETTE.length;

    const baseStyleId = usePerRegionColors
      ? ""
      : allPoints
        ? ensureStyle(myMapsPointStyleXml(icon, color))
        : allLines
          ? ensureStyle(lineStyleXml(color, 2.4))
          : ensureStyle(polyStyleXml(color, 1.2, "20"));

    const placemarks = layer.data.features.map((f, fIdx) => {
      const name =
        typeof f.properties?.name === "string" && f.properties.name
          ? f.properties.name
          : `${layer.name} ${fIdx + 1}`;
      const featureStyleId = usePerRegionColors
        ? ensureStyle(
            polyStyleXml(REGION_POLY_PALETTE[fIdx % REGION_POLY_PALETTE.length], 1.2, "4c"),
          )
        : baseStyleId;
      return placemarkXml(
        name,
        featureStyleId,
        f.geometry,
        // Tells what they are where the folder doesn't.
        folderName === layer.name ? undefined : { type: layer.name },
      );
    });

    const bucket = featureFolderBuckets.get(folderName) ?? [];
    bucket.push(...placemarks);
    featureFolderBuckets.set(folderName, bucket);
  });

  for (const [name, placemarks] of featureFolderBuckets.entries()) {
    if (placemarks.length > 0) {
      folders.push({ name, placemarks });
    }
  }

  const folderXml = folders
    .map(
      (folder) =>
        `    <Folder>\n      <name>${escapeXml(folder.name)}</name>\n${folder.placemarks.join("\n")}\n    </Folder>`,
    )
    .join("\n");

  const docName = onlyFolder || definition.name;
  const kml = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<kml xmlns="http://www.opengis.net/kml/2.2">`,
    `  <Document>`,
    `    <name>${escapeXml(docName)}</name>`,
    `    ${dataXml({ [SETTINGS_KEY]: JSON.stringify(settingsOf(definition)) })}`,
    styles.join("\n"),
    folderXml,
    `  </Document>`,
    `</kml>`,
    "",
  ].join("\n");

  return { kml, folderCount: folders.length, plan };
}
