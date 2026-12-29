const NAMED_XML_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

/**
 * Strips literal CDATA wrappers and decodes XML/HTML entities (including
 * double-encoded entities such as `&amp;amp;` commonly exported inside Google
 * My Maps KML `<![CDATA[...]]>` blocks).
 */
export function decodeImportedText(raw: string): string {
  let text = raw.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
  for (let pass = 0; pass < 3; pass++) {
    const next = text.replace(
      /&(amp|lt|gt|quot|apos|nbsp|#(\d+)|#x([0-9a-f]+));/gi,
      (match, named: string, dec?: string, hex?: string) => {
        if (dec !== undefined) {
          const cp = Number(dec);
          return Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff
            ? String.fromCodePoint(cp)
            : match;
        }
        if (hex !== undefined) {
          const cp = parseInt(hex, 16);
          return Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff
            ? String.fromCodePoint(cp)
            : match;
        }
        return NAMED_XML_ENTITIES[named.toLowerCase()] ?? match;
      },
    );
    if (next === text) break;
    text = next;
  }
  return text.trim();
}
