import type { GeoJsonGeometry, Position } from "@searchlight/shared";

import { familyOf } from "@/lib/creator/geometry/shapes";
import { type FolderNode, foldersOf } from "@/lib/creator/import/folders";
import { normalizeAnyGeometry } from "@/lib/creator/import/geometry";
import { isPlaceholder } from "@/lib/creator/import/names";
import { type ParsedImportFile, ROOT_FOLDER, skipList } from "@/lib/creator/import/parsed";
import { decodeImportedText } from "@/lib/creator/import/text";
import { readSettings, SETTINGS_KEY } from "@/lib/creator/kmlSettings";

const childrenOf = (el: Element, name: string): Element[] =>
  Array.from(el.children).filter((child) => child.localName === name);

const textOf = (el: Element, name: string): string =>
  decodeImportedText(childrenOf(el, name)[0]?.textContent ?? "");

/** A recorded way: "8.54 47.37 408" for each moment. */
const readTrack = (track: Element): Position[] =>
  childrenOf(track, "coord").map(
    (el) => (el.textContent ?? "").trim().split(/\s+/).map(Number) as Position,
  );

/** "8.54,47.37,0 8.55,47.38,0", also with spaces around the commas as some tools write it. */
const readCoordinates = (el: Element): Position[] =>
  textOf(el, "coordinates")
    .replace(/\s*,\s*/g, ",")
    .split(/\s+/)
    .map((tuple) => tuple.split(",").map((n) => (n ? Number(n) : NaN)) as Position);

const readRings = (polygon: Element, border: string): Position[][] =>
  childrenOf(polygon, border)
    .flatMap((el) => childrenOf(el, "LinearRing"))
    .map(readCoordinates);

function readGeometries(placemark: Element): GeoJsonGeometry[] {
  return Array.from(placemark.children).flatMap((el) => {
    switch (el.localName) {
      case "Point":
        return normalizeAnyGeometry({ type: "Point", coordinates: readCoordinates(el)[0] });
      case "LineString":
        return normalizeAnyGeometry({ type: "LineString", coordinates: readCoordinates(el) });
      case "Track":
        return normalizeAnyGeometry({ type: "LineString", coordinates: readTrack(el) });
      case "MultiTrack": {
        const coordinates = childrenOf(el, "Track").map(readTrack);
        return normalizeAnyGeometry({ type: "MultiLineString", coordinates });
      }
      case "Polygon": {
        const [outer] = readRings(el, "outerBoundaryIs");
        const coordinates = [outer, ...readRings(el, "innerBoundaryIs")];
        return normalizeAnyGeometry({ type: "Polygon", coordinates });
      }
      case "MultiGeometry":
        return normalizeAnyGeometry({
          type: "GeometryCollection",
          geometries: readGeometries(el),
        });
      default:
        return [];
    }
  });
}

/** What an element's ExtendedData says, by name. */
function readData(el: Element): Record<string, string> {
  const data: Record<string, string> = {};
  const add = (key: string | null, value: string) => {
    if (key?.trim() && value) data[key.trim()] = value;
  };
  for (const extended of childrenOf(el, "ExtendedData")) {
    for (const item of childrenOf(extended, "Data")) {
      add(item.getAttribute("name"), textOf(item, "value"));
    }
    for (const schema of childrenOf(extended, "SchemaData")) {
      for (const item of childrenOf(schema, "SimpleData")) {
        add(item.getAttribute("name"), decodeImportedText(item.textContent ?? ""));
      }
    }
  }
  return data;
}

export function readKml(xml: string): ParsedImportFile {
  const doc = new DOMParser().parseFromString(xml, "text/xml");
  if (doc.getElementsByTagName("parsererror").length > 0) {
    return { ok: false, error: "This KML is damaged or incomplete." };
  }
  const skipped = skipList("shape");
  let isLink = false;

  const walk = (el: Element, node: FolderNode): FolderNode => {
    for (const child of Array.from(el.children)) {
      if (child.localName === "Document") walk(child, node);
      else if (child.localName === "NetworkLink") isLink = true;
      else if (child.localName === "Folder") {
        const name = textOf(child, "name") || "Unnamed folder";
        node.folders.push(walk(child, { name, features: [], folders: [] }));
      } else if (child.localName === "Placemark") {
        const attributes = readData(child);
        const name = textOf(child, "name") || attributes.name || attributes.Name;
        const styleUrl = textOf(child, "styleUrl");
        const geometries = readGeometries(child);
        if (!geometries.length) skipped.add("without usable coordinates", name || "unnamed");
        for (const geometry of geometries) {
          node.features.push({
            name: name || `Feature ${node.features.length + 1}`,
            ...(isPlaceholder(name) && { unnamed: true }),
            tier: attributes.tier || attributes.Tier || undefined,
            geometry,
            family: familyOf(geometry),
            ...(styleUrl && { styleUrl }),
            ...(Object.keys(attributes).length > 0 && { attributes }),
          });
        }
      }
    }
    return node;
  };
  const folders = foldersOf(
    walk(doc.documentElement, { name: ROOT_FOLDER, features: [], folders: [] }),
  );
  if (!folders.length) {
    return {
      ok: false,
      error: isLink
        ? "This KML only links to a map on Google. Export it again without “Keep data up to date”."
        : "This KML has no pins, lines or shapes.",
    };
  }
  const [document] = childrenOf(doc.documentElement, "Document");
  const title = document && textOf(document, "name");
  const settings = document && readSettings(readData(document)[SETTINGS_KEY]);
  return {
    ok: true,
    kind: "folders",
    format: "kml",
    ...(title && { title }),
    ...(settings && { settings }),
    folders,
    skipped: skipped.list,
  };
}
