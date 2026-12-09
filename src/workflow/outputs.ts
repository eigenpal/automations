/**
 * What every step type gives (spec A.3), written by hand: an output may depend on the settings (X), for example
 * `ai.extract` gives what its `schema` describes and `ai.classify` types `label` as the union of its labels.
 * Every field is camelCase, and a step that produces a file gives it as `file`. What the platform keeps about a
 * step (an extraction's grounding, the pages an inspection rendered) is not part of the output: the review and
 * the run views read it from the step.
 */
import type { FileRef, ParsedDocument, SchemaType } from './values.js';

type LabelOf<L> = L extends string ? L : L extends { name: infer N extends string } ? N : string;
type Labels<X> = X extends { labels: readonly (infer L)[] } ? LabelOf<L> : string;
type Confidence = 'low' | 'medium' | 'high';
type Simplify<T> = { [K in keyof T]: T[K] } & {};
type DataOf<X> = X extends { data: infer D } ? D : unknown;
/**
 * A review's record with a schema: the schema's fields as the schema types them (the person may pick any
 * value it allows), and the fields of `data` the schema does not name kept as they were, so code that
 * read them before a schema was added still compiles.
 */
type Reviewed<D, T> = T extends readonly unknown[]
  ? T
  : D extends readonly unknown[]
    ? T
    : Simplify<Omit<D, keyof T> & T>;

/** Where the model saw a section or document start. */
export interface StartEvidence {
  /** The heading text, verbatim. */
  startHeadingText?: string | null;
  startPage?: number | null;
}
/** One page of a section or document: its text, and whether the model saw it or continuity filled it in. */
export interface SectionPage {
  pageIndex: number;
  text: string;
  pageName?: string;
  source: 'anchored' | 'inferred';
}
/** One section of `ai.split`. */
export interface SplitSection {
  name: string;
  /** [start, end], inclusive, 0-based page indices. */
  pageRange: [number, number];
  confidence: Confidence;
  notes: string;
  evidence?: StartEvidence;
  /** Set when the model saw where the section ends. */
  endEvidence?: { endPage: number; confidence: Confidence; notes: string };
  text: string;
  pages: SectionPage[];
  /** Pages the model saw directly. */
  pagesAnchored: number[];
  /** Pages filled in by continuity. */
  pagesInferred: number[];
}
/** One document `ai.segment` found. */
export interface Segment {
  index: number;
  /** A type of the taxonomy, or 'unknown'. */
  type: string;
  pageRange: [number, number];
  confidence: Confidence;
  notes: string;
  evidence?: StartEvidence;
  text: string;
  pages: SectionPage[];
  pagesAnchored: number[];
  pagesInferred: number[];
}
/** A file a step produced. */
export interface ProducedFile extends FileRef {
  readonly fileId: string;
  readonly filename: string;
  readonly mimeType: string;
  readonly size: number;
}

/** What every step type gives. X is its settings. */
export interface StepOutputs<X> {
  /** The record the person approved: typed by `schema` when there is one (the edits it allows), else as `data`. */
  review: X extends { schema: infer Sch }
    ? undefined extends Sch
      ? DataOf<X>
      : unknown extends SchemaType<Sch>
        ? DataOf<X>
        : Reviewed<DataOf<X>, SchemaType<Sch>>
    : DataOf<X>;
  wait: {
    /** Milliseconds really waited. */
    waited: number;
  };
  fail: never;
  'ai.parse': ParsedDocument;
  'ai.extract': X extends { schema: infer Sch }
    ? Simplify<SchemaType<Sch>>
    : Record<string, unknown>;
  'ai.classify': { label: Labels<X>; confidence: Confidence; reason: string };
  'ai.labelPages': {
    pages: { pageIndex: number; labels: Labels<X>[] }[];
    /** The 0-based pages of every label. Every label has a key. */
    byLabel: Record<Labels<X>, number[]>;
  };
  'ai.split': {
    splits: SplitSection[];
    sections: Record<
      X extends { sections: readonly { name: infer N extends string }[] } ? N : string,
      SplitSection
    >;
  };
  'ai.segment': {
    summary: {
      total: number;
      labelled: number;
      unlabelled: number;
      lowConfidence: number;
      byType: Record<string, number>;
      /** The documents a person should look at. */
      needsReview: {
        index: number;
        type: string;
        pageRange: [number, number];
        reason: 'unlabelled' | 'low_confidence';
        notes: string;
      }[];
    };
    documents: Segment[];
  };
  'ai.inspect': X extends { schema: infer Sch }
    ? Simplify<SchemaType<Sch>>
    : Record<string, unknown>;
  'ai.searchFiles': {
    answer: string;
    citations: { path: string; excerpt?: string }[];
    filesInspected: string[];
  };
  'ai.describeFigures': {
    figures: {
      id: string;
      page: number;
      bboxNorm: [number, number, number, number];
      areaFrac: number;
      caption: string;
      cropJpegBase64?: string;
    }[];
  };
  'file.fillTemplate': { file: ProducedFile };
  'file.embedText': { file: ProducedFile; pageCount: number; wordCount: number; text: string };
  'file.crop': {
    regions: {
      id: string;
      pageIndex: number;
      bbox: [number, number, number, number];
      width: number;
      height: number;
      /** The JPEG crop. */
      file: ProducedFile;
    }[];
    /** Regions that were not cropped (invalid box or missing page). */
    skipped?: number;
  };
  'file.readSheet': {
    rows: Record<string, unknown>[];
    cellMetadata?: unknown;
    sheet?: { index: number; name: string } & Record<string, unknown>;
    diagnostics?: unknown;
    /** The CSV, when outputCsv is on. */
    file?: ProducedFile;
  };
  'file.writeSheet': {
    file: ProducedFile;
    sheetCount: number;
    sheets: { name: string; rowCount: number }[];
  };
  'file.listArchive': {
    entries: { path: string; compressedSize: number; uncompressedSize: number }[];
    total: number;
  };
  'file.extractArchive': {
    file: ProducedFile;
    /** The path of the file inside the archive. */
    path: string;
  };
  'file.merge': {
    file: ProducedFile;
    pageCount: number;
    sources: {
      filename: string;
      mimeType: string;
      pageCount: number;
      pageRange: [number, number];
    }[];
  };
  'http.request': {
    status: number;
    statusText: string;
    headers: Record<string, string>;
    /** Parsed JSON, or text. */
    body: unknown;
    responseCharset: string;
  };
  'email.send': {
    serverId: string;
    /** Null when delivery was skipped (evaluation runs). */
    messageId: string | null;
    to: string[];
    cc: string[];
    bcc: string[];
    attachmentCount: number;
    totalBytes: number;
  };
  'web.read': {
    markdown: string;
    title: string | null;
    excerpt: string | null;
    byline: string | null;
    siteName: string | null;
    length: number;
    url: string;
  };
}
