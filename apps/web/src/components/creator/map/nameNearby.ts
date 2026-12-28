const REVERSE_URL = "https://photon.komoot.io/reverse";

/** What a new pin may be named after, as `osm_tag` filters. */
const TAGS = {
  station: ["railway", "public_transport", "highway:bus_stop", "amenity:ferry_terminal"],
  place: ["tourism", "amenity", "leisure", "historic", "natural", "aeroway", "man_made"],
};
const RADIUS_KM = { station: 0.12, place: 0.05 };

/** The name of what is mapped here, if anything; null as well when it can't be asked. */
export async function nameNearby(
  [lng, lat]: [number, number],
  kind: "station" | "place",
  signal: AbortSignal,
): Promise<string | null> {
  const query = new URLSearchParams({
    lat: String(lat),
    lon: String(lng),
    radius: String(RADIUS_KM[kind]),
    limit: "1",
  });
  for (const tag of TAGS[kind]) query.append("osm_tag", tag);
  try {
    const response = await fetch(`${REVERSE_URL}?${query}`, { signal });
    const { features } = (await response.json()) as {
      features: { properties: { name?: string } }[];
    };
    return features[0]?.properties.name ?? null;
  } catch {
    return null;
  }
}
