import type { z } from 'zod';
import type { CompiledTool, ToolDefinition } from './capabilities.js';
import type {
  AgentEvaluation,
  CompiledEvaluation,
  DeepReadonly,
  EvaluatorInput,
  WeightedPass,
} from './evaluation.js';
import type { ResourceDefinition } from './resources.js';
import type { ProjectFile, ProjectSkill } from './workflow/values.js';

/** Raw JSON Schema preserves complete contracts and platform-specific annotations. */
export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };
export type JsonSchema = { [key: string]: JsonValue };
export type DefinitionSchema = z.ZodType | JsonSchema;
export type InferSchema<S> = [S] extends [never]
  ? unknown
  : S extends z.ZodType
    ? z.output<S>
    : unknown;

/** Shared envelope; future worker definitions can use this without changing agents. */
export interface AutomationDefinition<K extends string, I, O> {
  readonly kind: K;
  readonly inputSchema?: I;
  readonly outputSchema?: O;
}

export interface AgentEmailAlias {
  address: string;
  /** Omitted leaves platform ownership unchanged; [] explicitly denies all senders. */
  allowlist?: string[];
  replyConfig?: { [key: string]: JsonValue };
  requireSenderAuth?: boolean;
  enabled?: boolean;
}

/** Additive sandbox capability. Paths are relative; package versions must be exact. */
export interface FilesystemOptions {
  /** Omit for the agent folder; use a repo-relative path to override, or null for no checkout. Paths use ASCII letters, digits, _, ., - and / only; no traversal. */
  cwd?: string | null;
  /** UTF-8 seed files relative to cwd. Existing differing files are never overwritten. */
  files?: Record<string, string>;
  /** Extra sandbox dependencies, combined with repository package manifests. */
  packages?: { python?: Record<string, string>; npm?: Record<string, string> };
  /** The variables the agent's shell reads, as on a workflow step: `env: ['ERP_TOKEN']`. Only these reach the sandbox, as environment variables. */
  env?: string[];
}

export interface AgentConfig {
  /** What people see. The agent's name in the project is its folder's name (`sales/triage/agent.ts` is `triage`). */
  title: string;
  description?: string;
  model?: string;
  /** The instructions as text: `createAgent`'s `instructions` when they are text only (see {@link Instructions}). */
  instructions?: string;
  filesystem?: boolean;
  /** Normalized sandbox capability; author with .withFilesystem(). */
  workspace?: FilesystemOptions;
  /** At most this many model requests, retries included. Platform ceiling: 128. */
  maxTurns?: number;
  /** Milliseconds of active execution, preparation included, time parked for a person excluded. Ceiling: 20 minutes. */
  timeout?: number;
  /** At most this many model credits; one credit is one cent. Ceiling: 10,000. */
  maxCredits?: number;
  triggers?: {
    api?: boolean;
    email?: { enabled?: boolean; aliases?: (string | AgentEmailAlias)[] };
  };
}

/**
 * What the model always reads: text, an imported text file of the project (`import style from './style.md'`),
 * or a list of both, joined in the order written: `instructions: ['You review invoices.', style]`. Markdown,
 * text or CSV files; at most 200,000 characters in all. The same setting as an AI step's `instructions`.
 */
export type Instructions = string | ProjectFile | readonly (string | ProjectFile)[];

export interface AgentOptions<I = DefinitionSchema, O = DefinitionSchema> extends Omit<
  AgentConfig,
  'filesystem' | 'workspace' | 'instructions'
> {
  /**
   * What the model always reads: text, an imported text file, or a list of both, joined in the order written
   * (`instructions: ['You review invoices.', style]`). Markdown, text or CSV files; at most 200,000 characters
   * in all. Left out, the agent's `AGENT.md` is its instructions.
   */
  instructions?: Instructions;
  /** Zod 4 or raw JSON object schema for run input. Zod infers types; raw schemas infer unknown. No transforms or defaults. */
  inputSchema?: I;
  /** Zod 4 or raw JSON object schema for the final answer. Zod infers evaluator/selector arguments; raw schemas infer unknown. */
  outputSchema?: O;
  /**
   * What the agent looks up when it needs it: imported files of the project, each seen by its project path
   * (`import policy from './policy.pdf'`; `files: [policy, offerLetter, invoiceCheck]`). The type decides what
   * the agent can do with a file: Markdown, text, CSV and PDF it reads and searches; Word and Excel it reads,
   * inspects and fills (`template_inspect`, `template_fill`); a skill (an imported `SKILL.md`) brings its folder
   * and needs `.withFilesystem()`. At most 128 files in all.
   */
  files?: readonly (ProjectFile | ProjectSkill)[];
  /** Model-facing names mapped to createTool definitions. Up to 16; built-in names such as read, bash and resource_read are reserved. */
  tools?: Record<string, ToolDefinition<never, unknown>>;
}

export interface AgentCore<
  I = DefinitionSchema | undefined,
  O = DefinitionSchema | undefined,
> extends AutomationDefinition<'agent', I, O> {
  /** Opt into a sandbox without changing schemas, tools, evaluators or the pass rule. Returns a new definition at the same authoring stage; replaces previous filesystem settings. */
  withFilesystem(options?: FilesystemOptions): this;
  readonly config: DeepReadonly<AgentConfig>;
  /** The instructions, when they import a file: `compileAgent` joins them into the manifest's `instructions`. */
  readonly instructions?: readonly (string | ProjectFile)[];
  readonly files?: readonly (ProjectFile | ProjectSkill)[];
  readonly tools?: Readonly<Record<string, ToolDefinition<never, unknown>>>;
  readonly evaluation?: AgentEvaluation<InferSchema<O>, never>;
}
type IsUnion<T, Whole = T> = T extends Whole ? ([Whole] extends [T] ? false : true) : never;
/** A literal, single evaluator name (not `string`, not a union). */
export type EvaluatorName<N extends string> = string extends N
  ? never
  : true extends IsUnion<N>
    ? never
    : N;
export interface AgentDefinition<
  I = DefinitionSchema | undefined,
  O = DefinitionSchema | undefined,
> extends AgentCore<I, O> {
  /** Register a named score from 0 to 1. Output types flow into the callback/selector; filesystem capability remains composable. */
  defineEvaluator<const N extends string>(
    name: N & EvaluatorName<N>,
    evaluate: EvaluatorInput<InferSchema<O>, InferSchema<I>>
  ): AgentEvaluators<I, O, Record<N, number>>;
}
/** Evaluation registration preserves filesystem composition; pass closes evaluation registration. */
export interface AgentEvaluators<I, O, S extends Record<string, number>> extends AgentCore<I, O> {
  /** Register a named score from 0 to 1. Output types flow into the callback/selector; filesystem capability remains composable. */
  defineEvaluator<const N extends string>(
    name: N & EvaluatorName<N> & (N extends keyof S ? never : N),
    evaluate: EvaluatorInput<InferSchema<O>, InferSchema<I>>
  ): AgentEvaluators<I, O, S & Record<N, number>>;
  /**
   * Finish evaluation registration with one decision: `weightedScore({ weights, threshold })`, or a callback
   * `(scores) => boolean`. `scores` maps each evaluator's name (as passed to `.defineEvaluator`) to the score it
   * gave this run, a number from 0 to 1, for example `({ fields, judge }) => fields === 1 && judge >= 0.7`.
   * Return true when the run passes.
   * Filesystem capability can still be extended.
   */
  defineEvalPass<const W extends Record<string, number>>(
    pass:
      | ((scores: Readonly<S>) => boolean)
      | (WeightedPass<W> & {
          readonly weights: Partial<S> & Record<Exclude<keyof W, keyof S>, never>;
        })
  ): AgentCore<I, O>;
}

export type InferInput<T extends AutomationDefinition<string, unknown, unknown>> = InferSchema<
  NonNullable<T['inputSchema']>
>;
export type InferOutput<T extends AutomationDefinition<string, unknown, unknown>> = InferSchema<
  NonNullable<T['outputSchema']>
>;

/** Versioned data, separate from source syntax and from any execution engine. */
export interface CompiledDefinition<K extends string> {
  schemaVersion: 1;
  kind: K;
  inputSchema?: JsonSchema;
  outputSchema?: JsonSchema;
}

export interface CompiledAgent extends CompiledDefinition<'agent'> {
  /**
   * The stored manifest, in the shape stored agent versions have: the title as `name`, the limits as the
   * `guards` list the worker enforces, and `id`, the agent's name, which the project build sets from the
   * folder.
   */
  manifest: Omit<AgentConfig, 'title' | 'maxTurns' | 'timeout' | 'maxCredits'> & {
    name: string;
    schemaVersion: 1;
    filesystem: boolean;
    id?: string;
    guards?: { kind: 'turns' | 'timeMs' | 'credits'; value: number }[];
  };
  resources?: Record<string, ResourceDefinition>;
  tools?: Record<string, CompiledTool>;
  evaluation?: CompiledEvaluation;
}
