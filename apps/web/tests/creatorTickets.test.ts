import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  chooseFareZones,
  chooseTicket,
  findStations,
  fitAreaToFareZones,
  isValidIn,
  keepDownloading,
  loadTicketArea,
  setEnglishNames,
  startMap,
} from "@/lib/creator/build/build";
import { newDoc } from "@/lib/creator/build/settings";
import { fareZonesOf, fareZonesText } from "@/lib/creator/fareZones";
import { $jobs } from "@/lib/creator/jobs";
import { playAreaBounds } from "@/lib/creator/playArea";
import { lookUpFareZones, stopsInZones, ticketsAt } from "@/lib/creator/sources/fareZones";
import { asFareZone, type Ticket } from "@/lib/creator/sources/fareZones/service";
import type { PlaceSuggestion } from "@/lib/creator/sources/geocode";
import { type CreatorAction, reduce } from "@/lib/creator/state/doc";
import { $doc, dispatch, openDoc, redo, undo } from "@/lib/creator/state/store";
import { stationChoice } from "@/lib/creator/stationChoice";
import { findTickets, isWithin, withTickets } from "@/lib/creator/tickets";

import {
  type FareNetworkStub,
  fareZoneAnswer,
  fetchContext,
  osmNode,
  rectanglePlayArea,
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

  it("is unknown for a ticket that doesn't load, which the others don't mind", async () => {
    stubServices({ ...services, tickets: [ticketStub("gone"), zvvTicket] });
    const found = await ticketsAt(stations, fetchContext());
    expect(found.map(({ ticket, uids }) => [ticket.id, uids])).toEqual([
      ["gone", null],
      ["zvv", ["town"]],
    ]);
  });

  it("is not at a funicular beside one of its train stations", async () => {
    stubServices({
      tickets: [gaTicket],
      fareZones: [{ ...ga, stops: [["Wabern bei Bern", 8.51, 47.36, ["1"], ["rail"]]] }],
    });
    const [here] = await ticketsAt(
      [
        station("train", "Wabern", 8.5101, 47.36, rail),
        station("funicular", "Gurtenbahn", 8.5102, 47.36, { modes: ["cable"] }),
      ],
      fetchContext(),
    );
    expect(here.uids).toEqual(["train"]);
  });

  it("is not at a cable car called like a train station, or the other way round", async () => {
    const stops: FareNetworkStub["stops"] = [
      ["Riddes", 8.51, 47.36, ["1"], ["rail"]],
      ["Blatten", 8.54, 47.36, ["1"], ["cable"]],
    ];
    stubServices({ tickets: [gaTicket], fareZones: [{ ...ga, stops }] });
    const near = [
      station("cable", "Riddes (téléphérique)", 8.513, 47.36, { modes: ["cable"] }),
      station("train", "Blatten", 8.541, 47.36, rail),
    ];
    expect(await ticketsAt(near, fetchContext())).toEqual([]);
    // One that is chosen is listed all the same, to be taken back or to go where it is valid.
    const [here] = await ticketsAt(near, fetchContext(), ["ticket:ga"]);
    expect(here.uids).toEqual([]);
  });

  it("is nowhere here once it is listed for elsewhere", async () => {
    const elsewhere = { ...gaTicket, bounds: [0, 50, 1, 51] as Ticket["bounds"] };
    stubServices({ tickets: [elsewhere], fareZones: [ga] });
    const withZones = lookUpFareZones(fetchContext(), false, () => ["ticket:ga"]);
    const found = await withZones(Promise.resolve(stations));
    expect(found.stations.some((s) => s.tickets)).toBe(false);
    expect(found.tickets.map((t) => t.id)).toEqual(["ticket:ga"]);
  });

  it("comes with the fare zones of a download only for the chosen ones", async () => {
    const calls = stubServices(services);
    const loading = () => Promise.resolve(stations);
    const none = await lookUpFareZones(fetchContext())(loading());
    expect(none.fareZones!.map((z) => z.id)).toEqual(["zvv:110"]);
    expect(calls.some((c) => c.url.includes("tickets"))).toBe(false);
    const chosen = lookUpFareZones(fetchContext(), false, () => ["ticket:ga", "zvv:110"]);
    const found = await chosen(loading());
    expect(found.fareZones).toEqual([{ id: "zvv:110", network: "ZVV", code: "110" }]);
    expect(found.tickets).toEqual([{ id: "ticket:ga", network: "Ticket", name: "GA travelcard" }]);
    expect(found.stations.map((s) => s.fareZones)).toEqual([["zvv:110"], [], []]);
    expect(found.stations.map((s) => s.tickets)).toEqual([["ticket:ga"], ["ticket:ga"], undefined]);
  });

  it("is looked up again when a ticket was chosen during the download", async () => {
    stubServices(services);
    const working = vi.mocked(fetch).getMockImplementation()!;
    let answer = () => {};
    const held = new Promise<void>((resolve) => (answer = resolve));
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (String(input).includes("networks.json")) await held;
      return working(input, init);
    });
    let chosen: string[] = [];
    const finding = lookUpFareZones(fetchContext(), false, () => chosen)(Promise.resolve(stations));
    // The stations are there, but not the zones yet.
    await new Promise((resolve) => setTimeout(resolve));
    chosen = ["ticket:ga"];
    answer();
    expect((await finding).stations[1].tickets).toEqual(["ticket:ga"]);
  });

  describe("when something doesn't load", () => {
    const withGa = () =>
      lookUpFareZones(fetchContext(), false, () => ["ticket:ga"])(Promise.resolve(stations));

    it("is known without the fare zones of others", async () => {
      // A network that is listed, but has no files.
      const listed = { ...zvv, id: "ostwind" };
      stubServices({ fareZones: [ga, listed], tickets: [gaTicket] });
      const working = vi.mocked(fetch).getMockImplementation()!;
      vi.mocked(fetch).mockImplementation(async (input, init) =>
        String(input).includes("/ostwind/")
          ? new Response("", { status: 503 })
          : working(input, init),
      );
      const found = await withGa();
      expect(found.fareZones).toBeUndefined();
      expect(found.stations.map((s) => s.fareZones)).toEqual([undefined, undefined, undefined]);
      expect(found.stations.map((s) => Boolean(s.tickets))).toEqual([true, true, false]);
    });

    it("leaves the fare zones as they are, and says so", async () => {
      stubServices({ fareZones: [zvv], tickets: [gaTicket] });
      const found = await withGa();
      expect(found.stations.map((s) => s.fareZones)).toEqual([["zvv:110"], [], []]);
      expect(found).toMatchObject({ tickets: [], failedTickets: ["ticket:ga"] });
      // One that isn't listed any more didn't fail.
      stubServices({ fareZones: [zvv], tickets: [] });
      expect(await withGa()).toMatchObject({ tickets: [], failedTickets: [] });
    });
  });

  it("has all its stops, with zones next to it", async () => {
    stubServices(services);
    const namesOf = async (...ids: string[]) =>
      (await stopsInZones(ids, false, signal)).map((s) => s.name);
    // Also those of buses, whatever is on now.
    expect(await namesOf("ticket:ga")).toEqual(["Town", "Lake", "Far", "Village"]);
    expect(await namesOf("zvv:110")).toEqual(["Town"]);
    expect(await namesOf("zvv:110", "ticket:ga")).toEqual([
      ...["Town", "Town", "Lake", "Far", "Village"],
    ]);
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
  const choose = (id: string, ...uids: string[]) => chooseTicket(ticketStub(id), uids);

  beforeEach(() => {
    const doc = newDoc("Zurich", zurich(), "meters");
    const zoned = stations.map((s) => ({ ...s, fareZones: s.uid === "peak" ? ["zvv:110"] : [] }));
    openDoc({
      ...doc,
      stations: zoned.map((s) => ({ ...s, osmId: s.uid })),
      fareZones: [{ id: "zvv:110", network: "ZVV", code: "110" }],
    });
  });

  it("keeps the stations a ticket is valid at, and undoes that in one step", () => {
    choose("ga", "town", "lake");
    expect(on()).toEqual(["town", "lake"]);
    expect(fareZonesText(fareZonesOf($doc.get()))).toBe("GA");
    undo();
    expect(on()).toHaveLength(3);
    redo();
    expect(on()).toEqual(["town", "lake"]);
  });

  it("adds up with zones and other tickets", () => {
    choose("ga", "town");
    chooseFareZones([...($doc.get().stationRules.fareZones ?? []), "zvv:110"]);
    expect(on()).toEqual(["town", "peak"]);
    expect(stationChoice($doc.get()).how).toContain("only those covered by GA or ZVV zone 110");
    choose("kent", "lake");
    expect(on()).toHaveLength(3);
    chooseFareZones(["ticket:kent"]);
    expect(on()).toEqual(["lake"]);
    chooseFareZones([]);
    expect(on()).toHaveLength(3);
  });

  it("leaves out the others where there are no fare zones at all", async () => {
    // As downloaded, and as saved by an earlier version.
    stubServices({});
    const { stations: zoned, fareZones } = await lookUpFareZones(fetchContext())(
      Promise.resolve(stations),
    );
    for (const some of [zoned, stations]) {
      openDoc({
        ...$doc.get(),
        stations: [...some, station("own", "Own", 8.55, 47.4, { custom: true })],
        fareZones,
      });
      choose("kent", "town");
      expect(on()).toEqual(["town", "own"]);
    }
  });

  it("knows a ticket by what it covers now", () => {
    choose("ga", "town");
    chooseFareZones([]);
    choose("ga", "lake");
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
    chooseTicket(gaTicket, ["town", "lake"]);
    await findStations();
    expect($doc.get().stationRules.fareZones).toEqual(["ticket:ga"]);
    expect(names()).toEqual(["Lake", "Town"]);
  });

  /** The map with what a download of the same stations finds out. */
  const refreshed = (found: Partial<Extract<CreatorAction, { type: "stations/fetched" }>>) => {
    const doc = $doc.get();
    const same = doc.stations.map((s) => ({ ...s, fareZones: undefined, tickets: undefined }));
    const fetched = { type: "stations/fetched" as const, stations: same, ...found };
    return reduce(doc, fetched)
      .stations.filter((s) => s.enabled)
      .map((s) => s.uid);
  };

  it("changes only what a download found out about tickets", () => {
    choose("other", "lake");
    // It was chosen after the download looked up the others.
    expect(refreshed({ fareZones: [] })).toEqual(["lake"]);
    // It is valid nowhere here any more: that is no reason to let in everything.
    expect(refreshed({ fareZones: [], tickets: [asFareZone(ticketStub("other"))] })).toEqual([]);
  });

  it("is as before when the fare zones can't be found out again", () => {
    chooseFareZones(["zvv:110"]);
    expect(refreshed({})).toEqual(["peak"]);
    // Nor do zones matter that were only chosen in a step before.
    choose("ga", "town");
    chooseFareZones(["ticket:ga"]);
    expect(refreshed({ tickets: [] })).toEqual(["town"]);
    undo();
    expect(refreshed({ tickets: [] })).toEqual(["town", "peak"]);
  });

  it("only adds stations when it is chosen next to a zone", () => {
    const unknown = station("new", "New", 8.55, 47.4, rail);
    openDoc({ ...$doc.get(), stations: [...$doc.get().stations, unknown] });
    chooseFareZones(["zvv:110"]);
    expect(on()).toEqual(["peak", "new"]);
    choose("ga", "town");
    expect(on()).toEqual(["town", "peak", "new"]);
    chooseFareZones(["ticket:ga"]);
    expect(on()).toEqual(["town"]);
  });

  it("starts without stations where none of them is known to be covered", async () => {
    stubServices({
      ...services,
      overpass: () => ({ elements: [] }),
      qlever: () => new Response("?s"),
      other: (url) =>
        !url.includes("transitous")
          ? undefined
          : url.includes("BUS")
            ? []
            : [
                {
                  name: "Peak",
                  stopId: "p",
                  lat: 47.405,
                  lon: 8.545,
                  importance: 1,
                  modes: ["REGIONAL_RAIL"],
                },
              ],
    });
    startMap("Zurich", zurich(), { ticket: gaTicket });
    await vi.waitFor(() => expect($jobs.get().stations?.state).toBe("done"));
    expect($doc.get().stations).toHaveLength(1);
    expect(on()).toEqual([]);
    expect(fareZonesText(fareZonesOf($doc.get()))).toBe("GA travelcard");
  });

  it("doesn't let in stations when the chosen ticket can't be looked up", async () => {
    stubTrains();
    const working = vi.mocked(fetch).getMockImplementation()!;
    chooseTicket(gaTicket, ["town", "lake"]);
    vi.mocked(fetch).mockImplementation(async (input, init) =>
      String(input).includes("/ga/") ? new Response("", { status: 503 }) : working(input, init),
    );
    const before = $doc.get().stations;
    void findStations();
    // It tries again by itself a few times.
    const error = "Couldn't find out where the ticket is valid";
    await vi.waitFor(() => expect($jobs.get().stations).toMatchObject({ state: "waiting", error }));
    expect($doc.get().stations).toBe(before);
  });

  it("makes all of a ticket the play area", async () => {
    stubTrains();
    chooseTicket(gaTicket, ["town", "lake"]);
    await fitAreaToFareZones();
    const [west, , east, north] = playAreaBounds($doc.get().playArea!);
    expect([west, east, north].map((d) => Math.round(d * 10) / 10)).toEqual([8.5, 8.9, 47.9]);
    expect($doc.get().stationRules.fareZones).toEqual(["ticket:ga"]);
  });

  it("covers the stops of buses, too, when it starts a map", async () => {
    const bus: FareNetworkStub["stops"][number] = ["Hamlet", 8.1, 47.1, ["1"], ["bus"]];
    stubServices({ tickets: [gaTicket], fareZones: [{ ...ga, stops: [...ga.stops, bus] }] });
    const [west] = playAreaBounds(await loadTicketArea(gaTicket, signal));
    expect(west).toBeLessThan(8.1);
  });

  it("is only played with where it has a stop", async () => {
    stubServices(services);
    expect(await isValidIn(gaTicket, zurich(), signal)).toBe(true);
    // Within its box, and only with a bus stop.
    const around = (lng: number, lat: number) =>
      rectanglePlayArea([lng - 0.001, lat - 0.001, lng + 0.001, lat + 0.001]);
    expect(await isValidIn(gaTicket, around(8.53, 47.36), signal)).toBe(true);
    expect(await isValidIn(gaTicket, around(8.7, 47.6), signal)).toBe(false);
  });

  it("looks for buses only when the ticket has any", async () => {
    const busCalls = async (ticket: Ticket) => {
      const calls = stubServices({
        ...services,
        overpass: () => ({ elements: [] }),
        qlever: () => new Response("?s"),
        other: (url) => {
          if (!url.includes("transitous")) return undefined;
          const isBus = url.includes("BUS");
          const [name, lon] = isBus ? ["Village", 8.53] : ["Town", 8.51];
          const modes = [isBus ? "BUS" : "REGIONAL_RAIL"];
          return [{ name, stopId: name, lat: 47.36, lon, importance: 1, modes }];
        },
      });
      startMap("Zurich", zurich(), { ticket });
      await vi.waitFor(() => expect($jobs.get().stations?.state).toBe("done"));
      return calls.filter((c) => c.url.includes("modes=BUS")).length;
    };
    expect(await busCalls(zvvTicket)).toBe(0);
    expect(names()).toEqual(["Town"]);
    expect($doc.get().stationRules.modes).not.toContain("bus");
    expect(await busCalls(gaTicket)).toBe(1);
    expect(names()).toEqual(["Town", "Village"]);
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

  describe("when the stations come again", () => {
    const TRAIN = { railway: "station", train: "yes" };
    const town = osmNode(1, 8.51, 47.36, { ...TRAIN, name: "Town" });
    const lake = osmNode(2, 8.53, 47.36, { ...TRAIN, name: "Lake", "name:en": "The Lake" });
    /** So far from the station that only the name tells. */
    const LAKE_STOP: FareNetworkStub["stops"][number] = ["Lake", 8.533, 47.36, ["1"], ["rail"]];
    const TOWN_STOP = ga.stops[0];
    const world = {
      mapped: [town, lake],
      validAt: [TOWN_STOP, LAKE_STOP],
      /** Without them, a download is partial. */
      areTimetablesUp: true,
      isTicketUp: true,
    };
    const LAKE = "st-node/2";
    const byUid = (uid: string) => $doc.get().stations.find((s) => s.uid === uid);

    beforeEach(() => {
      Object.assign(world, {
        ...{ mapped: [town, lake], validAt: [TOWN_STOP, LAKE_STOP] },
        ...{ areTimetablesUp: true, isTicketUp: true },
      });
      stubServices({
        overpass: () => ({ elements: world.mapped }),
        other: (url) =>
          world.areTimetablesUp && url.includes("transitous")
            ? url.includes("BUS")
              ? []
              : world.mapped.map(({ id, lon, lat, tags }) => ({
                  ...{ name: (tags as typeof town.tags & { name: string }).name, lon, lat },
                  ...{ stopId: `t${id}`, importance: 1, modes: ["REGIONAL_RAIL"] },
                }))
            : undefined,
      });
      const others = vi.mocked(fetch).getMockImplementation()!;
      vi.mocked(fetch).mockImplementation(async (input, init) => {
        const url = String(input);
        if (!url.includes("fare-zones")) return others(input, init);
        if (url.includes("/ga/") && !world.isTicketUp) return new Response("", { status: 503 });
        const networks = [zvv, { ...ga, stops: world.validAt }];
        return new Response(JSON.stringify(fareZoneAnswer(url, networks, [gaTicket])));
      });
      const known = { ...rail, fareZones: [] };
      openDoc({
        ...newDoc("Zurich", zurich(), "meters"),
        stations: [
          station("st-node/1", "Town", 8.51, 47.36, { ...known, osmId: "node/1" }),
          station(LAKE, "Lake", 8.53, 47.36, { ...known, osmId: "node/2" }),
        ],
        fareZones: [],
      });
      chooseTicket(gaTicket, ["st-node/1", LAKE]);
    });

    it("leaves out one that is missing in a partial download and not covered any more", async () => {
      world.mapped = [town];
      world.areTimetablesUp = false;
      await findStations();
      expect(names()).toEqual(["Lake", "Town"]);
      world.validAt = [TOWN_STOP];
      await findStations();
      expect(names()).toEqual(["Town"]);
      expect(byUid(LAKE)).toMatchObject({ enabled: false, off: "fare" });
      // It is covered again, though it still doesn't come.
      world.validAt = [TOWN_STOP, LAKE_STOP];
      await findStations();
      expect(names()).toEqual(["Lake", "Town"]);
    });

    it("goes by the transport the map knows when a partial download has another", async () => {
      const cable = { modes: ["cable" as const], tickets: undefined };
      const doc = $doc.get();
      openDoc({
        ...doc,
        stations: doc.stations.map((s) => (s.uid === LAKE ? { ...s, ...cable } : s)),
      });
      world.areTimetablesUp = false;
      await findStations();
      expect(byUid(LAKE)).toMatchObject({ modes: ["cable"], enabled: false });
      expect(byUid(LAKE)?.tickets).toBeUndefined();
      // A complete one knows better.
      world.areTimetablesUp = true;
      await findStations();
      expect(byUid(LAKE)).toMatchObject({ modes: ["rail"], tickets: ["ticket:ga"] });
    });

    it("knows a renamed one that is gone by its original name", async () => {
      dispatch({ type: "stations/edit", uids: [LAKE], patch: { name: "Seaside" } });
      world.mapped = [town];
      await findStations();
      expect(names()).toEqual(["Seaside", "Town"]);
      world.validAt = [TOWN_STOP];
      await findStations();
      expect(names()).toEqual(["Town"]);
      expect(byUid(LAKE)).toMatchObject({ name: "Seaside", off: "fare" });
      // Nor does the edit bring it back where it wasn't made.
      undo();
      expect(byUid(LAKE)).toBeUndefined();
    });

    it("looks for a moved one where it was, and tells the steps to undo as well", async () => {
      dispatch({ type: "stations/edit", uids: [LAKE], patch: { at: [8.57, 47.4] } });
      world.mapped = [town];
      world.areTimetablesUp = false;
      await findStations();
      expect(byUid(LAKE)).toMatchObject({ lng: 8.57, enabled: true, tickets: ["ticket:ga"] });
      world.validAt = [TOWN_STOP];
      await findStations();
      expect(byUid(LAKE)).toMatchObject({ lng: 8.57, off: "fare" });
      undo();
      expect(byUid(LAKE)).toMatchObject({ lng: 8.53, off: "fare" });
      redo();
      expect(byUid(LAKE)).toMatchObject({ lng: 8.57, off: "fare" });
      // One that does come is found where the source has it.
      world.mapped = [town, lake];
      world.validAt = [TOWN_STOP, LAKE_STOP];
      await findStations();
      expect(byUid(LAKE)).toMatchObject({ lng: 8.57, enabled: true, tickets: ["ticket:ga"] });
    });

    it("remembers the source position across repeated full downloads and reopening", async () => {
      dispatch({ type: "stations/edit", uids: [LAKE], patch: { at: [8.57, 47.4] } });
      dispatch({ type: "stations/edit", uids: [LAKE], patch: { at: [8.58, 47.4] } });
      world.mapped = [town];
      await findStations();
      openDoc(structuredClone($doc.get()));
      await findStations();
      expect(byUid(LAKE)).toMatchObject({ lng: 8.58, enabled: true, tickets: ["ticket:ga"] });
      const here = await ticketsAt($doc.get().stations, fetchContext());
      expect(here.find((t) => t.ticket.id === "ga")?.uids).toContain(LAKE);
      world.validAt = [TOWN_STOP];
      await findStations();
      expect(byUid(LAKE)?.off).toBe("fare");
    });

    it("lets a moved pin in a pre-ticket draft choose its first ticket", async () => {
      const doc = $doc.get();
      openDoc({
        ...doc,
        tickets: undefined,
        stationRules: { ...doc.stationRules, fareZones: [] },
        stations: doc.stations.map((s) => ({
          ...s,
          tickets: undefined,
          ...(s.uid === LAKE && { moved: true, lng: 8.5301 }),
        })),
      });
      const here = await ticketsAt($doc.get().stations, fetchContext());
      const ga = here.find((t) => t.ticket.id === "ga")!;
      chooseTicket(ga.ticket, ga.uids!);
      expect(byUid(LAKE)).toMatchObject({ enabled: true, tickets: ["ticket:ga"] });
    });

    it("keeps coverage for a legacy moved pin until the source gives its location again", async () => {
      const doc = $doc.get();
      openDoc({
        ...doc,
        stations: doc.stations.map((s) => (s.uid === LAKE ? { ...s, moved: true, lng: 8.58 } : s)),
      });
      world.mapped = [town];
      await findStations();
      expect(byUid(LAKE)?.tickets).toEqual(["ticket:ga"]);
      world.mapped = [town, lake];
      await findStations();
      expect(byUid(LAKE)).toMatchObject({ lng: 8.58, originalAt: [8.53, 47.36] });
      world.mapped = [town];
      world.validAt = [TOWN_STOP];
      await findStations();
      expect(byUid(LAKE)?.off).toBe("fare");
    });

    it("does the same when the names change their language", async () => {
      expect(await setEnglishNames(true)).toEqual([]);
      expect(names()).toEqual(["The Lake", "Town"]);
      world.mapped = [town];
      world.areTimetablesUp = false;
      world.validAt = [TOWN_STOP];
      expect(await setEnglishNames(false)).toEqual([]);
      expect(names()).toEqual(["Town"]);
      expect(byUid(LAKE)?.off).toBe("fare");
      undo();
      expect(names()).toEqual(["The Lake", "Town"]);
    });

    it("gives a step to undo the transport its ticket was looked up for", async () => {
      // Only this step learns that a cable car stops there, and not a train.
      const before = $doc.get().stations;
      const cable = before.map((s) => (s.uid === LAKE ? { ...s, modes: ["cable" as const] } : s));
      dispatch({ type: "stations/fetched", stations: cable });
      world.mapped = [town];
      world.areTimetablesUp = false;
      await findStations();
      undo();
      expect(byUid(LAKE)).toMatchObject({ modes: ["cable"], enabled: false });
      expect(byUid(LAKE)?.tickets).toBeUndefined();
    });

    it("changes nothing until the ticket can be looked up, then tries again by itself", async () => {
      vi.useFakeTimers();
      try {
        world.mapped = [town];
        world.areTimetablesUp = false;
        world.validAt = [TOWN_STOP];
        world.isTicketUp = false;
        const before = $doc.get().stations;
        const done = findStations();
        await vi.advanceTimersByTimeAsync(1000);
        expect($jobs.get().stations?.state).toBe("waiting");
        expect($doc.get().stations).toBe(before);
        world.isTicketUp = true;
        await vi.advanceTimersByTimeAsync(20_000);
        await done;
      } finally {
        vi.useRealTimers();
      }
      expect($jobs.get().stations?.state).toBe("done");
      expect(names()).toEqual(["Town"]);
    });

    it("leaves alone what was chosen by hand, and bus stops while buses are off", async () => {
      const doc = $doc.get();
      const tickets = ["ticket:ga"];
      const village = { modes: ["bus" as const], fareZones: ["zvv:110"], tickets };
      openDoc({
        ...doc,
        stations: [
          ...doc.stations.map((s) => (s.uid === LAKE ? { ...s, pinned: true } : s)),
          station("st-node/3", "Village", 8.55, 47.38, { ...village, osmId: "node/3" }),
          station("own", "Own", 8.55, 47.4, { custom: true, tickets }),
        ],
        fareZones: [{ id: "zvv:110", network: "ZVV", code: "110" }],
      });
      // The stop is on the map as one of trains now, which a partial download can't be sure of.
      world.mapped = [town, osmNode(3, 8.55, 47.38, { ...TRAIN, name: "Village" })];
      world.validAt = [TOWN_STOP];
      world.areTimetablesUp = false;
      for (const mapped of [world.mapped, [town]]) {
        world.mapped = mapped;
        await findStations();
        expect(byUid("st-node/3")).toMatchObject({ ...village, off: "mode" });
        expect($doc.get().fareZones?.map((z) => z.id)).toContain("zvv:110");
        expect(byUid(LAKE)).toMatchObject({ enabled: true, tickets: undefined });
        expect(byUid("own")).toMatchObject({ enabled: true, tickets });
      }
    });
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
    // There is no place called so, but it is only another name.
    expect(clear("london")[0]).toBe(false);
    expect(clear("oyster")[0]).toBe(true);
    // The places didn't load, and London is one.
    expect(withTickets("london", [], tickets, true)[0]).toMatchObject({
      ...{ name: "Oyster", isClear: false },
    });
  });

  it("only offers places where the ticket can be valid", () => {
    expect(isWithin(place("Zurich"), tickets[0])).toBe(true);
    expect(isWithin(place("Berlin", "b", { at: [13.4, 52.5] }), tickets[0])).toBe(false);
    const bounds: PlaceSuggestion["bounds"] = [5, 45, 11, 48];
    expect(isWithin(place("Region", "r", { at: [0, 0], bounds }), tickets[0])).toBe(true);
  });

  it("names a ticket among the fare zones", () => {
    expect(asFareZone(tickets[2])).toEqual({
      ...{ id: "ticket:kent-rover", network: "Ticket", name: "Kent Rover" },
    });
  });
});
