/**
 * The tree a workflow chain builds: plain objects that hold the author's callbacks. The engine walks this tree;
 * nothing is compiled or serialised. Untyped on purpose: `types.ts` is the typed front end.
 */
import type { z } from 'zod';
import type { NormalizedTriggers } from '../triggers.js';
import type { RawJsonSchema } from './engine.js';

export type Fn = (...args: never[]) => unknown;

/** How often a step, or a whole run, may be tried. Left out on a step: once, or the workflow's `stepRetry` for a step type that is safe to replay. */
export type Retry = 'automatic' | 'never' | { readonly maxAttempts: number };

export interface Body {
  nodes: Node[];
  /** `.output(pick)` at the end of a workflow, a loop body or a lane. Without it the value is the last step's output. */
  output?: Fn;
  description?: string;
}
export interface CaseNode {
  id: string;
  when: Fn;
  body: Body;
  description?: string;
}
export interface CustomStep {
  kind: 'step_type';
  name: string;
  inputSchema: z.ZodType;
  outputSchema?: z.ZodType;
  env?: readonly string[];
  retry?: Retry;
  timeout?: number;
  execute: Fn;
}
export interface StepNode {
  kind: 'step';
  id: string;
  /** 'code' for code and createStep steps, 'fail', or a platform type. */
  type: string;
  custom?: CustomStep;
  input?: unknown;
  execute?: Fn;
  /** A step of a document definition: the host answers with the document envelope (`StepCall.documentOutput`). */
  documentOutput?: true;
  retry?: Retry;
  timeout?: number;
  env?: readonly string[];
  description?: string;
}
export interface BranchNode {
  kind: 'branch';
  id: string;
  sugar?: 'if';
  cases: CaseNode[];
  otherwise?: Body;
  description?: string;
}
export interface ForEachNode {
  kind: 'forEach';
  id: string;
  items: unknown;
  concurrency: number;
  /** The body as described at load time (its item is a placeholder). */
  shape: Body;
  /** The body for one element, built when the loop reaches it. */
  build: (item: unknown, index: number) => Body;
  description?: string;
}
export interface ParallelNode {
  kind: 'parallel';
  id: string;
  lanes: Record<string, Body>;
  description?: string;
}
/** Run another workflow or an agent. */
export interface InvokeNode {
  kind: 'invoke';
  id: string;
  /** An imported workflow, a workflow name, or a function that picks one at run time. */
  workflow?: unknown;
  /** An imported agent, or its name. */
  agent?: unknown;
  /** The release a workflow or agent named by name is pinned to; both `'billing@^2'` and `version: '^2'` land here. */
  version?: string;
  mode?: 'inline' | 'child';
  wait?: boolean;
  timeout?: number;
  tags?: unknown;
  maxTurns?: number;
  input?: unknown;
  /**
   * `.parse` and `.extract`: what `workflow` must be, and what the step hands it. The step's value is the
   * definition's output itself, without the `{ output, files }` an `.invoke` gives.
   */
  document?: { kind: DocumentKind; from: 'files' | 'document' };
  description?: string;
}
export type Node = StepNode | BranchNode | ForEachNode | ParallelNode | InvokeNode;

export type DocumentKind = 'parser' | 'extractor';
/** What makes a workflow a parser or an extractor. Inside it is a workflow like any other. */
export interface DocumentHead {
  kind: DocumentKind;
  /** A parser: its `ai.parse` settings, for the extractors that reuse it. */
  settings?: Readonly<Record<string, unknown>>;
  /** An extractor: how it runs on a document that is already parsed. */
  fromDocument?: { kind: 'workflow'; head: Head; body: Body };
}

/** The options of `createWorkflow({...})` the engine needs. */
export interface Head {
  document?: DocumentHead;
  description?: string;
  /** What parses the input: the zod object, or the zod type a hand-written JSON Schema makes. */
  inputSchema: z.ZodType;
  outputSchema?: z.ZodType;
  /** The input and output as written, when a hand-written JSON Schema: the manifest holds it as it is. */
  rawInput?: RawJsonSchema;
  rawOutput?: RawJsonSchema;
  triggers: NormalizedTriggers;
  /** Whether a whole run that fails is tried again; the host enforces it. */
  retry?: Retry;
  /** The default of every step that declares no `retry`, for a step type that is safe to replay. */
  stepRetry?: Retry;
  /** The whole run's limit; the host enforces it. */
  timeout?: number;
  /** The default of every step that declares no timeout. */
  stepTimeout?: number;
  model?: string;
  enabled?: boolean;
}
