import { askQlever } from "@/lib/creator/qlever";
import { ask, firstAnswer } from "@/lib/creator/sources/net";

const WIKIDATA_URL = "https://www.wikidata.org/w/api.php";
const WIKIDATA_BATCH = 50;
const MOST_FROM_WIKIDATA = 500;

/** In how many languages Wikipedia has each Wikidata item. Only for ranking, so it may fail. */
export async function askWikipedias(
  items: string[],
  signal: AbortSignal,
): Promise<Map<string, number>> {
  if (items.length === 0) return new Map();
  try {
    return await firstAnswer(
      (s) => wikipediasFromQlever(items, s),
      (s) => wikipediasFromWikidata(items.slice(0, MOST_FROM_WIKIDATA), s),
      signal,
    );
  } catch {
    signal.throwIfAborted();
    return new Map();
  }
}

const PATIENCE_MS = 3000;

/** The same for stations, which nobody waits long for: none when it isn't known soon. */
export async function askStationWikipedias(
  items: string[],
  signal: AbortSignal,
): Promise<Map<string, number>> {
  if (items.length === 0) return new Map();
  const patience = AbortSignal.any([signal, AbortSignal.timeout(PATIENCE_MS)]);
  try {
    return await wikipediasFromQlever(items, patience);
  } catch {
    signal.throwIfAborted();
    return new Map();
  }
}

async function wikipediasFromQlever(items: string[], signal: AbortSignal) {
  const rows = await askQlever(
    `SELECT ?item ?count WHERE { VALUES ?item { ${items.map((q) => `wd:${q}`).join(" ")} } ?item wikibase:sitelinks ?count }`,
    signal,
    { dataset: "wikidata", timeoutMs: 6000 },
  );
  return new Map(rows.map((r) => [r.item?.split("/").pop() ?? "", Number(r.count) || 0]));
}

interface WikidataPages {
  query: { pages: { title: string; pageprops?: { "wb-sitelinks"?: string } }[] };
}

/** Wikidata itself takes only 50 at a time, and refuses who sends many requests at once. */
async function wikipediasFromWikidata(items: string[], signal: AbortSignal) {
  const counts = new Map<string, number>();
  for (let i = 0; i < items.length; i += WIKIDATA_BATCH) {
    const params = new URLSearchParams({
      action: "query",
      prop: "pageprops",
      ppprop: "wb-sitelinks",
      titles: items.slice(i, i + WIKIDATA_BATCH).join("|"),
      format: "json",
      formatversion: "2",
      origin: "*",
    });
    const pages = await ask(`${WIKIDATA_URL}?${params}`, {
      signal,
      timeoutMs: 6000,
      read: (text) => (JSON.parse(text) as WikidataPages).query.pages,
    });
    for (const p of pages) counts.set(p.title, Number(p.pageprops?.["wb-sitelinks"]) || 0);
  }
  return counts;
}
