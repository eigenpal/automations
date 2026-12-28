/** The value types that step settings and outputs share. Hand-written; the generated registry uses them. */
import type { z } from 'zod';
import type { RawJsonSchema } from './engine.js';

/**
 * A file: a workflow input made with `file()`, a file a step produced, or `steps.<invoke>.files`. Structural:
 * any output with a `fileId` can be passed where a file is expected (spec B.5).
 */
export interface FileRef {
  readonly fileId: string;
  readonly filename?: string;
  readonly mimeType?: string;
  readonly size?: number;
}

declare const ENV_REF: unique symbol;
/**
 * What `env.NAME` is in the selector of a platform step: a reference that the worker fills in at the moment of
 * the request, not the value. Pass it on whole, or inside a template literal. To branch on a variable, read it
 * in a code step.
 */
export interface EnvRef<K extends string = string> {
  readonly [ENV_REF]: K;
}
/** A string setting of a platform step: text, or a variable reference. */
export type Text = string | EnvRef;

/**
 * A file of the project, imported: `import offerLetter from './offer-letter.docx'` gives this value (the build
 * replaces the module; `@eigenpal/automations/files` types the import). `path` is project-relative. Where it
 * is passed says what it is: a File template (`file.fillTemplate`), `instructions` of an AI step or an agent
 * (text the model always reads), or `files` of an agent (what it looks up when it needs it). A run reads the
 * file from its own build.
 */
export interface ProjectFile {
  readonly kind: 'file';
  readonly path: string;
}

/**
 * A skill of the project, imported by its `SKILL.md` (`import invoiceCheck from './invoice-check/SKILL.md'`):
 * the whole folder comes along. `path` is the folder, project-relative. An agent takes it in `files`
 * (`files: [invoiceCheck]`), with `.withFilesystem()`.
 */
export interface ProjectSkill {
  readonly kind: 'skill';
  readonly path: string;
}

/** A schema setting: a zod type, or a JSON Schema made with `jsonSchema<T>()`. */
// oxlint-disable-next-line typescript/no-explicit-any -- a JSON Schema of any value type
export type SchemaLike = z.ZodType | RawJsonSchema<any>;
/**
 * The type a schema setting describes. It reads zod's `_zod.output` (what `z.infer` reads) instead of testing
 * `S extends z.ZodType`, which compares every method of each new schema type with ZodType's.
 */
export type SchemaType<S> = 0 extends 1 & S
  ? // oxlint-disable-next-line typescript/no-explicit-any -- a schema of type any describes any value
    any
  : S extends { readonly _zod: { readonly output: infer O } }
    ? O
    : S extends RawJsonSchema<infer T>
      ? T
      : unknown;

/** One page of a parsed document. */
export interface ParsedPage {
  pageIndex: number;
  text: string;
  pageName?: string;
  layoutElements?: unknown[];
  words?: unknown[];
  lines?: unknown[];
  tables?: unknown[];
  width?: number;
  height?: number;
  unit?: string;
  confidence?: number;
  spreadsheet?: unknown;
  status: 'complete' | 'blank' | 'no_text' | 'unresolved';
  provenance: {
    source: 'native' | 'ocr' | 'vision';
    provider?: string;
    model?: string;
    /** Why the page was read this way. */
    reason:
      | 'usable_native_text'
      | 'native_empty'
      | 'native_suspect'
      | 'native_extraction_failed'
      | 'image_reading_required'
      | 'embedded_raster_content'
      | 'required_evidence_missing'
      | 'verified_blank';
  };
  /** Everything noted while the page was read, technical notes included. */
  warnings: string[];
  /** Those of `warnings` that say what may be missing or wrong in `text`. */
  textWarnings?: string[];
}
/** What `ai.parse` gives. */
export interface ParsedDocument {
  text: string;
  pages: ParsedPage[];
  document: {
    filename?: string;
    mimeType?: string;
    size?: number;
    pageCount?: number;
  };
  usage?: Record<string, unknown>;
  parserType?: string;
  model?: string;
  processingStrategy?: string;
  structured?: unknown;
  completeness: { status: 'complete' | 'partial'; unresolvedPageIndexes: number[] };
}
