// oxlint-disable typescript/no-explicit-any -- infer patterns over definitions need `any` in the positions they do not read
/**
 * Parsers and extractors: `createParser({...})` in a `parser.ts`, `createExtractor({...})` in an `extractor.ts`.
 * Each is a reusable definition that runs on its own (in Studio, over the API, in an evaluation) and inside a
 * workflow with `.parse()` and `.extract()`. Underneath it is a workflow of one or two platform steps, so runs,
 * retries, stored outputs and evaluators work as they do everywhere else.
 */
import { z } from 'zod';
import type { EvaluatorName } from '../definition.js';
import type { EvaluatorInput, WeightedPass } from '../evaluation.js';
import { checkSchema } from '../schema-check.js';
import type { Triggers } from '../triggers.js';
import { checkHead, finish } from './core.js';
import { isWorkflow, jsonSchemaOf, rawJsonSchema, toJsonSchema } from './engine.js';
import { DefinitionError } from './errors.js';
import type { Body, Head, Retry, StepNode } from './nodes.js';
import { STEP_REGISTRY, type StepInputs } from './registry.generated.js';
import { file, type Workflow } from './types.js';
import type { FileRef, ParsedDocument, SchemaLike, SchemaType } from './values.js';

// ------------------------------------------------------------------ outputs
/** A file as it was read: one entry per document, in reading order, archives expanded. */
export interface DocumentRef {
  /** `doc-1`, `doc-2`, ...: what a field's `source` names. */
  readonly id: string;
  readonly fileId?: string;
  readonly filename?: string;
  readonly mimeType?: string;
  readonly pageCount?: number;
  readonly sha256?: string;
  /** The page of the merged text this document starts on, counted from 1. */
  readonly firstPage?: number;
  /** The archive the document came out of, and its path in it. */
  readonly archive?: {
    readonly fileId?: string;
    readonly filename?: string;
    readonly path: string;
  };
}
/** Evidence the platform keeps beside a run. Pass it on as it is: its fields mean nothing outside the platform. */
export interface EvidenceRef {
  readonly artifactId: string;
  readonly sha256: string;
}
/** What a parser gives: the text and pages of all its files, in order, and the files themselves. */
export interface ParsedResult extends ParsedDocument {
  readonly documents: readonly DocumentRef[];
  /** The full reading (layout, word boxes), by reference. */
  readonly parsed?: EvidenceRef & { readonly textSha256?: string };
  readonly lineage?: EvidenceRef;
}
/** Where in the documents a value was read. */
export interface FieldSource {
  /** The `id` of an entry of `documents`. */
  readonly document: string;
  /** The page of that document, counted from 1. */
  readonly page?: number;
  /** [left, top, right, bottom] as fractions of the page, from its top left corner. */
  readonly bbox?: readonly [number, number, number, number];
  readonly quote?: string;
}
/** What is known about one value of `data`. */
export interface FieldEvidence {
  /** Absent when nothing reported one. */
  readonly confidence?: number | 'low' | 'medium' | 'high';
  readonly source?: readonly FieldSource[];
  readonly entity?: string;
  readonly needsReview?: boolean;
  readonly reason?: string;
  /** What a person did with the value. */
  readonly status?: 'confirmed' | 'corrected' | 'added';
  /** No value was found. */
  readonly missing?: boolean;
}
type Escaped<K extends string> = K extends `${infer A}~${infer B}`
  ? `${A}~0${Escaped<B>}`
  : K extends `${infer A}/${infer B}`
    ? `${A}~1${Escaped<B>}`
    : K;
/** The JSON pointers of the fields of T, three levels down: what an editor suggests for `fields['/...']`. */
export type FieldPointer<T, Depth extends 0[] = []> = 0 extends 1 & T
  ? never
  : Depth['length'] extends 3
    ? never
    : T extends readonly (infer E)[]
      ? `/${number}` | `/${number}${FieldPointer<E, [...Depth, 0]>}`
      : T extends object
        ? {
            [K in keyof T & string]-?:
              | `/${Escaped<K>}`
              | `/${Escaped<K>}${FieldPointer<NonNullable<T[K]>, [...Depth, 0]>}`;
          }[keyof T & string]
        : never;
/** The evidence of each value, by the value's RFC 6901 pointer in `data`: `fields['/lines/0/amount']`. */
export type Fields<T> = { readonly [P in FieldPointer<T>]?: FieldEvidence } & {
  readonly [pointer: string]: FieldEvidence | undefined;
};
/** What an extractor gives: the data its schema describes, and where each value came from. */
export interface Extraction<T = Record<string, unknown>> {
  readonly data: T;
  readonly fields: Fields<T>;
  readonly documents: readonly DocumentRef[];
  readonly lineage?: EvidenceRef;
}
/** What a run of a parser or an extractor is given. Files are read in the order they are listed. */
export interface DocumentInput {
  files: FileRef[];
}

// -------------------------------------------------------------- definitions
interface Definition<K extends 'parser' | 'extractor', O, P> extends Workflow<DocumentInput, O, P> {
  readonly documentKind: K;
}
/** D is what evaluators compare: an extractor's `data`, a parser's whole output. */
interface EvaluableDefinition<K extends 'parser' | 'extractor', O, P, D> extends Definition<
  K,
  O,
  P
> {
  /** Register a named score from 0 to 1. An extractor is scored on its `data`, a parser on its whole output. */
  defineEvaluator<const N extends string>(
    name: N & EvaluatorName<N>,
    evaluate: EvaluatorInput<D, DocumentInput>
  ): DefinitionEvaluators<K, O, P, D, Record<N, number>>;
}
interface DefinitionEvaluators<
  K extends 'parser' | 'extractor',
  O,
  P,
  D,
  S extends Record<string, number>,
> extends Definition<K, O, P> {
  /** Register a named score from 0 to 1. An extractor is scored on its `data`, a parser on its whole output. */
  defineEvaluator<const N extends string>(
    name: N & EvaluatorName<N> & (N extends keyof S ? never : N),
    evaluate: EvaluatorInput<D, DocumentInput>
  ): DefinitionEvaluators<K, O, P, D, S & Record<N, number>>;
  /** Finish with one decision over the scores: `weightedScore({ weights, threshold })`, or `(scores) => boolean`. */
  defineEvalPass<const W extends Record<string, number>>(
    pass:
      | ((scores: Readonly<S>) => boolean)
      | (WeightedPass<W> & {
          readonly weights: Partial<S> & Record<Exclude<keyof W, keyof S>, never>;
        })
  ): Definition<K, O, P>;
}
type ParserSteps = { parse: ParsedResult };
type ExtractorSteps<T> = ParserSteps & { extract: Extraction<T> };
/** A parser, made with `createParser()`. */
export type Parser = Definition<'parser', ParsedResult, ParserSteps>;
/** An extractor of T, made with `createExtractor()`. */
export type Extractor<T = any> = Definition<'extractor', Extraction<T>, ExtractorSteps<T>>;
export type EvaluableParser = EvaluableDefinition<
  'parser',
  ParsedResult,
  ParserSteps,
  ParsedResult
>;
export type EvaluableExtractor<T> = EvaluableDefinition<
  'extractor',
  Extraction<T>,
  ExtractorSteps<T>,
  T
>;

interface DefinitionOptions {
  /** What it is for, in a sentence or two. Studio lists it with the definition. */
  description?: string;
  /** How a run of its own starts. Left out: by a person in Studio and over the API. Ignored inside a workflow. */
  triggers?: Triggers<DocumentInput>;
  /** Whether a whole run that fails is tried again: `'automatic'`, `'never'` or `{ maxAttempts }`. Default: never. */
  retry?: Retry;
  /** The `retry` of its steps. */
  stepRetry?: Retry;
  /** The longest a run of its own may take, in milliseconds. */
  timeout?: number;
  /** The longest one of its steps may take, in milliseconds. */
  stepTimeout?: number;
  /** false switches it off without deleting its folder. Default true. */
  enabled?: boolean;
}
/** The settings of `ai.parse`, without the file: a run brings its files. */
export interface ParserOptions extends DefinitionOptions, Omit<StepInputs['ai.parse'], 'file'> {}
/** The settings of `ai.extract`, without the text: the parser brings it. */
export interface ExtractorOptions<S extends SchemaLike>
  extends DefinitionOptions, Omit<StepInputs['ai.extract'], 'text' | 'schema'> {
  /** The data to pull out: a zod object, or `jsonSchema<T>({ ... })`. Describe the fields: the model reads it. */
  schema: S;
  /** How the files are read: a parser made with `createParser()`, imported or written here. Default: `createParser()`. */
  parser?: Parser;
}

// ------------------------------------------------------------------ runtime
const HEAD = ['description', 'triggers', 'retry', 'stepRetry', 'timeout', 'stepTimeout', 'enabled'];
const settingsOf = (type: string, without: readonly string[]): string[] => {
  const entry = STEP_REGISTRY[type]!;
  return [...entry.required, ...entry.optional].filter((name) => !without.includes(name));
};
const PARSE_SETTINGS = settingsOf('ai.parse', ['file']);
const EXTRACT_SETTINGS = settingsOf('ai.extract', ['text']);

const object = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: 'object',
  properties,
  ...(required.length ? { required } : {}),
});
const list = (items: unknown) => ({ type: 'array', items });
const text = { type: 'string' };
const count = { type: 'integer' };
const evidenceRef = object({ artifactId: text, sha256: text }, ['artifactId', 'sha256']);
const documentRefs = list(
  object(
    {
      id: text,
      fileId: text,
      filename: text,
      mimeType: text,
      pageCount: count,
      sha256: text,
      firstPage: count,
    },
    ['id']
  )
);
const fieldEvidence = object({
  confidence: { anyOf: [{ type: 'number' }, { enum: ['low', 'medium', 'high'] }] },
  source: list(
    object(
      {
        document: text,
        page: count,
        bbox: { type: 'array', items: { type: 'number' }, minItems: 4, maxItems: 4 },
        quote: text,
      },
      ['document']
    )
  ),
  entity: text,
  needsReview: { type: 'boolean' },
  reason: text,
  status: { enum: ['confirmed', 'corrected', 'added'] },
  missing: { type: 'boolean' },
});
const PARSED_SCHEMA = object(
  {
    text,
    pages: list(object({ pageIndex: count, text })),
    documents: documentRefs,
    lineage: evidenceRef,
  },
  ['text', 'pages', 'documents']
);

/**
 * The customer's schema where the envelope holds it, at `properties.data`. A reference in it starts at the
 * root of the schema it is written in, so it moves along.
 */
function atData(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(atData);
  if (!schema || typeof schema !== 'object') return schema;
  return Object.fromEntries(
    Object.entries(schema).map(([key, value]) => [
      key,
      key === '$ref' && typeof value === 'string' && /^#(\/|$)/.test(value)
        ? `#/properties/data${value.slice(1)}`
        : atData(value),
    ])
  );
}
function extractionSchema(data: Record<string, unknown>): Record<string, unknown> {
  const { $schema: _dialect, $id: _id, ...own } = data;
  return object(
    {
      data: atData(own),
      fields: { type: 'object', additionalProperties: fieldEvidence },
      documents: documentRefs,
      lineage: evidenceRef,
    },
    ['data', 'fields', 'documents']
  );
}

// What a step gives is not held to the customer's schema: a model leaves out what it does not find, and the
// envelope says so. These only fill in what a test's mock leaves out.
const parsedOutput = z.looseObject({
  text: z.string(),
  pages: z.array(z.unknown()).default([]),
  documents: z.array(z.unknown()).default([]),
});
const extractionOutput = z.looseObject({
  data: z
    .unknown()
    .refine((data) => data !== undefined, 'Give the extracted data: { data: { ... } }'),
  fields: z.record(z.string(), z.unknown()).default({}),
  documents: z.array(z.unknown()).default([]),
});

const isDocument = (value: unknown, kind: 'parser' | 'extractor') =>
  isWorkflow(value) && value.head.document?.kind === kind;

/** The head options of a definition, checked as a workflow's are, and its step settings apart. */
function split(
  options: unknown,
  fn: string,
  settings: readonly string[],
  own: readonly string[] = []
): { head: Head; settings: Record<string, unknown> } {
  if (!options || typeof options !== 'object' || Array.isArray(options))
    throw new DefinitionError(`${fn}() takes an options object: ${fn}({ ... }).`);
  const given = options as Record<string, unknown>;
  for (const key of ['inputSchema', 'outputSchema'])
    if (given[key] !== undefined)
      throw new DefinitionError(
        `${fn}({ ${key} }) is not an option. The input is always { files }${key === 'outputSchema' ? `, and the output ${fn === 'createParser' ? 'the parsed document' : '{ data, fields, documents }: describe data in schema'}` : ''}.`
      );
  const head: Record<string, unknown> = {
    inputSchema: z.object({
      files: z
        .array(file())
        .min(1, 'Give at least one file')
        .describe('The files, in reading order'),
    }),
  };
  const step: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(given)) {
    if (value === undefined || own.includes(key)) continue;
    if (settings.includes(key)) step[key] = value;
    else if (HEAD.includes(key) || ['name', 'id', 'version', 'kind', 'evaluation'].includes(key))
      head[key] = value;
    else
      throw new DefinitionError(
        `${fn}({ ${key} }) is not an option. The options are ${[...own, ...settings, ...HEAD].join(', ')}.`
      );
  }
  const checked = checkHead(head, fn);
  const { email } = checked.triggers;
  // A document definition always takes { files }. Ordinary workflows can
  // accept the entire email envelope, whose file list is called attachments.
  if (email && email.inputMapping === undefined)
    checked.triggers.email = { ...email, inputMapping: { files: '/attachments' } };
  return { head: checked, settings: step };
}

const stepOf = (id: string, type: string, input: (ctx: any) => unknown, head: Head): StepNode => ({
  kind: 'step',
  id,
  type,
  input,
  documentOutput: true,
  // The step keeps its definition's limits when another definition runs it.
  ...(head.stepRetry !== undefined ? { retry: head.stepRetry } : {}),
  ...(head.stepTimeout !== undefined ? { timeout: head.stepTimeout } : {}),
});

/**
 * A parser: a `parser.ts` in a folder of its own default-exports it, and the folder's name is the parser's name.
 * It reads one or more files (archives are unpacked, office files converted) into one text with pages. Run it
 * alone, in a workflow (`.parse({ id, parser, files })`), or as the `parser` of an extractor. Written in another
 * file as a constant, it is private to the code that uses it.
 */
export function createParser(options: ParserOptions = {}): EvaluableParser {
  const { head, settings } = split(options, 'createParser', PARSE_SETTINGS);
  const complete: Head = {
    ...head,
    outputSchema: parsedOutput,
    rawOutput: rawJsonSchema(PARSED_SCHEMA),
    document: { kind: 'parser', settings: Object.freeze(settings) },
  };
  return finish(complete, {
    nodes: [parseStep(complete)],
    output: ((ctx: any) => ctx.steps.parse) as never,
  }) as never;
}
const parseStep = (parser: Head): StepNode =>
  stepOf(
    'parse',
    'ai.parse',
    ({ input }) => ({ ...parser.document!.settings, files: input.files }),
    parser
  );

/**
 * An extractor: an `extractor.ts` in a folder of its own default-exports it, and the folder's name is the
 * extractor's name. It reads its files with `parser`, pulls out what `schema` describes, and says where each value
 * came from: `{ data, fields, documents }`. Run it alone or in a workflow (`.extract({ id, extractor, files })`);
 * chain `.defineEvaluator(...)` to score its `data` against a dataset.
 */
export function createExtractor<S extends SchemaLike>(
  options: ExtractorOptions<S>
): EvaluableExtractor<SchemaType<S>> {
  const { head, settings } = split(options, 'createExtractor', EXTRACT_SETTINGS, ['parser']);
  if (settings.schema === undefined)
    throw new DefinitionError(
      'createExtractor({ schema }) is required: what to pull out, as a zod object or jsonSchema({ ... }).'
    );
  const { parser: zodSchema, raw } = checkSchema(settings.schema, 'createExtractor({ schema })');
  const dataSchema = raw ? jsonSchemaOf(raw) : toJsonSchema(zodSchema);
  const parser = options.parser ?? createParser();
  if (!isDocument(parser, 'parser'))
    throw new DefinitionError(
      'Pass a parser made with createParser() to createExtractor({ parser }). Import a parser or define one here.'
    );
  const common: Head = {
    ...head,
    outputSchema: extractionOutput,
    rawOutput: rawJsonSchema(extractionSchema(dataSchema)),
  };
  const extract = (document: (ctx: any) => unknown): StepNode =>
    stepOf(
      'extract',
      'ai.extract',
      (ctx) => ({ ...settings, schema: settings.schema, document: document(ctx) }),
      common
    );
  const output = ((ctx: any) => ctx.steps.extract) as never;
  const fromDocument: { kind: 'workflow'; head: Head; body: Body } = Object.freeze({
    kind: 'workflow' as const,
    head: {
      ...common,
      document: { kind: 'extractor' as const },
      inputSchema: z.object({ document: parsedOutput }),
    },
    body: { nodes: [extract((ctx) => ctx.input.document)], output },
  });
  return finish(
    { ...common, document: { kind: 'extractor', fromDocument } },
    {
      nodes: [
        parseStep((parser as unknown as { head: Head }).head),
        extract((ctx) => ctx.steps.parse),
      ],
      output,
    }
  ) as never;
}
