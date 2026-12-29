import type { PlayAreaFeatureCollection } from "@searchlight/shared";

import { $import, closeImport } from "@/components/creator/import/importState";
import { findSpots } from "@/components/creator/map/spots";
import { dispatchWithUndo } from "@/components/creator/notify";
import { startMap } from "@/lib/creator/build/build";
import { downloadsFor } from "@/lib/creator/build/downloads";
import { count } from "@/lib/creator/checks/tip";
import { pointInPlayAreaMask } from "@/lib/creator/geometry/mask";
import { readRows } from "@/lib/creator/import/apply";
import {
  type Candidate,
  findAmongStations,
  type Finding,
  judge,
  type ListEntry,
  nameFor,
  stationFor,
} from "@/lib/creator/import/nameList";
import { knownSubject, STATION_NAME } from "@/lib/creator/import/subjects";
import { isWide } from "@/lib/creator/sources/areaShape";
import { sleep } from "@/lib/creator/sources/net";
import { loadStations } from "@/lib/creator/sources/stations";
import type { CreatorAction, Layer, Station } from "@/lib/creator/state/doc";
import { $doc, openPanel } from "@/lib/creator/state/store";

/** A list without coordinates, being looked up. */
export interface NameList {
  step: "names";
  entries: ListEntry[];
  /** One for each entry. */
  findings: Finding[];
  as: "stations" | "question";
  /** The question's name. */
  question: string;
  /** Where to look: the open map, or a place that is still to be chosen. */
  area: { name: string; outline: PlayAreaFeatureCollection } | null;
  run: "ready" | "stations" | "search" | "stopped" | "failed" | "done";
  /** How many were searched for. */
  asked: number;
}

/** The search is a public service: it isn't for more, nor faster. */
export const MOST_SEARCHES = 200;
const SEARCH_EVERY_MS = 1000;

export function openNames(entries: ListEntry[], fileName: string): void {
  const { playArea, name } = $doc.get();
  const subject = STATION_NAME.test(fileName) ? null : knownSubject(fileName);
  $import.set({
    step: "names",
    entries,
    findings: entries.map(() => ({ state: "waiting", options: [] })),
    as: subject ? "question" : "stations",
    question: subject ?? "",
    area: playArea && { name, outline: playArea },
    run: "ready",
    asked: 0,
  });
}

/** Whether it becomes a map of its own instead of a part of the open one. */
export const isNewMap = ({ area }: NameList): boolean => {
  const { playArea } = $doc.get();
  return !playArea || area?.outline !== playArea;
};

const current = (): NameList | null => {
  const state = $import.get();
  return state?.step === "names" ? state : null;
};

export function changeNames(patch: Partial<NameList>): void {
  const state = current();
  if (state) $import.set({ ...state, ...patch });
}

const setFinding = (index: number, finding: Finding) =>
  changeNames({ findings: current()?.findings.map((f, i) => (i === index ? finding : f)) });

/** Settles an entry by hand; with null it is left out. */
export const chooseFor = (index: number, at: Candidate | null) =>
  setFinding(index, at ? { state: "found", at } : { state: "unsure", options: [] });

let running = new AbortController();
$import.listen((state) => {
  if (state?.step !== "names") running.abort();
});

export function stopLookup(): void {
  running.abort();
  changeNames({ run: "stopped" });
}

/** Finds the entries among the area's stations, and searches for the rest one by one. */
export async function lookUp(): Promise<void> {
  running.abort();
  running = new AbortController();
  const { signal } = running;
  const state = current();
  if (!state?.area) return;
  const { outline } = state.area;
  try {
    if (state.as === "stations" && state.asked === 0) {
      changeNames({ run: "stations" });
      await matchStations(outline, signal);
    }
    changeNames({ run: "search" });
    await searchRest(outline, signal);
    changeNames({ run: "done" });
  } catch {
    if (!signal.aborted) changeNames({ run: "failed" });
  }
}

async function matchStations(outline: PlayAreaFeatureCollection, signal: AbortSignal) {
  const { entries } = current()!;
  const ctx = downloadsFor(outline).context({ signal });
  const own = isNewMap(current()!) ? [] : $doc.get().stations.filter((s) => s.custom);
  // Buses only when needed: there are thousands of stops.
  for (const withBuses of isWide(outline) ? [false] : [false, true]) {
    const stations = await loadStations(ctx, withBuses).catch(() => []);
    signal.throwIfAborted();
    const findings = findAmongStations(entries, [...own, ...stations]);
    changeNames({ findings });
    if (findings.every((f) => f.state !== "waiting")) return;
  }
}

async function searchRest(outline: PlayAreaFeatureCollection, signal: AbortSignal) {
  const search = async (text: string): Promise<Candidate[]> => {
    const [spots] = await Promise.all([
      findSpots(text, { area: outline }, { signal }),
      sleep(SEARCH_EVERY_MS, signal),
    ]);
    return spots.filter(({ lng, lat }) => pointInPlayAreaMask(lng, lat, outline));
  };
  for (const [i, entry] of current()!.entries.entries()) {
    const { findings, asked } = current()!;
    const finding = findings[i];
    if (finding.state !== "waiting") continue;
    if (asked >= MOST_SEARCHES) return;
    const { name, address } = entry;
    let found = await search([name, address].filter(Boolean).join(", "));
    // What is at an address may be unknown, but not the address.
    if (!found.length && address) found = await search(address);
    setFinding(i, judge(entry, finding.options, found));
    changeNames({ asked: asked + 1 });
  }
}

const foundIn = ({ entries, findings }: NameList) =>
  findings.flatMap((f, i) => (f.state === "found" ? [{ entry: entries[i], at: f.at }] : []));

function layerFrom(list: NameList): Layer {
  const question = list.question.trim();
  const features = foundIn(list).map(({ entry, at }) => ({
    name: nameFor(entry, at),
    family: "points" as const,
    geometry: { type: "Point" as const, coordinates: [at.lng, at.lat] as [number, number] },
  }));
  const row = { id: question, folder: question, label: question, question, features };
  const [layer] = readRows(question, [{ ...row, use: "question" }]).layersFor($doc.get().size);
  return layer;
}

/** Those the map has already are switched on, the others added. */
function addStations(stations: readonly Station[]): CreatorAction {
  const known = new Set($doc.get().stations.map((s) => s.uid));
  return {
    type: "all",
    actions: [
      {
        type: "stations/on",
        uids: stations.flatMap((s) => (known.has(s.uid) ? [s.uid] : [])),
        on: true,
      },
      { type: "stations/add", stations: stations.filter((s) => !known.has(s.uid)) },
    ],
  };
}

/** Starts a map with what was found, or adds it to the open one. */
export function finishNames(): void {
  const list = current();
  if (!list?.area) return;
  // Two lines can be the same station.
  const stations = [
    ...new Map(
      foundIn(list).map(({ entry, at }) => {
        const station = stationFor(entry, at);
        return [station.uid, station];
      }),
    ).values(),
  ];
  const isStations = list.as === "stations";
  if (isNewMap(list)) {
    const start = isStations ? { stations } : { layers: [layerFrom(list)] };
    startMap(list.area.name, list.area.outline, start);
  } else if (isStations) {
    const label = `${count(stations.length, "station", "stations")} added`;
    dispatchWithUndo(addStations(stations), label);
  } else {
    const layer = layerFrom(list);
    dispatchWithUndo({ type: "layer/add", layer }, `${layer.name} added`);
    openPanel({ id: "home" });
  }
  closeImport();
}
