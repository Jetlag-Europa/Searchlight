import type { FeatureIcon, GameDefinition, GeoJsonGeometry, Position } from "@searchlight/shared";
import * as turf from "@turf/turf";
import type { MultiPolygon, Polygon } from "geojson";

import { compileGameDefinition } from "@/game-definition/compile";
import { round6 } from "@/lib/creator/geometry/positions";
import { type KmlExportOptions, type KmlFolderPlan, planKmlFolders } from "@/lib/creator/kmlPlan";
import { SETTINGS_KEY, settingsOf } from "@/lib/creator/kmlSettings";
import {
  FEATURE_ICON_META,
  inferLayerColor,
  inferLayerIcon,
  REGION_POLY_PALETTE,
} from "@/lib/creator/presets";
import { hidingZoneCircles } from "@/maps/geo-utils/hidingZones";

type FeatureLayer = NonNullable<GameDefinition["features"]>[number];

interface KmlExportResult {
  kml: string;
  folderCount: number;
  plan: KmlFolderPlan[];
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
  description?: string,
): string {
  const desc = description ? `<description>${escapeXml(description)}</description>` : "";
  const ext = extraData && Object.keys(extraData).length > 0 ? dataXml(extraData) : "";
  return `<Placemark><name>${escapeXml(name)}</name>${desc}<styleUrl>#${escapeXml(styleId)}</styleUrl>${ext}${geometryKml(geometry)}</Placemark>`;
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

const nameOf = (properties: { name?: unknown } | null | undefined, otherwise: string): string =>
  typeof properties?.name === "string" && properties.name ? properties.name : otherwise;

/**
 * Generates a Google My Maps-compatible KML 2.2 document for a Searchlight
 * GameDefinition.
 */
export function buildGameKml(
  definition: GameDefinition,
  options: KmlExportOptions = {},
): KmlExportResult {
  const onlyFolder = options.onlyFolder?.trim() || undefined;
  const plan = planKmlFolders(definition, options);

  const styles = new Map<string, string>();
  const ensureStyle = ({ styleId, xml }: { styleId: string; xml: string }) => {
    styles.set(styleId, xml);
    return styleId;
  };
  const compiled = compileGameDefinition(definition);
  const layers = (definition.features ?? []).filter((l) => l.data.features.length > 0);

  const areaPlacemarks = (from: number, to: number) => {
    // As a line: a filled shape would catch every tap in Google Maps.
    const styleId = ensureStyle(lineStyleXml("#111827", 2.5));
    return definition.map.playArea.features
      .slice(from, to)
      .map((f, i) =>
        placemarkXml(
          nameOf(
            f.properties,
            `${definition.name} Play Area${from + i > 0 ? ` ${from + i + 1}` : ""}`,
          ),
          styleId,
          outlineOf(f.geometry),
        ),
      );
  };

  const ACCESS_KML_COLORS: Record<string, string> = {
    full: "#1565C0",
    partial: "#EF6C00",
    unknown: "#546E7A",
    none: "#212121",
  };

  function stationDescription(raw: unknown): string | undefined {
    if (!raw || typeof raw !== "object") return undefined;
    const info = raw as Record<string, unknown>;
    const parts: string[] = [];
    if (info.verdict === "ok") parts.push("Checked by host");
    else if (info.status === "full") parts.push("Step-free");
    else if (info.status === "partial") parts.push("Partial step-free — check before playing");
    else if (info.status === "none") parts.push("Not step-free");
    else if (info.status === "unknown") parts.push("No step-free data");
    if (typeof info.grade === "string" && info.grade) parts.push(`Grade ${info.grade}`);
    const hostNote = typeof info.hostNote === "string" && info.hostNote ? info.hostNote : undefined;
    const providerNote = typeof info.note === "string" && info.note ? info.note : undefined;
    if (hostNote) parts.push(hostNote);
    else if (providerNote) parts.push(providerNote);
    if (info.toilet) {
      parts.push(info.radarKey ? "Accessible toilet (Radar key)" : "Accessible toilet");
    }
    if (info.lifts) parts.push("Uses lifts — check live status before playing");
    return parts.length > 0 ? parts.join(". ") : undefined;
  }

  const stationPlacemarks = (from: number, to: number) =>
    definition.hidingZones.features.features.slice(from, to).map((f, i) => {
      const isPoint = f.geometry.type === "Point";
      const extra: Record<string, string> = {};
      const tier = String(f.properties?.tier ?? "").trim();
      if (tier) extra.tier = tier;
      // The radius goes with each station, so re-importing the file keeps it.
      const radius = compiled.hidingZones.stations?.[from + i]?.radius;
      if (isPoint && radius) {
        // Exact: convertDistanceUnit rounds miles to 2 significant figures.
        extra.radius_m = String(turf.convertLength(radius.value, radius.unit, "meters"));
      }
      const access = f.properties?.accessibility as
        | { status?: string; verdict?: string }
        | undefined;
      const pinColor =
        definition.hidingZones.accessibility && access?.status
          ? access.verdict === "ok"
            ? ACCESS_KML_COLORS.full
            : (ACCESS_KML_COLORS[access.status] ?? "#1A237E")
          : "#1A237E";
      const styleId = ensureStyle(
        isPoint ? myMapsPointStyleXml("station", pinColor) : polyStyleXml("#1A237E", 1.5, "26"),
      );
      return placemarkXml(
        nameOf(f.properties, `Zone ${from + i + 1}`),
        styleId,
        f.geometry,
        extra,
        stationDescription(access),
      );
    });

  const inaccessiblePlacemarks = (from: number, to: number) => {
    const styleId = ensureStyle(myMapsPointStyleXml("station", ACCESS_KML_COLORS.none));
    return (options.inaccessibleStations ?? [])
      .slice(from, to)
      .map((s) =>
        placemarkXml(
          s.name,
          styleId,
          { type: "Point", coordinates: [s.lng, s.lat] },
          undefined,
          s.note ?? "Left out by step-free rule",
        ),
      );
  };

  // Line rings keep My Maps readable.
  const circlePlacemarks = (from: number, to: number) => {
    const styleId = ensureStyle(lineStyleXml("#1A237E", 1.5));
    return hidingZoneCircles(compiled)
      .slice(from, to)
      .map((circle) =>
        placemarkXml(
          nameOf(circle.properties?.properties, "Hiding Zone"),
          styleId,
          outlineOf(turf.truncate(circle, { precision: 6 }).geometry),
        ),
      );
  };

  const layerPlacemarks = (layer: FeatureLayer, from: number, to: number, folder: string) => {
    const { features } = layer.data;
    const color = layer.color ?? inferLayerColor(layer.name, layers.indexOf(layer));
    const allPoints = features.every((f) => f.geometry.type === "Point");
    const allLines = features.every(
      (f) => f.geometry.type === "LineString" || f.geometry.type === "MultiLineString",
    );
    // Uncolored small multi-region polygon layers (2-15 regions) get distinct
    // per-region colors automatically; an explicit layer color is always honored.
    const usePerRegionColors =
      !layer.color &&
      !allPoints &&
      !allLines &&
      features.length >= 2 &&
      features.length <= REGION_POLY_PALETTE.length;
    const styleId = usePerRegionColors
      ? null
      : ensureStyle(
          allPoints
            ? myMapsPointStyleXml(layer.icon ?? inferLayerIcon(layer.name), color)
            : allLines
              ? lineStyleXml(color, 2.4)
              : polyStyleXml(color, 1.2, "20"),
        );
    return features.slice(from, to).map((f, i) =>
      placemarkXml(
        nameOf(f.properties, `${layer.name} ${from + i + 1}`),
        styleId ?? ensureStyle(polyStyleXml(REGION_POLY_PALETTE[from + i], 1.2, "4c")),
        f.geometry,
        // Tells what they are where the folder doesn't.
        folder === layer.name ? undefined : { type: layer.name },
      ),
    );
  };

  const placemarksOf = ({ name, kind, parts }: KmlFolderPlan): string[] =>
    parts.flatMap(({ layer, from, to }) => {
      if (layer) return layerPlacemarks(layer, from, to, name);
      if (kind === "area") return areaPlacemarks(from, to);
      if (kind === "inaccessible") return inaccessiblePlacemarks(from, to);
      return kind === "stations" ? stationPlacemarks(from, to) : circlePlacemarks(from, to);
    });

  const folders = plan
    .filter((f) => !onlyFolder || f.name === onlyFolder)
    .map((folder) => ({ name: folder.name, placemarks: placemarksOf(folder) }));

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
    [...styles.values()].join("\n"),
    folderXml,
    `  </Document>`,
    `</kml>`,
    "",
  ].join("\n");

  return { kml, folderCount: folders.length, plan };
}
