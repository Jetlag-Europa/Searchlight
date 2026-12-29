import type { GeoJsonGeometry, Position } from "@searchlight/shared";

import { familyOf } from "@/lib/creator/geometry/shapes";
import { normalizeAnyGeometry } from "@/lib/creator/import/geometry";
import {
  type ImportedFolder,
  type ImportedRawFeature,
  type ParsedImportFile,
  skipList,
} from "@/lib/creator/import/parsed";
import { decodeImportedText } from "@/lib/creator/import/text";
import { readSettings, SETTINGS_KEY } from "@/lib/creator/kmlSettings";

const childrenOf = (el: Element, name: string): Element[] =>
  Array.from(el.children).filter((child) => child.localName === name);

const textOf = (el: Element, name: string): string =>
  decodeImportedText(childrenOf(el, name)[0]?.textContent ?? "");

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

/** A folder with the placemarks right in it and its own folders. */
interface Node {
  name: string;
  features: ImportedRawFeature[];
  folders: Node[];
}

/** Folders with more folders than this hold one per item, as from some mapping tools. */
const MOST_SUBFOLDERS = 15;

const allIn = (node: Node): ImportedRawFeature[] => [
  ...node.features,
  ...node.folders.flatMap(allIn),
];

/** The folders that have placemarks, each by its own name, or with its parent's when that is taken. */
function flatten(node: Node, parent?: Node, taken = new Set<string>()): ImportedFolder[] {
  const isPerItem = node.folders.length > MOST_SUBFOLDERS;
  const features = isPerItem ? allIn(node) : node.features;
  const own: ImportedFolder[] = [];
  if (features.length) {
    const name = taken.has(node.name) && parent ? `${parent.name}, ${node.name}` : node.name;
    taken.add(name);
    own.push({ name, features });
  }
  return isPerItem ? own : [...own, ...node.folders.flatMap((f) => flatten(f, node, taken))];
}

export const ROOT_FOLDER = "(Root)";

export function readKml(xml: string): ParsedImportFile {
  const doc = new DOMParser().parseFromString(xml, "text/xml");
  if (doc.getElementsByTagName("parsererror").length > 0) {
    return { ok: false, error: "This KML is damaged or incomplete." };
  }
  const skipped = skipList("shape");
  let isLink = false;

  const walk = (el: Element, node: Node): Node => {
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
            ...(!name && { unnamed: true }),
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
  const folders = flatten(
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
