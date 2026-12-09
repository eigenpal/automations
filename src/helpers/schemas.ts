/**
 * The option schemas of chunkText and regexExtract: copies of today's transform.text-chunker and
 * transform.regex-extract config schemas in packages/types (the SDK is published without that package).
 * src/helpers/schema-parity.test.ts fails when a copy drifts.
 */
import { z } from 'zod';

const ParsedDocPageSchema = z.object({
  pageIndex: z.number().int().nonnegative(),
  text: z.string(),
});

export const TextChunkerConfigSchema = z.object({
  input: z
    .union([z.string(), z.object({ pages: z.array(ParsedDocPageSchema).min(1) }).passthrough()])
    .describe(
      'Either raw text or a parsed-document object `{ pages: [{ pageIndex, text }] }` (for example the output of ai.parse). Pages preserve per-chunk page provenance.'
    ),
  maxChars: z
    .number()
    .int()
    .min(100)
    .max(100_000)
    .describe('Target chunk size in characters. Hard ceiling per chunk is 1.5x.'),
  overlap: z
    .number()
    .int()
    .nonnegative()
    .default(0)
    .describe('Characters duplicated at chunk boundaries (default 0). Must be < maxChars / 2.'),
  splitOn: z
    .array(z.string())
    .optional()
    .describe(
      'Ordered list of regexes; the first that matches near the chunk boundary wins. Falls back to char-cut when none match. Tip: list narrowest first (e.g. /\\d+\\.\\d+\\s+/ before /\\n\\n+/).'
    ),
  maxChunks: z
    .number()
    .int()
    .min(1)
    .max(1000)
    .default(64)
    .describe('Safety cap; later chunks are dropped and `summary.truncated` flips to true.'),
  preserveHeader: z
    .number()
    .int()
    .nonnegative()
    .default(0)
    .describe(
      'Prepend the first N characters of the input to every chunk (good for "always include the contract title").'
    ),
  minChunkChars: z
    .number()
    .int()
    .nonnegative()
    .default(0)
    .describe('Trailing chunks shorter than this are merged into the previous chunk.'),
});

export const TextChunkerOutputSchema = z.object({
  chunks: z.array(
    z.object({
      text: z.string(),
      index: z.number().int().nonnegative(),
      total: z.number().int().nonnegative(),
      startOffset: z.number().int().nonnegative(),
      endOffset: z.number().int().nonnegative(),
      pages: z
        .array(z.number().int().nonnegative())
        .describe('Page indexes that contributed text to this chunk (empty for raw-string input).'),
    })
  ),
  summary: z.object({
    inputChars: z.number().int().nonnegative(),
    totalChunks: z.number().int().nonnegative(),
    avgChunkChars: z.number().int().nonnegative(),
    maxChunkChars: z.number().int().nonnegative(),
    truncated: z.boolean(),
  }),
});

/**
 * Deterministic field extraction by named regex patterns. The deterministic
 * counterpart to ai.extract , pulls a few fields (contract numbers, dates,
 * IDs) without an LLM round-trip.
 *
 * Input mirrors text-chunker: raw string OR `{ pages: [{ pageIndex, text }] }`.
 * When pages are provided each match's source `pageIndex` is recorded in the
 * `_evidence` envelope so callers can trace which page yielded which value.
 */
const RegexNormalizerSchema = z.enum([
  'strip_spaces',
  'strip_punct',
  'collapse_whitespace',
  'lower',
  'upper',
  'trim',
]);

const RegexFormatSchema = z.enum(['iso_date', 'iso_number', 'lower', 'upper', 'trim']);

/**
 * Validate a regex flag string is a subset of `gimsuy` with no duplicates.
 * Caught at parse/push time so a typo like `flags: "ix"` is a config error,
 * not a runtime worker explosion.
 */
const REGEX_FLAGS = /^(?!.*(.).*\1)[gimsuy]*$/;

const RegexFieldSchema = z
  .object({
    pattern: z
      .string()
      .min(1)
      .refine(
        (p) => {
          try {
            new RegExp(p);
            return true;
          } catch {
            return false;
          }
        },
        { message: 'Invalid regex , pattern fails RegExp() compilation.' }
      )
      .describe('Regex source. Must contain at least one capturing group.'),
    flags: z
      .string()
      .regex(REGEX_FLAGS, 'flags must be a unique subset of "gimsuy"')
      .optional()
      .describe('Per-field regex flags (overrides the step-level `flags`). Subset of "gimsuy".'),
    max: z
      .union([z.literal(1), z.literal('all'), z.number().int().positive()])
      .default(1)
      .describe(
        'Max matches to keep. Default 1. Use "all" plus `select` to combine multiple hits.'
      ),
    select: z
      .enum(['first', 'last', 'min', 'max', 'all'])
      .optional()
      .describe(
        'When max is not 1: which match to surface. "first" (default), "last", "min", "max", or "all" , `all` returns the full array of matches AND a parallel array of evidence entries.'
      ),
    normalize: RegexNormalizerSchema.optional(),
    format: RegexFormatSchema.optional().describe(
      'Post-processing. iso_date accepts DD.MM.YYYY (1 group) or DD/MM/YYYY split across 3 groups to "YYYY-MM-DD".'
    ),
    exclude: z
      .array(z.string())
      .optional()
      .describe('Post-normalize values to skip (known wrong matches).'),
    default: z.string().optional().describe('Value when nothing matches.'),
    contextChars: z
      .number()
      .int()
      .nonnegative()
      .max(2000)
      .optional()
      .describe(
        'When > 0, evidence entries gain `contextBefore` and `contextAfter` snippets of N characters surrounding the match. Useful for UI/debug display.'
      ),
  })
  // `select: 'all'` is incompatible with `max: 1` , the loop would break after
  // the first match and silently emit a single-element array. Force `max` to
  // 'all' (or any explicit number ≥ 2) when `select === 'all'`.
  .refine((v) => !(v.select === 'all' && v.max === 1), {
    message:
      "select: 'all' requires max: 'all' or a number ≥ 2 (otherwise only the first match is collected).",
    path: ['max'],
  });

export const RegexExtractConfigSchema = z.object({
  input: z
    .union([z.string(), z.object({ pages: z.array(ParsedDocPageSchema).min(1) }).passthrough()])
    .describe(
      'Either raw text or a parsed-document object `{ pages: [{ pageIndex, text }] }`. Pages enable per-match `_evidence.pageIndex`.'
    ),
  fields: z.record(z.string(), RegexFieldSchema).describe('Named field to pattern mapping.'),
  flags: z
    .string()
    .regex(REGEX_FLAGS, 'flags must be a unique subset of "gimsuy"')
    .optional()
    .describe(
      'Default regex flags applied when a field omits its own `flags`. Subset of "gimsuy".'
    ),
  searchWindow: z
    .number()
    .int()
    .min(100)
    .optional()
    .describe('Only search the first N characters of input (perf). Omit for full search.'),
});

export const RegexExtractOutputSchema = z
  .record(z.string(), z.unknown())
  .describe(
    'Field name to extracted value (or default), plus `_evidence: { [field]: { pageIndex, matchOffset, raw } }` and `_unmatched: string[]`.'
  );

export type TextChunkerConfig = z.infer<typeof TextChunkerConfigSchema>;
export type TextChunkerOutput = z.infer<typeof TextChunkerOutputSchema>;
export type RegexExtractConfig = z.input<typeof RegexExtractConfigSchema>;
export type RegexExtractOutput = z.infer<typeof RegexExtractOutputSchema>;
