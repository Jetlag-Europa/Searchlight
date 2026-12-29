import { askQlever } from "@/lib/creator/qlever";
import { ask, firstAnswer } from "@/lib/creator/sources/net";
import { anySignal } from "@/lib/newerBrowsers";

const WIKIDATA_URL = "https://www.wikidata.org/w/api.php";
const WIKIDATA_BATCH = 50;
const MOST_FROM_WIKIDATA = 500;

/** What was found out so far, so that another area asks only for what is new in it. */
const known = new Map<string, number>();
export const forgetWikipedias = () => known.clear();

/** What `find` says about the items not known yet. An item that is missing in the result is unknown. */
async function askNew(
  items: readonly string[],
  find: (unknown: string[]) => Promise<Map<string, number>>,
  signal: AbortSignal,
): Promise<ReadonlyMap<string, number>> {
  const unknown = items.filter((item) => !known.has(item));
  if (unknown.length > 0) {
    try {
      for (const [item, count] of await find(unknown)) known.set(item, count);
    } catch {
      signal.throwIfAborted();
    }
  }
  return known;
}

/**
 * In how many languages Wikipedia has each Wikidata item. Those that couldn't be found out
 * are missing: that is not the same as 0.
 */
export const askWikipedias = (items: readonly string[], signal: AbortSignal) =>
  askNew(
    items,
    (unknown) =>
      firstAnswer(
        (s) => wikipediasFromQlever(unknown, s),
        (s) => wikipediasFromWikidata(unknown.slice(0, MOST_FROM_WIKIDATA), s),
        signal,
      ),
    signal,
  );

const PATIENCE_MS = 3000;

/** The same for stations, which nobody waits long for. */
export const askStationWikipedias = (items: readonly string[], signal: AbortSignal) =>
  askNew(
    items,
    (unknown) =>
      wikipediasFromQlever(unknown, anySignal([signal, AbortSignal.timeout(PATIENCE_MS)])),
    signal,
  );

async function wikipediasFromQlever(items: readonly string[], signal: AbortSignal) {
  const rows = await askQlever(
    `SELECT ?item ?count WHERE { VALUES ?item { ${items.map((q) => `wd:${q}`).join(" ")} } ?item wikibase:sitelinks ?count }`,
    signal,
    { dataset: "wikidata", timeoutMs: 6000 },
  );
  const found = new Map(rows.map((r) => [r.item?.split("/").pop() ?? "", Number(r.count) || 0]));
  // It leaves out items that were joined with another one.
  return new Map(items.map((item) => [item, found.get(item) ?? 0]));
}

interface WikidataPages {
  query: { pages: { title: string; pageprops?: { "wb-sitelinks"?: string } }[] };
}

/** Wikidata itself takes only 50 at a time, and refuses who sends many requests at once. */
async function wikipediasFromWikidata(items: readonly string[], signal: AbortSignal) {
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
