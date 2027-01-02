import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { expect, it, vi } from "vitest";

import { isValidIn, stopsInZones } from "@/lib/creator/sources/fareZones";
import {
  FARE_ZONES_URL,
  loadFareNetworks,
  loadFareStops,
  loadTickets,
} from "@/lib/creator/sources/fareZones/service";

import { rectanglePlayArea } from "./helpers/creatorFixtures";

// Optional integration check against an actual producer release, without live requests.
// FARE_ZONES_PUBLIC=/path/to/data/public/fare-zones pnpm exec vitest run tests/creatorFareRelease.test.ts
const root = process.env.FARE_ZONES_PUBLIC;
it.skipIf(!root)(
  "reads a complete fare-zones release with the Creator's own decoder",
  async () => {
    const { signal } = new AbortController();
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (!url.startsWith(FARE_ZONES_URL + "/v1/")) throw new Error(url);
      return new Response(await readFile(join(root!, url.slice(FARE_ZONES_URL.length)), "utf8"));
    });
    try {
      const networks = await loadFareNetworks(signal);
      const tickets = await loadTickets(signal);
      expect(networks.length).toBeGreaterThan(0);
      expect(tickets.length).toBeGreaterThan(0);
      for (const { id, buses } of networks) {
        const rail = await loadFareStops(id, "stations", signal);
        const bus = await loadFareStops(id, "buses", signal);
        expect(bus.stops.length > 0, id).toBe(!!buses);
        const zones = new Set(rail.zones.map((z) => z.id));
        const stops = [...rail.stops, ...bus.stops];
        expect(stops.length, id).toBeGreaterThan(0);
        expect(
          stops.every((s) => s.zones.length && s.zones.every((z) => zones.has(z))),
          id,
        ).toBe(true);
      }
      for (const ticket of tickets) {
        const stops = await stopsInZones(["ticket:" + ticket.id], false, signal);
        const [w, s, e, n] = ticket.bounds;
        expect(stops.length, ticket.id).toBeGreaterThanOrEqual(ticket.stations);
        expect(
          stops.every(({ lng, lat }) => lng >= w && lng <= e && lat >= s && lat <= n),
          ticket.id,
        ).toBe(true);
        expect(await isValidIn(ticket, rectanglePlayArea(ticket.bounds), signal), ticket.id).toBe(
          true,
        );
      }
    } finally {
      fetch.mockRestore();
    }
  },
  30000,
);
