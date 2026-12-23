const MAX_CHUNK = 1_200;

/** Splits text on paragraph boundaries into chunks of at most MAX_CHUNK characters. */
export function chunkText(text: string, max = MAX_CHUNK): string[] {
  const paragraphs = text
    .replace(/\r\n/g, '\n')
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);
  const chunks: string[] = [];
  let current = '';
  for (const para of paragraphs) {
    const pieces =
      para.length > max ? (para.match(new RegExp(`[\\s\\S]{1,${max}}`, 'g')) ?? []) : [para];
    for (const piece of pieces) {
      if (current && current.length + piece.length + 2 > max) {
        chunks.push(current);
        current = '';
      }
      current = current ? `${current}\n\n${piece}` : piece;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

/** Turns free text into a safe OR-query of plain terms (no tsquery operators reach PostgreSQL). */
export function toSearchTerms(query: string): string[] {
  const terms = query.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? [];
  return [...new Set(terms)].slice(0, 20);
}
