import { afterEach, expect, it, vi } from "vitest";

import { fetchUkWardsFromOns, ONS_WARDS_URL } from "@/lib/creator/onsWards";

import { box, stubFetch, zurich } from "./helpers/creatorFixtures";

afterEach(() => vi.restoreAllMocks());

// Around the fixture play area [8.5, 47.35, 8.6, 47.42]; the service isn't asked, so any place will do.
const ward = (code: string, name: string, council: string, ring: number[][] | null) => ({
  geometry: ring && { type: "Polygon", coordinates: [ring] },
  properties: { WD26CD: code, WD26NM: name, LAD26NM: council },
});

it("fetches the wards in the play area, cropped, and tells same-named ones apart by council", async () => {
  const calls = stubFetch({
    features: [
      ward("E3", "Hale", "Trafford", box(8.55, 47.36, 8.7, 47.4)),
      ward("E1", "St Mary's", "Bury", box(8.51, 47.36, 8.53, 47.38)),
      ward("E2", "St Mary's", "Oldham", box(8.53, 47.36, 8.55, 47.38)),
      ward("E4", "Hale", "Halton", box(9, 47.36, 9.1, 47.38)),
      ward("E5", "No shape", "Bury", null),
    ],
  });
  const res = await fetchUkWardsFromOns({ playArea: zurich() });
  // The Hale outside the play area is dropped, so the other needs no council.
  expect(res.items.map((i) => [i.uid, i.name])).toEqual([
    ["ons-E3", "Hale"],
    ["ons-E1", "St Mary's (Bury)"],
    ["ons-E2", "St Mary's (Oldham)"],
  ]);
  expect(res.skippedOutside).toBe(2);
  const lngs = (res.items[0].geometry.coordinates as number[][][])[0].map(([lng]) => lng);
  expect(Math.max(...lngs)).toBeCloseTo(8.6);

  const url = new URL(calls[0].url);
  expect(url.origin + url.pathname).toBe(ONS_WARDS_URL);
  expect(url.searchParams.get("geometry")!.split(",").map(Number)).toEqual([
    expect.closeTo(8.5, 3),
    expect.closeTo(47.35, 3),
    expect.closeTo(8.6, 3),
    expect.closeTo(47.42, 3),
  ]);
});

it.each([
  [{ error: { message: "Invalid URL" } }, /Invalid URL/],
  [{ features: [], properties: { exceededTransferLimit: true } }, /smaller play area/],
  [new Response("", { status: 503 }), /HTTP 503/],
])("reports a failed or cut-off ward answer", async (reply, message) => {
  stubFetch(reply);
  await expect(fetchUkWardsFromOns({ playArea: zurich() })).rejects.toThrow(message);
});
