/**
 * Shared helper for transform.text-chunker and transform.regex-extract:
 * normalize the union input (`string | { pages: [{ pageIndex, text }] }`) into
 * a single text string plus an optional page→offset map. Both operators need
 * to translate offsets in the joined string back to source page indexes.
 *
 * Pages are joined with a single newline. The separator participates in
 * cumulative offsets so a chunk that crosses the seam reports both pages.
 */

interface InputPage {
  pageIndex: number;
  text: string;
}

export interface PageOffset {
  pageIndex: number;
  /** Cumulative offset where this page's text starts in the joined string. */
  startOffset: number;
  /** Cumulative offset where this page's text ends (exclusive). */
  endOffset: number;
  /** Original page text — kept for callers that need it (e.g. text-chunker). */
  text: string;
}

const SEP = '\n';

export function normalizePagesInput(input: string | { pages: InputPage[] }): {
  text: string;
  pages: PageOffset[] | null;
} {
  if (typeof input === 'string') return { text: input, pages: null };

  const pages: PageOffset[] = [];
  const parts: string[] = [];
  let cursor = 0;
  for (let i = 0; i < input.pages.length; i++) {
    const p = input.pages[i];
    const start = cursor;
    parts.push(p.text);
    cursor += p.text.length;
    pages.push({ pageIndex: p.pageIndex, text: p.text, startOffset: start, endOffset: cursor });
    if (i < input.pages.length - 1) {
      parts.push(SEP);
      cursor += SEP.length;
    }
  }
  return { text: parts.join(''), pages };
}
