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

/** Wikidata itself takes only 50 at a time. */
async function wikipediasFromWikidata(items: string[], signal: AbortSignal) {
  const batches: string[][] = [];
  for (let i = 0; i < items.length; i += WIKIDATA_BATCH) {
    batches.push(items.slice(i, i + WIKIDATA_BATCH));
  }
  const pages = await Promise.all(
    batches.map((batch) => {
      const params = new URLSearchParams({
        action: "query",
        prop: "pageprops",
        ppprop: "wb-sitelinks",
        titles: batch.join("|"),
        format: "json",
        formatversion: "2",
        origin: "*",
      });
      return ask(`${WIKIDATA_URL}?${params}`, {
        signal,
        timeoutMs: 6000,
        read: (text) => (JSON.parse(text) as WikidataPages).query.pages,
      });
    }),
  );
  return new Map(
    pages.flat().map((p) => [p.title, Number(p.pageprops?.["wb-sitelinks"]) || 0] as const),
  );
}
