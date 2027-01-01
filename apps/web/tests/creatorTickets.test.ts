import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  chooseFareZones,
  chooseTicket,
  findStations,
  fitAreaToFareZones,
  keepDownloading,
  loadTicketArea,
  startMap,
} from "@/lib/creator/build/build";
import { newDoc } from "@/lib/creator/build/settings";
import { fareZonesOf, fareZonesText } from "@/lib/creator/fareZones";
import { $jobs } from "@/lib/creator/jobs";
import { playAreaBounds } from "@/lib/creator/playArea";
import { lookUpFareZones, stopsInZones, ticketsAt } from "@/lib/creator/sources/fareZones";
import { asFareZone } from "@/lib/creator/sources/fareZones/service";
import type { PlaceSuggestion } from "@/lib/creator/sources/geocode";
import { reduce } from "@/lib/creator/state/doc";
import { $doc, openDoc, redo, undo } from "@/lib/creator/state/store";
import { stationChoice } from "@/lib/creator/stationChoice";
import { findTickets, isWithin, withTickets } from "@/lib/creator/tickets";

import {
  type FareNetworkStub,
  fetchContext,
  station,
  stubServices,
  ticketStub,
  zurich,
} from "./helpers/creatorFixtures";

afterEach(() => vi.restoreAllMocks());

const { signal } = new AbortController();
const rail = { modes: ["rail" as const] };

/** Where the travelcard is valid: a network that isn't listed. */
const ga: FareNetworkStub = {
  ...{ id: "ga", name: "GA travelcard", zones: [{ id: "1", name: "GA travelcard" }] },
  stops: [
    ["Town", 8.51, 47.36, ["1"], ["rail"]],
    ["Lake", 8.52, 47.36, ["1"], ["rail"]],
    ["Far", 8.9, 47.9, ["1"], ["rail"]],
    ["Village", 8.53, 47.36, ["1"], ["bus"]],
  ],
  isTicket: true,
};
const zvv: FareNetworkStub = {
  ...{ id: "zvv", name: "ZVV", zones: [{ id: "110", code: "110" }] },
  stops: [["Town", 8.51, 47.36, ["110"], ["rail"]]],
};
const gaTicket = ticketStub("ga", { name: "GA travelcard", buses: true, stations: 3 });
const zvvTicket = ticketStub("zvv", { name: "ZVV, all zones" });
const both = ticketStub("both", { in: ["zvv", "ga"] });
const services = { fareZones: [zvv, ga], tickets: [gaTicket, zvvTicket, both] };

const stations = [
  station("town", "Town", 8.51, 47.36, { ...rail, osmId: "town" }),
  station("lake", "Lake", 8.52, 47.36, { ...rail, osmId: "lake" }),
  station("peak", "Peak", 8.545, 47.405, { ...rail, osmId: "peak" }),
];

describe("where tickets are valid", () => {
  it("is in all of their networks", async () => {
    stubServices(services);
    const found = await ticketsAt(stations, fetchContext());
    expect(found.map(({ ticket, uids }) => [ticket.id, uids])).toEqual([
      ["ga", ["town", "lake"]],
      ["zvv", ["town"]],
      ["both", ["town", "lake"]],
    ]);
  });

  it("is only looked up for those near the map, and each network once", async () => {
    const far = ticketStub("far", { bounds: [0, 50, 1, 51] });
    const calls = stubServices({ ...services, tickets: [...services.tickets, far] });
    await ticketsAt(stations, fetchContext());
    expect(calls.filter((c) => c.url.includes("/ga/"))).toHaveLength(1);
    expect(calls.some((c) => c.url.includes("/far/") || c.url.includes("buses"))).toBe(false);
  });

  it("is also at bus stops, where the map has any", async () => {
    stubServices(services);
    const bus = station("village", "Village", 8.53, 47.36, { modes: ["bus"] });
    const [here] = await ticketsAt([...stations, bus], fetchContext());
    expect(here.uids).toContain("village");
  });

  it("comes with the fare zones of a download only for the chosen ones", async () => {
    const calls = stubServices(services);
    const loading = () => Promise.resolve(stations);
    const none = await lookUpFareZones(fetchContext())(loading());
    expect(none.fareZones!.map((z) => z.id)).toEqual(["zvv:110"]);
    expect(calls.some((c) => c.url.includes("tickets"))).toBe(false);
    const chosen = lookUpFareZones(fetchContext(), false, () => ["ticket:ga", "zvv:110"]);
    const found = await chosen(loading());
    expect(found.fareZones).toEqual([
      { id: "zvv:110", network: "ZVV", code: "110" },
      { id: "ticket:ga", network: "GA travelcard" },
    ]);
    expect(found.stations.map((s) => s.fareZones)).toEqual([
      ["zvv:110", "ticket:ga"],
      ["ticket:ga"],
      [],
    ]);
  });

  it("is looked up again when a ticket was chosen during the download", async () => {
    stubServices(services);
    let chosen: string[] = [];
    const withZones = lookUpFareZones(fetchContext(), false, () => chosen);
    chosen = ["ticket:ga"];
    const found = await withZones(Promise.resolve(stations));
    expect(found.stations[1].fareZones).toEqual(["ticket:ga"]);
  });

  it("is ignored once it isn't listed any more, but unknown when its stops don't load", async () => {
    const zonesWithGa = async () => {
      const withZones = lookUpFareZones(fetchContext(), false, () => ["ticket:ga"]);
      return (await withZones(Promise.resolve(stations))).fareZones?.map((zone) => zone.id);
    };
    stubServices({ fareZones: [zvv], tickets: [] });
    expect(await zonesWithGa()).toEqual(["zvv:110"]);
    stubServices({ fareZones: [zvv], tickets: [gaTicket] });
    expect(await zonesWithGa()).toBeUndefined();
  });

  it("has all its stops, with zones next to it", async () => {
    stubServices(services);
    const namesOf = async (...ids: string[]) =>
      (await stopsInZones(ids, false, signal)).map((s) => s.name);
    expect(await namesOf("ticket:ga")).toEqual(["Town", "Lake", "Far"]);
    expect(await namesOf("zvv:110")).toEqual(["Town"]);
    expect(await namesOf("zvv:110", "ticket:ga")).toEqual(["Town", "Town", "Lake", "Far"]);
    expect((await stopsInZones(["ticket:ga"], true, signal)).map((s) => s.name)).toContain(
      "Village",
    );
    await expect(namesOf("ticket:gone")).rejects.toThrow("gone");
  });
});

describe("in a map", () => {
  beforeAll(keepDownloading);

  const on = () =>
    $doc
      .get()
      .stations.filter((s) => s.enabled)
      .map((s) => s.uid);
  const here = (id: string, ...uids: string[]) => ({ ticket: ticketStub(id), uids });

  beforeEach(() => {
    const doc = newDoc("Zurich", zurich(), "meters");
    const zoned = stations.map((s) => ({ ...s, fareZones: s.uid === "peak" ? ["zvv:110"] : [] }));
    openDoc({
      ...doc,
      stations: zoned,
      fareZones: [{ id: "zvv:110", network: "ZVV", code: "110" }],
    });
  });

  it("keeps the stations a ticket is valid at, and undoes that in one step", () => {
    chooseTicket(here("ga", "town", "lake"));
    expect(on()).toEqual(["town", "lake"]);
    expect(fareZonesText(fareZonesOf($doc.get()))).toBe("GA");
    undo();
    expect(on()).toHaveLength(3);
    redo();
    expect(on()).toEqual(["town", "lake"]);
  });

  it("adds up with zones and other tickets", () => {
    chooseTicket(here("ga", "town"));
    chooseFareZones([...($doc.get().stationRules.fareZones ?? []), "zvv:110"]);
    expect(on()).toEqual(["town", "peak"]);
    expect(stationChoice($doc.get()).how).toContain("only those covered by GA or ZVV zone 110");
    chooseTicket(here("kent", "lake"));
    expect(on()).toHaveLength(3);
    chooseFareZones(["ticket:kent"]);
    expect(on()).toEqual(["lake"]);
    chooseFareZones([]);
    expect(on()).toHaveLength(3);
  });

  it("knows a ticket by what it covers now", () => {
    chooseTicket(here("ga", "town"));
    chooseFareZones([]);
    chooseTicket(here("ga", "lake"));
    expect(on()).toEqual(["lake"]);
  });

  /** Answers with these trains, next to the fare zones and tickets. */
  const stubTrains = () =>
    stubServices({
      ...services,
      overpass: () => ({ elements: [] }),
      qlever: () => new Response("?s"),
      other: (url) =>
        url.includes("transitous") && !url.includes("BUS")
          ? stations.map((s) => ({
              ...{ name: s.name, stopId: s.uid, lat: s.lat, lon: s.lng, importance: 1 },
              modes: ["REGIONAL_RAIL"],
            }))
          : url.includes("transitous")
            ? []
            : undefined,
    });
  const names = () =>
    $doc
      .get()
      .stations.filter((s) => s.enabled)
      .map((s) => s.name)
      .sort();

  it("keeps the ticket when the stations come again", async () => {
    stubTrains();
    chooseTicket({ ticket: gaTicket, uids: ["town", "lake"] });
    await findStations();
    expect($doc.get().stationRules.fareZones).toEqual(["ticket:ga"]);
    expect(names()).toEqual(["Lake", "Town"]);
  });

  it("keeps a ticket chosen after a download looked up the others", () => {
    openDoc({ ...$doc.get(), stations: $doc.get().stations.map((s) => ({ ...s, osmId: s.name })) });
    const before = $doc.get();
    chooseTicket(here("other", "lake"));
    const fetched = before.stations.map(({ fareZones: _, ...s }) => ({ ...s, fareZones: [] }));
    const after = reduce($doc.get(), {
      type: "stations/fetched",
      stations: fetched,
      fareZones: [],
    });
    expect(after.stations.filter((s) => s.enabled).map((s) => s.uid)).toEqual(["lake"]);
  });

  it("makes all of a ticket the play area", async () => {
    stubTrains();
    chooseTicket({ ticket: gaTicket, uids: ["town", "lake"] });
    await fitAreaToFareZones();
    const [west, , east, north] = playAreaBounds($doc.get().playArea!);
    expect([west, east, north].map((d) => Math.round(d * 10) / 10)).toEqual([8.5, 8.9, 47.9]);
    expect($doc.get().stationRules.fareZones).toEqual(["ticket:ga"]);
  });

  it("starts with a ticket: its area, and only its stations", async () => {
    stubTrains();
    const area = await loadTicketArea(gaTicket, signal);
    expect(area.features[0].properties?.name).toBe("GA travelcard");
    startMap("GA travelcard", area, { ticket: gaTicket });
    await vi.waitFor(() => expect($jobs.get().stations?.state).toBe("done"));
    expect($doc.get().stationRules.fareZones).toEqual(["ticket:ga"]);
    expect(names()).toEqual(["Lake", "Town"]);
    expect($doc.get().stations.find((s) => s.name === "Peak")?.off).toBe("fare");
  });
});

describe("the search", () => {
  const tickets = [
    ticketStub("ga", { name: "GA travelcard", also: ["GA", "Generalabonnement"] }),
    ticketStub("zvv", { name: "ZVV, all zones", also: ["Zürich"] }),
    ticketStub("kent-rover", { name: "Kent Rover", region: "Great Britain" }),
    ticketStub("devon", { name: "Devon Day Ranger", region: "Great Britain" }),
    ticketStub("oyster", { name: "Oyster", also: ["London"], region: "Great Britain" }),
    ticketStub("south", { name: "Freedom of the South West", region: "Great Britain" }),
  ];
  const place = (name: string, id = name, more: Partial<PlaceSuggestion> = {}) => ({
    ...{ id, name, where: "", kind: "City", at: [8.5, 47.4] as [number, number], ...more },
  });
  const listed = (query: string, ...places: PlaceSuggestion[]) =>
    withTickets(query, places, tickets).map((s) => s.name);

  it("finds tickets by any of their words, names and regions", () => {
    const idsFor = (query: string) => findTickets(query, tickets).map((t) => t.id);
    expect(idsFor("rover kent")).toEqual(["kent-rover"]);
    expect(idsFor("general")).toEqual(["ga"]);
    expect(idsFor("zurich")).toEqual(["zvv"]);
    expect(idsFor("switz")).toEqual(["ga", "zvv"]);
    expect(idsFor("ent")).toEqual([]);
    expect(idsFor(" ")).toEqual([]);
  });

  it("lists them behind the likeliest place, or first when they fit better", () => {
    const metro = place("London and around", "R1+");
    expect(listed("London", place("London"), metro, place("London, Ontario"))).toEqual([
      "London",
      "London and around",
      "Oyster",
      "London, Ontario",
    ]);
    expect(listed("kent", place("Kent"), place("Kentucky"))[1]).toBe("Kent Rover");
    expect(listed("ga", place("Gabon"), place("Gansu"))[0]).toBe("GA travelcard");
    expect(listed("kent rov", place("Roverbella"))[0]).toBe("Kent Rover");
    expect(listed("great britain", place("United Kingdom"))).toHaveLength(4);
    expect(listed("berlin", place("Berlin"))).toEqual(["Berlin"]);
  });

  it("is clear about a ticket only when it is the one that fits best", () => {
    const clear = (query: string, ...places: PlaceSuggestion[]) =>
      withTickets(query, places, tickets).map((s) => Boolean(s.isClear));
    expect(clear("ga", place("Gabon", "x", { isClear: true }))[0]).toBe(true);
    expect(clear("kent", place("Kent", "x", { isClear: true }))).toEqual([true, false]);
    // Any of the British ones.
    expect(clear("great")[0]).toBe(false);
  });

  it("only offers places where the ticket can be valid", () => {
    expect(isWithin(place("Zurich"), tickets[0])).toBe(true);
    expect(isWithin(place("Berlin", "b", { at: [13.4, 52.5] }), tickets[0])).toBe(false);
    const bounds: PlaceSuggestion["bounds"] = [5, 45, 11, 48];
    expect(isWithin(place("Region", "r", { at: [0, 0], bounds }), tickets[0])).toBe(true);
  });

  it("names a ticket among the fare zones", () => {
    expect(asFareZone(tickets[2])).toEqual({ id: "ticket:kent-rover", network: "Kent Rover" });
  });
});
