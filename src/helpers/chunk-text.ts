/**
 * Deterministic text chunking, moved from the worker's transform.text-chunker processor (same code, same
 * results). `chunkText(document, options)` is the helper for code steps; `chunkTextWith(config)` takes today's
 * full config and is what the worker's tests run.
 */
import { normalizePagesInput, type PageOffset } from './pages.js';
import {
  TextChunkerConfigSchema,
  type TextChunkerConfig as TransformTextChunkerConfig,
  type TextChunkerOutput as TransformTextChunkerOutput,
} from './schemas.js';

/** Page indexes whose [startOffset, endOffset) intersects [chunkStart, chunkEnd). */
function pagesForRange(pages: PageOffset[] | null, chunkStart: number, chunkEnd: number): number[] {
  if (!pages) return [];
  const out: number[] = [];
  for (const p of pages) {
    if (p.endOffset <= chunkStart) continue;
    if (p.startOffset >= chunkEnd) break;
    out.push(p.pageIndex);
  }
  return out;
}

/**
 * Walks `splitOn` regexes in priority order; for each, picks the LATEST match
 * in `[start + minBoundaryOffset, ceil)`. `minBoundaryOffset` keeps boundary
 * matches from collapsing into tiny chunks. Falls through to char-cut at
 * `ceil` when nothing matches.
 */
function chooseCutOffset(
  text: string,
  start: number,
  ceil: number,
  splitOn: RegExp[],
  minBoundaryOffset: number
): number {
  const minOffset = start + minBoundaryOffset;
  if (ceil <= minOffset) return ceil;
  const slice = text.slice(start, ceil);
  for (const rx of splitOn) {
    rx.lastIndex = 0;
    let last = -1;
    let m: RegExpExecArray | null;
    while ((m = rx.exec(slice)) !== null) {
      const absStart = start + m.index;
      if (absStart >= minOffset && absStart < ceil) last = absStart;
      // Avoid infinite loop on zero-width matches.
      if (m.index === rx.lastIndex) rx.lastIndex += 1;
    }
    if (last !== -1) return last;
  }
  return ceil;
}

function compileSplitOn(patterns: string[] | undefined): RegExp[] {
  if (!patterns) return [];
  return patterns.map((src, i) => {
    try {
      return new RegExp(src, 'g');
    } catch (err) {
      throw new Error(
        `splitOn[${i}]: invalid regex "${src}": ${err instanceof Error ? err.message : String(err)}`
      );
    }
  });
}

export function chunkTextWith(config: TransformTextChunkerConfig): TransformTextChunkerOutput {
  if (config.overlap >= config.maxChars / 2) {
    throw new Error(
      `overlap (${config.overlap}) must be less than maxChars / 2 (${config.maxChars / 2})`
    );
  }
  if (config.preserveHeader >= config.maxChars / 2) {
    throw new Error(
      `preserveHeader (${config.preserveHeader}) must be less than maxChars / 2 (${config.maxChars / 2})`
    );
  }

  const { text, pages } = normalizePagesInput(config.input);
  const inputChars = text.length;

  if (inputChars === 0) {
    return {
      chunks: [],
      summary: {
        inputChars: 0,
        totalChunks: 0,
        avgChunkChars: 0,
        maxChunkChars: 0,
        truncated: false,
      },
    };
  }

  const splitOn = compileSplitOn(config.splitOn);
  const headerText = config.preserveHeader > 0 ? text.slice(0, config.preserveHeader) : '';
  const minBoundaryOffset = Math.floor(config.maxChars * 0.5);

  // Output budget per chunk: maxChars total includes the header prefix when
  // preserveHeader > 0, so we cut the body at maxChars - headerLen.
  const bodyBudget = config.maxChars - headerText.length;

  type RawChunk = { start: number; end: number };
  const raw: RawChunk[] = [];
  let cursor = 0;
  while (cursor < inputChars) {
    const ceil = Math.min(cursor + bodyBudget, inputChars);
    const cut =
      ceil >= inputChars
        ? inputChars
        : chooseCutOffset(text, cursor, ceil, splitOn, minBoundaryOffset);
    raw.push({ start: cursor, end: cut });
    if (cut >= inputChars) break;
    cursor = Math.max(cut - config.overlap, cursor + 1);
  }

  // Merge a too-small trailing chunk into its predecessor.
  if (
    raw.length >= 2 &&
    config.minChunkChars > 0 &&
    raw[raw.length - 1].end - raw[raw.length - 1].start < config.minChunkChars
  ) {
    const tail = raw.pop()!;
    raw[raw.length - 1].end = tail.end;
  }

  // Apply maxChunks safety cap.
  const truncated = raw.length > config.maxChunks;
  const kept = raw.slice(0, config.maxChunks);

  const chunks: TransformTextChunkerOutput['chunks'] = kept.map((r, i) => {
    const body = text.slice(r.start, r.end);
    // Skip header on the first chunk — it's already included as the body's
    // prefix. Subsequent chunks prepend the header verbatim.
    const chunkText = i === 0 || headerText.length === 0 ? body : `${headerText}\n${body}`;
    return {
      text: chunkText,
      index: i,
      total: kept.length,
      startOffset: r.start,
      endOffset: r.end,
      pages: pagesForRange(pages, r.start, r.end),
    };
  });

  const lengths = chunks.map((c) => c.text.length);
  const avg =
    lengths.length === 0 ? 0 : Math.round(lengths.reduce((a, b) => a + b, 0) / lengths.length);
  const max = lengths.length === 0 ? 0 : Math.max(...lengths);

  return {
    chunks,
    summary: {
      inputChars,
      totalChunks: chunks.length,
      avgChunkChars: avg,
      maxChunkChars: max,
      truncated,
    },
  };
}

/** What chunkText reads: text, or a parsed document (its pages give each chunk its pages). */
export type ChunkInput =
  | string
  | { readonly pages: readonly { readonly pageIndex: number; readonly text: string }[] };
export interface ChunkOptions {
  /** Target chunk size in characters, 100 to 100000. The hard ceiling per chunk is 1.5 times this. */
  maxChars: number;
  /** Characters repeated at chunk boundaries. Default 0; less than maxChars / 2. */
  overlap?: number;
  /** Regexes tried in order near a boundary; the first that matches wins. Without a match the text is cut. */
  splitOn?: string[];
  /** At most this many chunks (1 to 1000, default 64); the rest are dropped and summary.truncated is true. */
  maxChunks?: number;
  /** The first N characters of the text are put in front of every chunk. Default 0. */
  preserveHeader?: number;
  /** A last chunk shorter than this is merged into the one before. Default 0. */
  minChunkChars?: number;
}
export type ChunkResult = TransformTextChunkerOutput;
/**
 * Cut a text or a parsed document into chunks at natural boundaries (was the transform.text-chunker step):
 * `execute: ({ steps }) => chunkText(steps.parse, { maxChars: 8000, overlap: 200 })`.
 */
export function chunkText(input: ChunkInput, options: ChunkOptions): ChunkResult {
  const doc =
    typeof input === 'string'
      ? input
      : { pages: input.pages.map((p) => ({ pageIndex: p.pageIndex, text: p.text })) };
  return chunkTextWith(TextChunkerConfigSchema.parse({ ...options, input: doc }));
}
