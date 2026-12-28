// oxlint-disable typescript/no-explicit-any -- generic constraints and infer patterns over Flow/Workflow need `any` in the positions they do not read
/**
 * The typed front end: `createWorkflow({...}).step().if().branch({ cases }).forEach().parallel({ lanes }).invoke()
 * .output()`. Selectors, conditions and code steps are ordinary functions over real values, so there are no
 * reference types and no condition helpers. The runtime is core.ts and engine.ts.
 */
import { z } from 'zod';
import type { AutomationDefinition, EvaluatorName } from '../definition.js';
import type { EvaluatorInput, WeightedPass } from '../evaluation.js';
import type { TriggerInput, Triggers } from '../triggers.js';
import { checkHead, start, stepType, type Manifest } from './core.js';
import type { Extraction, Extractor, ParsedResult, Parser } from './documents.js';
import { rawJsonSchema, type RawJsonSchema, type RunOptions, type RunResult } from './engine.js';
import type { Retry } from './nodes.js';
import type { StepOutputs } from './outputs.js';
import type { StepInputs } from './registry.generated.js';
import type { EnvRef, FileRef, SchemaLike, SchemaType } from './values.js';

export type { Retry } from './nodes.js';

// ------------------------------------------------------------------ files
const FILE_META = 'x-eigenpal-type';
export interface FileOptions {
  description?: string;
  /** A single-tenant external file source, for example 'gpfs'. */
  source?: string;
  /** The accepted MIME type, for example 'application/pdf'. */
  mimeType?: string;
}
const isFileRef = (v: unknown): v is FileRef =>
  !!v && typeof v === 'object' && typeof (v as { fileId?: unknown }).fileId === 'string';
const NOT_A_FILE =
  'Expected a file, not its path or its text: send the file itself, or { "$fileId": "file_..." } of an uploaded one (in the SDKs: { path: "./a.pdf" } in TypeScript, Path("a.pdf") in Python, "$file" in the CLI)';
/** A file input: `file()`, `file({ description })`, `z.array(file())`, `file().optional()`. */
export function file(options: FileOptions = {}): z.ZodType<FileRef, FileRef> {
  return z.custom<FileRef>(isFileRef, { message: NOT_A_FILE }).meta({
    [FILE_META]: 'file',
    ...(options.description ? { description: options.description } : {}),
    ...(options.source ? { 'x-eigenpal-source': options.source } : {}),
    ...(options.mimeType ? { contentMediaType: options.mimeType } : {}),
  });
}
/**
 * True for a schema made with `file()` (or the plain custom type it wraps). It has no JSON Schema of its own:
 * it compiles to its metadata, `{ 'x-eigenpal-type': 'file', ... }`.
 */
export function isFileSchema(schema: unknown): boolean {
  if (!(schema instanceof z.ZodType)) return false;
  const def = schema._zod.def as { type: string; fn?: unknown };
  return def.type === 'custom' && def.fn === isFileRef;
}
/** True for a compiled JSON Schema node that is a file. */
export function isFileJsonSchema(schema: unknown): boolean {
  return (
    !!schema &&
    typeof schema === 'object' &&
    (schema as Record<string, unknown>)[FILE_META] === 'file'
  );
}
/** A JSON Schema given by hand where a schema is expected, typed as T: `schema: jsonSchema<Invoice>({...})`. */
export function jsonSchema<T = Record<string, unknown>>(
  schema: Record<string, unknown>
): RawJsonSchema<T> {
  return rawJsonSchema<T>(schema);
}

// ------------------------------------------------------------- shared shapes
export type BuiltIn = keyof StepInputs;
export type Simplify<T> = { [K in keyof T]: T[K] } & {};
type Rec<Id extends string, O> = { [K in Id]: O };
type NewId<Id extends string, Taken> = Id extends keyof Taken
  ? `Step id "${Id}" is already used in this workflow`
  : Id;
type Optional<T> = { [K in keyof T]: T[K] | undefined };
/** Stored-output keys for steps inside a loop: `loop[2].step` for one element, or the bare `step` for all of them. */
type InLoop<Id extends string, P> = {
  [K in keyof P & string as `${Id}[${number}].${K}`]: P[K];
} & P;

/** What a selector or a condition is given: real values. `env` holds references, for the variables the step lists. */
export interface Context<I, S, E extends string = never> {
  /** The workflow input. */
  readonly input: I;
  /** The output of every step that ran before this one. */
  readonly steps: Simplify<S>;
  /** In a platform step: a reference per variable listed in `env`, filled in by the worker. Pass it on whole or in a template literal. */
  readonly env: { readonly [K in E]: EnvRef<K> };
  readonly runId: string;
}
/** What a step's code is also given. */
export interface StepRun<E extends string = never> {
  readonly runId: string;
  /** The step's place in the run: `book`, or `lines[2].classify` inside a loop. */
  readonly path: string;
  /** 1 on the first try. */
  readonly attempt: number;
  /** The same on every attempt of this step in this run, different for each loop element. */
  readonly idempotencyKey: string;
  /** The real values of the variables the step listed in `env`. */
  readonly env: { readonly [K in E]: string };
  /** Fires when the step times out or the run is cancelled. */
  readonly signal: AbortSignal;
}
export interface Executing<I, S, E extends string> extends Omit<Context<I, S>, 'env'>, StepRun<E> {}

/** A step type of your own, made with createStep(). */
export interface StepType<In, O> {
  readonly kind: 'step_type';
  readonly name: string;
  readonly __io?: [In, O];
}
/** A value, or a function that picks it from the workflow input and earlier steps. */
type Value<I, S, T, E extends string = never> = T | ((ctx: Context<I, S, E>) => T);
/**
 * The same, where the type of the value is known beforehand (the input of an invoked workflow or of a step made
 * with createStep). Here the value arm does not take a function: without that, `() => ({ nam: 'x' })` would pass
 * as a value of type `{ name: string }`, because every function has a `name`.
 */
type Given<I, S, T> = NotAFunction<T> | ((ctx: Context<I, S>) => T);
type NotAFunction<T> = T extends object ? T & { readonly apply?: never } : T;

export interface NotASetting<K> {
  readonly 'is not a setting of this step type': K;
}
/**
 * The settings checked against one step type's shape: required ones present, none it does not have. It
 * distributes over the shape, so when `type` is a union of step types the settings must fit one of them
 * exactly, never a mix of settings from several.
 */
type Checked<T, X> = OneOf<X, StepInputs[T & BuiltIn]>;
type OneOf<X, Shape> = Shape extends unknown ? Exact<X, Shape> : never;
/** Named so error messages print `Exact<...>` instead of the expanded intersection. */
type Exact<X, Shape> = X & Shape & { [K in Exclude<keyof X, keyof Shape>]: NotASetting<K> };

type Kind = BuiltIn | 'code' | StepType<any, any>;
/** What every step and block accepts. */
interface Common {
  /**
   * One plain sentence on what this step does and why, for the people who read the workflow in Studio and the
   * run view (its card and its run row show it). Say the purpose, not the mechanics: "Group the front page into
   * themes so the digest reads by topic", not "Call ai.extract". Give every step and block one.
   */
  description?: string;
}
interface StepCommon extends Common {
  /** Milliseconds. Left out: the workflow's timeout. */
  timeout?: number;
  /** Left out: once, or the workflow's retry when the step type is safe to replay (web.read, email.send, http.request GET/HEAD). A code step runs once unless it declares retry. */
  retry?: Retry;
}
/** The settings of a step type with every field optional: the contextual type while a step is written. */
type Loose<T> = T extends readonly unknown[]
  ? { readonly [K in keyof T]: Loose<T[K]> }
  : T extends
        ((...args: never[]) => unknown) | z.ZodType | RawJsonSchema<any> | EnvRef | Date | FileRef
    ? T
    : T extends object
      ? { [K in keyof T]?: Loose<T[K]> }
      : T;
/**
 * The contextual type of a platform step's input. `[T]` again: while `type` is not inferred yet T is every kind,
 * and a distributive form would build the loose settings of every built-in step type at every step.
 */
type Settings<T> = [T] extends [BuiltIn] ? Loose<StepInputs[T]> : unknown;
/** The settings a step's input gives: the value, or what the function returns. */
type SettingsOf<F> = F extends (ctx: any) => infer R ? R : F;
/** The input checked against the step type: required settings present, no setting the type does not have. */
type Validated<I, S, T, F, E extends string> = F extends (ctx: any) => infer R
  ? (ctx: Context<I, S, E>) => Checked<T, R>
  : Checked<T, F>;
/**
 * What a step takes besides id and type. `[T]` keeps the check from distributing: while TypeScript is still
 * inferring `type`, T stands for its whole constraint, and a bare `T extends ...` would build the full input
 * validation of every built-in step type, at every step; test/type-cost.test.ts holds the budget. When `type` is
 * a union of built-in step types, Checked asks for the settings of exactly one of them (test/mistakes.ts, case
 * 42), and `env` is refused if 'fail' is one of them. A union that mixes 'code' or a custom step type with
 * built-in ones is refused: one step cannot be both, so write two steps behind an `if`. A `type` of `any` (a
 * workflow built from data) takes any of the forms, as it did before; `never` takes none.
 */
type Body<I, S, T, X, F, E extends string> = 0 extends 1 & T
  ? { env?: readonly E[]; input?: any; execute?: (ctx: Executing<I, S, E>) => X }
  : [T] extends [never]
    ? never
    : [T] extends ['code']
      ? {
          /** The variables this step reads; their real values are in `env`. */
          env?: readonly E[];
          /** Your TypeScript. It runs in the sandbox on real values. What it returns is the step's output. */
          execute: (ctx: Executing<I, S, E>) => X;
        }
      : [T] extends [StepType<infer In, any>]
        ? { /** What the step is given. */ input: Given<I, S, In> }
        : {
            /** The variables this step's settings refer to, as `env.NAME`. The worker fills them in. */
            env?: 'fail' extends T ? never : readonly E[];
            /** What the step is given: a value, or a function of the workflow input and earlier steps. */
            input: F;
          } & { input: NoInfer<Validated<I, S, T, F, E>> };
type Output<T, X, F> = T extends 'code'
  ? Awaited<X>
  : T extends StepType<any, infer O>
    ? O
    : StepOutputs<SettingsOf<F>>[T & BuiltIn];

// ------------------------------------------------------------ invoke
type AnyWorkflow = Workflow<any, any, any, any>;
type AnyAgent = AutomationDefinition<'agent', unknown, unknown>;
/**
 * The workflows of this project by name. `eigenpal check --fix` writes `eigenpal-env.d.ts`, which adds one line per
 * workflow folder, so that `workflow: 'vendor-check'` is as typed as an import.
 */
// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface Workflows {}
/** The agents of this project by name, written by `eigenpal check --fix` like `Workflows`. */
// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface Agents {}
/** The parsers of this project by name, written by `eigenpal check --fix` like `Workflows`. */
// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface Parsers {}
/** The extractors of this project by name, written by `eigenpal check --fix` like `Workflows`. */
// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface Extractors {}
/** A workflow whose shape is not known here: another project, or a name made at run time. */
type Unknown = Workflow<Record<string, unknown>, Record<string, unknown>, {}>;
/** The name of a target written with its pin: 'billing@^2' is 'billing'. */
type Named<T> = T extends `${infer N}@${string}` ? N : T;
type Resolve<T> = T extends AnyWorkflow
  ? T
  : Named<T> extends keyof Workflows
    ? Workflows[Named<T> & keyof Workflows]
    : Unknown;
/** Whether a call names a release: 'other-project/billing@^2', or a version beside the target. */
type Pinned<T, V> = [V] extends [undefined]
  ? T extends `${string}@${string}`
    ? true
    : false
  : true;
/** What TypeScript shows on a pin of a workflow of this project. */
type SameProjectPin =
  "A workflow of this project always runs this commit's version: remove the @version. Only a workflow of another project ('other-project/billing@^2') can be pinned.";
type SameProjectAgentPin =
  "An agent of this project always runs this commit's version: remove the @version.";
/** What TypeScript shows on `version` where none is allowed (the string is never a real version). */
type NoVersion =
  "A workflow or agent of this project always runs this commit's version: remove version. Only a workflow of another project ('other-project/billing') can be pinned.";
/** A pin written in the target of a workflow of this project ('billing@^2') is a mistake; an id ('wf_...@^2') names any project's. */
type PinCheck<T> = T extends `${infer N}@${string}`
  ? N extends `${string}/${string}` | `wf_${string}`
    ? unknown
    : SameProjectPin
  : unknown;
/** The input the target takes. When code picks one of several, the input has to fit all of them. */
type InputOf<T> = (
  Resolve<T> extends Workflow<infer CI, any, any, any> ? (x: CI) => void : never
) extends (x: infer In) => void
  ? In
  : never;
type OutputOf<T> = Resolve<T> extends Workflow<any, infer O, any, any> ? O : never;
/** What an invoke step gives: the target's output, and the files its run produced. */
export interface Invoked<O> {
  output: O;
  files: FileRef[];
}
/** What `wait: false` gives: the child run was started and nobody waits for it. */
export interface Started {
  runId: string;
  state: 'queued';
}
type AgentName<A> = A extends `${infer S}@${string}` ? S : A;
type ResolveAgent<A> = A extends AnyAgent
  ? A
  : AgentName<A> extends keyof Agents
    ? Agents[AgentName<A>]
    : undefined;
type SchemaOf<A, K extends 'inputSchema' | 'outputSchema'> = A extends {
  readonly [P in K]?: infer Sch;
}
  ? NonNullable<Sch> extends z.ZodType
    ? NonNullable<Sch>
    : undefined
  : undefined;
type AgentInput<A> =
  SchemaOf<ResolveAgent<A>, 'inputSchema'> extends z.ZodType
    ? z.input<SchemaOf<ResolveAgent<A>, 'inputSchema'> & z.ZodType>
    : Record<string, unknown> | string;
type AgentOutput<A> =
  ResolveAgent<A> extends undefined
    ? Record<string, unknown>
    : SchemaOf<ResolveAgent<A>, 'outputSchema'> extends z.ZodType
      ? z.output<SchemaOf<ResolveAgent<A>, 'outputSchema'> & z.ZodType>
      : { text: string };

type WorkflowTarget = AnyWorkflow | (keyof Workflows & string) | (string & {});
type AgentTarget = AnyAgent | (keyof Agents & string) | (string & {});
type ChildOptions<I, S, M, W> = {
  /** `child` starts a separate run, linked to this one. */
  mode: M;
  /** false: start the child and go on without its output. Default true. */
  wait?: W;
  /** Milliseconds the child may run, counted from when it starts running (time queued for capacity does not count). Default 300000. When it passes, the child is cancelled and the step fails. A child that waits for a person does not time out. */
  timeout?: number;
  /** Tags for the child run. They are not inherited. */
  tags?: Value<I, S, string | readonly string[]>;
};
/**
 * A pinned workflow runs the release it names as a child run, so it takes the child-run settings without
 * `mode: 'child'`, and `mode: 'inline'` is a mistake.
 */
type PinnedOptions<I, S, W> = {
  /** A pinned workflow always runs as a child run. */
  mode?: 'child';
  /** false: start the child and go on without its output. Default true. */
  wait?: W;
  /** Milliseconds the child may run, counted from when it starts running. Default 300000. */
  timeout?: number;
  /** Tags for the child run. They are not inherited. */
  tags?: Value<I, S, string | readonly string[]>;
};
/**
 * The release a workflow of another project is pinned to: an exact version ('2.1.0'), a range ('2', '^2',
 * '~2.1', '>=1 <3'), a commit sha or 'live'. The newest release that matches runs, picked when the child run starts. A
 * workflow of this project takes none: the project is built and versioned as a whole, so it always runs this
 * commit's code.
 */
type VersionOption<T, V> = T extends `${string}/${string}` | `wf_${string}`
  ? T extends `${string}@${string}`
    ? { version?: never }
    : { version?: V }
  : { version?: NoVersion };
/** What TypeScript shows on an unpinned workflow of another project run inline. */
type AnotherProjectInline =
  "A workflow of another project is not part of this run's code: pin a release ('other-project/billing@^2') or add mode: 'child'.";
/** A workflow of another project, unpinned, has to say `mode: 'child'`. */
type UnpinnedOptions<T, M> = T extends `${string}/${string}` | `wf_${string}`
  ? Omit<InlineOptions<M>, 'mode'> & { mode: AnotherProjectInline }
  : InlineOptions<M>;
type InlineOptions<M> = {
  /** `inline` (the default) runs the target's steps inside this run. `child` starts a separate run. */
  mode?: M;
  /** Only for mode: 'child'. */
  wait?: never;
  /** Only for mode: 'child'. */
  timeout?: never;
  /** Only for mode: 'child'. */
  tags?: never;
};
/**
 * What `.invoke` takes (spec B.4). One signature: whether the definition has `agent` decides the shape, so a
 * mistake is reported on the property that is wrong, not as "no overload matches".
 */
type InvokeDef<I, S, T, A, M, W, V> = [A] extends [undefined]
  ? {
      /** An imported workflow, a workflow name ('vendor-check', 'other-project/billing@^2'), or a function that picks one of those. */
      workflow: (T | ((ctx: Context<I, S>) => T)) & NoInfer<PinCheck<T>>;
      agent?: never;
      /** What the target is given. Checked against the target's input. */
      input: Given<I, S, InputOf<T>>;
      /** Only for agents. */
      maxTurns?: never;
    } & VersionOption<T, V> &
      (Pinned<T, V> extends true
        ? PinnedOptions<I, S, W>
        : M extends 'child'
          ? ChildOptions<I, S, M, W>
          : UnpinnedOptions<T, M>)
  : {
      /** An imported agent, or its name: 'contract-reviewer'. */
      agent: A &
        NoInfer<A extends `${string}@${string}` ? { [K in SameProjectAgentPin]: true } : unknown>;
      /** An invoke runs a workflow or an agent, not both. */
      workflow?: never;
      /** What the agent is given. Checked against its input schema. */
      input?: Given<I, S, AgentInput<A>>;
      /** Milliseconds the agent may run, counted from when it starts running (time queued does not count). Default 1800000 (30 minutes). */
      timeout?: number;
      /** Tags for the agent run. */
      tags?: Value<I, S, string | readonly string[]>;
      /** Lowers the agent's model-turn limit for this call. */
      maxTurns?: number;
      /** An agent always runs as a child run. */
      mode?: never;
      /** An agent run is always awaited. */
      wait?: never;
      /** An agent of this project always runs this commit's version. */
      version?: NoVersion;
    };
type InvokeResult<T, A, W> = [A] extends [undefined]
  ? [W] extends [false]
    ? Started
    : Invoked<OutputOf<T>>
  : AgentOutput<A>;

// --------------------------------------------------------- parse, extract
type ParserTarget = Parser | (keyof Parsers & string) | (string & {});
type ExtractorTarget = Extractor | (keyof Extractors & string) | (string & {});
/** What TypeScript shows on a target of another project without a release. */
type Unpinned = "This is in another project: pin a release, 'other-project/invoice@^2'.";
type DocumentPin<T> = T extends `${string}/${string}`
  ? T extends `${string}@${string}`
    ? unknown
    : Unpinned
  : T extends `${string}@${string}`
    ? "A definition of this project always runs this commit's version: remove the @version."
    : unknown;
/** A definition of another project runs as a child run, which takes a timeout and tags; one of this project runs here. */
type DocumentRun<I, S, T> = T extends `${string}/${string}`
  ? {
      /** Milliseconds the child run may take, counted from when it starts running. Default 300000. */
      timeout?: number;
      /** Tags for the child run. They are not inherited. */
      tags?: Value<I, S, string | readonly string[]>;
    }
  : { timeout?: never; tags?: never };
/** The files to read, in reading order. */
type Files<I, S> = Value<I, S, FileRef | readonly FileRef[]>;
/** What an extractor is given: files, or (one of this project) a document that is already parsed. */
type DocumentSource<I, S, T> =
  | {
      /** The files to read, in reading order: one, or a list. */ files: Files<I, S>;
      document?: never;
    }
  | {
      files?: never;
      /** The output of a `.parse` step: it is not read again. Only for an extractor of this project. */
      document: T extends `${string}/${string}` ? never : Value<I, S, ParsedResult>;
    };
type ExtractedBy<T> =
  T extends Workflow<any, Extraction<infer D>, any, any>
    ? D
    : T extends keyof Extractors
      ? Extractors[T] extends Workflow<any, Extraction<infer D>, any, any>
        ? D
        : never
      : Record<string, unknown>;

/** A chain, or a chain ended with .output(pick). */
type Chain<I> = Flow<I, any, any, any, any, any> | Workflow<I, any, any, any>;
type ValueOf<B> =
  B extends Workflow<any, infer R, any, any>
    ? R
    : B extends Flow<any, any, any, any, any, infer V>
      ? V
      : never;
type AddedOf<B> =
  B extends Workflow<any, any, any, infer A>
    ? A
    : B extends Flow<any, any, any, any, infer A, any>
      ? A
      : never;
type KeysOf<B> =
  B extends Workflow<any, any, infer P, any>
    ? P
    : B extends Flow<any, any, infer P, any, any, any>
      ? P
      : never;
type Arm<I, S, P, TS, TP, TA, TV> = (
  flow: Flow<I, S, P, never, {}, undefined>
) => Flow<I, TS, TP, never, TA, TV>;
/** The steps a `when` type guard asserts (`ctx is typeof ctx & { steps: { ... } }`), to intersect with the arm's. */
type NarrowedSteps<N> = N extends { steps: infer X } ? X : unknown;
/** The input a `when` type guard asserts (`ctx is typeof ctx & { input: { ... } }`), to intersect with the arm's. */
type NarrowedInput<N> = N extends { input: infer X } ? X : unknown;
type Decided<Id extends string, C> = Rec<Id, { /** The case that ran. */ readonly case: C }>;

/**
 * I workflow input, S steps visible here, P every step by its stored-output key, Out the declared output,
 * A steps added since this arm began, V the output of the last step.
 */
export interface Flow<I, S, P, Out, A, V> {
  /** Phantom: the value of the chain so far (the last step's output). */
  readonly __value?: V;
  /** One step: a platform step with `input`, or `type: 'code'` with `execute`. */
  step<
    const Id extends string,
    T extends Kind,
    X,
    const F extends Value<I, S, Settings<T>, E>,
    E extends string = never,
  >(
    def: { id: NewId<Id, S & P>; type: T } & StepCommon & Body<I, S, T, X, F, E>
  ): Flow<
    I,
    S & Rec<NoInfer<Id>, Output<T, X, F>>,
    P & Rec<NoInfer<Id>, Output<T, X, F>>,
    Out,
    A & Rec<NoInfer<Id>, Output<T, X, F>>,
    Output<T, X, F>
  >;

  /**
   * Choose one path. The cases are tried in the order they are written and the first whose `when` holds runs;
   * `otherwise` runs when none holds. After it, `steps.<id>.case` says which case ran, and a step from a case
   * is `T | undefined` (it may not have run).
   */
  branch<const Id extends string, R>(
    def: {
      id: NewId<Id, S & P>;
      cases: (branch: Cases<I, S, P, never, {}, {}>) => R;
    } & Common
  ): Flow<
    I,
    S & CasesOf<R>['added'] & Decided<NoInfer<Id>, Ran<R>>,
    P & CasesOf<R>['keys'],
    Out,
    A & CasesOf<R>['added'] & Decided<NoInfer<Id>, Ran<R>>,
    { readonly case: Ran<R> }
  >;

  /**
   * A branch with one case: `then` runs when `when` holds, `otherwise` (if given) when it does not. TypeScript
   * does not carry a check in `when` into `then` by itself (a callback's check never narrows another
   * callback's argument); write `when` as a type guard and `then` sees the narrowed steps or input:
   * `when: (ctx): ctx is typeof ctx & { steps: { line: { receipt: FileRef } } } => ctx.steps.line.receipt !== null`,
   * or `when: (ctx): ctx is typeof ctx & { input: { file: FileRef } } => ctx.input.file !== undefined`.
   */
  if<
    const Id extends string,
    TS,
    TP,
    TA,
    TV,
    ES = S,
    EP = P,
    EA = {},
    EV = undefined,
    N extends { steps?: object; input?: object } = {},
  >(
    def: {
      id: NewId<Id, S & P>;
      when: ((ctx: Context<I, S>) => ctx is Context<I, S> & N) | ((ctx: Context<I, S>) => boolean);
      then: Arm<I & NarrowedInput<N>, S & NarrowedSteps<N>, P, TS, TP, TA, TV>;
      otherwise?: Arm<I, S, P, ES, EP, EA, EV>;
    } & Common
  ): Flow<
    I,
    S & Optional<TA> & Optional<EA> & Decided<NoInfer<Id>, 'then' | 'otherwise' | null>,
    P & TP & EP,
    Out,
    A & Optional<TA> & Optional<EA> & Decided<NoInfer<Id>, 'then' | 'otherwise' | null>,
    { readonly case: 'then' | 'otherwise' | null }
  >;

  /**
   * Run `do` once for every element of `items`. By default one element at a time, in order; with
   * `concurrency: n`, up to n at once. After it, `steps.<id>` is the list of what each element gave, in the
   * order of `items`. The steps inside are not visible after the loop.
   */
  forEach<const Id extends string, E, B extends Chain<I>>(
    def: {
      id: NewId<Id, S & P>;
      items: Value<I, S, readonly E[]>;
      /** How many elements run at once, 1 to 50. Default 1: one after another, in order. */
      concurrency?: number;
      do: (flow: Flow<I, S, {}, unknown, {}, undefined>, item: E, index: number) => B;
    } & Common
  ): Flow<
    I,
    S & Rec<NoInfer<Id>, ValueOf<B>[]>,
    P & Rec<NoInfer<Id>, ValueOf<B>[]> & InLoop<Id, KeysOf<B>>,
    Out,
    A & Rec<NoInfer<Id>, ValueOf<B>[]>,
    ValueOf<B>[]
  >;

  /**
   * Run another workflow or an agent. A workflow of this project (imported, or by its name) runs inline by default,
   * a workflow of another project (`'project/workflow'`) as a child run; an agent always as an awaited child run.
   * A workflow of another project can be pinned to a release, `'other-project/billing@^2'` or `version: '^2'`:
   * it then runs the newest matching release as a child run. A workflow or agent of this project always runs
   * this commit's code, so it takes no version.
   * After it, `steps.<id>` is `{ output, files }` for a workflow (its output, and the files its run produced),
   * `{ runId, state: 'queued' }` with `wait: false`, and the agent's output for an agent.
   */
  invoke<
    const Id extends string,
    const T extends WorkflowTarget = string,
    const Ag extends AgentTarget | undefined = undefined,
    const M extends 'inline' | 'child' = 'inline',
    const W extends boolean = true,
    const V extends string | undefined = undefined,
  >(
    def: { id: NewId<Id, S & P> } & Common & InvokeDef<I, S, T, Ag, M, W, V>
  ): Flow<
    I,
    S & Rec<NoInfer<Id>, InvokeResult<T, Ag, W>>,
    P & Rec<NoInfer<Id>, InvokeResult<T, Ag, W>>,
    Out,
    A & Rec<NoInfer<Id>, InvokeResult<T, Ag, W>>,
    InvokeResult<T, Ag, W>
  >;

  /**
   * Read files with a parser: an imported one, its name in this project (`'scans'`), or one of another project
   * pinned to a release (`'other-project/scans@^2'`), which runs as a child run. After it, `steps.<id>` is the
   * parsed document: `text`, `pages`, `documents`.
   */
  parse<const Id extends string, const T extends ParserTarget>(
    def: {
      id: NewId<Id, S & P>;
      /** An imported parser, or its name. */
      parser: T & NoInfer<DocumentPin<T>>;
      /** The files to read, in reading order: one, or a list. */
      files: Files<I, S>;
    } & Common &
      DocumentRun<I, S, T>
  ): Flow<
    I,
    S & Rec<NoInfer<Id>, ParsedResult>,
    P & Rec<NoInfer<Id>, ParsedResult>,
    Out,
    A & Rec<NoInfer<Id>, ParsedResult>,
    ParsedResult
  >;

  /**
   * Pull data out of files with an extractor: an imported one, its name in this project (`'invoice'`), or one of
   * another project pinned to a release (`'other-project/invoice@^2'`), which runs as a child run. Give it
   * `files`, or the `document` an earlier `.parse` step gave. After it, `steps.<id>` is `{ data, fields, documents }`:
   * the data typed by the extractor's schema, and where each value came from.
   */
  extract<const Id extends string, const T extends ExtractorTarget>(
    def: {
      id: NewId<Id, S & P>;
      /** An imported extractor, or its name. */
      extractor: T & NoInfer<DocumentPin<T>>;
    } & Common &
      DocumentSource<I, S, T> &
      DocumentRun<I, S, T>
  ): Flow<
    I,
    S & Rec<NoInfer<Id>, Extraction<ExtractedBy<T>>>,
    P & Rec<NoInfer<Id>, Extraction<ExtractedBy<T>>>,
    Out,
    A & Rec<NoInfer<Id>, Extraction<ExtractedBy<T>>>,
    Extraction<ExtractedBy<T>>
  >;

  /**
   * Run different chains at the same time and wait for all of them. After it, their steps are visible as
   * usual, and `steps.<id>.<lane>` is what each lane gave.
   */
  parallel<const Id extends string, R>(
    def: {
      id: NewId<Id, S & P>;
      lanes: (parallel: Lanes<I, S, P, {}, {}, {}>) => R;
    } & Common
  ): Flow<
    I,
    S & LanesOf<R>['added'] & Rec<NoInfer<Id>, Simplify<LanesOf<R>['values']>>,
    P & LanesOf<R>['keys'] & Rec<NoInfer<Id>, Simplify<LanesOf<R>['values']>>,
    Out,
    A & LanesOf<R>['added'] & Rec<NoInfer<Id>, Simplify<LanesOf<R>['values']>>,
    Simplify<LanesOf<R>['values']>
  >;

  /** Ends the workflow (or a loop body, or a lane) and picks what it returns. */
  output<R extends Out>(pick: (ctx: Context<I, S>) => R): EvaluableWorkflow<I, R, P, A>;
}

/** What the cases of a branch collected: their ids, the steps they add, and whether there is an otherwise. */
interface CaseInfo {
  ids: string;
  added: unknown;
  keys: unknown;
  otherwise: boolean;
}
// R is left unconstrained on purpose: a constraint would be used as the contextual type and widen the case ids to string.
type CasesOf<R> = R extends { readonly __cases: infer X extends CaseInfo } ? X : never;
/** Which case ran: one of the ids, 'otherwise', or null when there is no otherwise and nothing held. */
type Ran<R> = CasesOf<R>['ids'] | (CasesOf<R>['otherwise'] extends true ? 'otherwise' : null);

/** The cases of a branch, written inside `cases: (branch) => branch.case(...).case(...).otherwise(...)`. */
export interface Cases<I, S, P, C extends string, BA, BP> {
  readonly __cases: { ids: C; added: BA; keys: BP; otherwise: false };
  /** One case. Cases are tried in the order they are written; the first whose `when` holds runs. */
  case<const CId extends string, TS, TP, TA, TV>(
    def: {
      id: CId extends C | 'otherwise' | 'none' ? `Case id "${CId}" is taken` : CId;
      when: (ctx: Context<I, S>) => boolean;
      then: Arm<I, S, P, TS, TP, TA, TV>;
    } & Common
  ): Cases<I, S, P, C | CId, BA & Optional<TA>, BP & TP>;
  /** Runs when no case holds. It comes last. */
  otherwise<TS, TP, TA, TV>(
    def: { then: Arm<I, S, P, TS, TP, TA, TV> } & Common
  ): { readonly __cases: { ids: C; added: BA & Optional<TA>; keys: BP & TP; otherwise: true } };
}

interface LaneInfo {
  values: unknown;
  added: unknown;
  keys: unknown;
}
type LanesOf<R> = R extends { readonly __lanes: infer X extends LaneInfo } ? X : never;
/** The lanes of a parallel, written inside `lanes: (parallel) => parallel.lane(...).lane(...)`. */
export interface Lanes<I, S, P, L, LA, LP> {
  readonly __lanes: { values: L; added: LA; keys: LP };
  /** One lane: a chain of its own that runs at the same time as the other lanes. */
  lane<const LId extends string, B extends Chain<I>>(
    def: {
      id: LId extends keyof L ? `Lane id "${LId}" is taken` : LId;
      do: (lane: Flow<I, S, P, unknown, {}, undefined>) => B;
    } & Common
  ): Lanes<I, S, P, L & Rec<LId, ValueOf<B>>, LA & AddedOf<B>, LP & KeysOf<B>>;
}

export type { RunResult } from './engine.js';
/** What `workflow.run(input, options)` takes. */
export interface WorkflowRunOptions<P> {
  /** Recorded step outputs by step path (`book`, `lines[2].classify`): those steps do not run. */
  steps?: { [K in keyof P]?: P[K] } | Record<string, unknown>;
  /** The platform services, usually `mockServices({...})` from `@eigenpal/automations/testing`. */
  services?: RunOptions['services'];
  runId?: string;
}
export interface Workflow<I, O, P, A = {}> {
  readonly kind: 'workflow';
  /** What the app stores about the workflow without running anything: schemas, triggers, variables, the outline. */
  describe(): Manifest;
  /** Run the workflow in this process. A step that has a stored output is not run; the stored output is used. */
  run(input: I, options?: WorkflowRunOptions<P>): Promise<RunResult<O>>;
  readonly __types?: { input: I; output: O; steps: P; added: A };
}
/**
 * A workflow ended with `.output(...)`: it may register evaluators, as an agent does. Each call returns a new
 * workflow; the original is unchanged. Up to 32 evaluators, names like `accuracy` or `total-match`.
 */
export interface EvaluableWorkflow<I, O, P, A = {}> extends Workflow<I, O, P, A> {
  /** Register a named score from 0 to 1. The workflow's output type flows into the callback or selector. */
  defineEvaluator<const N extends string>(
    name: N & EvaluatorName<N>,
    evaluate: EvaluatorInput<O, I>
  ): WorkflowEvaluators<I, O, P, A, Record<N, number>>;
}
/** Evaluators are registered; `defineEvalPass` closes the list with one decision. */
export interface WorkflowEvaluators<I, O, P, A, S extends Record<string, number>> extends Workflow<
  I,
  O,
  P,
  A
> {
  /** Register a named score from 0 to 1. The workflow's output type flows into the callback or selector. */
  defineEvaluator<const N extends string>(
    name: N & EvaluatorName<N> & (N extends keyof S ? never : N),
    evaluate: EvaluatorInput<O, I>
  ): WorkflowEvaluators<I, O, P, A, S & Record<N, number>>;
  /**
   * Finish evaluation registration with one decision: `weightedScore({ weights, threshold })`, or a callback
   * `(scores) => boolean`. `scores` maps each evaluator's name (as passed to `.defineEvaluator`) to the score it
   * gave this run, a number from 0 to 1, for example `({ fields, judge }) => fields === 1 && judge >= 0.7`.
   * Return true when the run passes.
   */
  defineEvalPass<const W extends Record<string, number>>(
    pass:
      | ((scores: Readonly<S>) => boolean)
      | (WeightedPass<W> & {
          readonly weights: Partial<S> & Record<Exclude<keyof W, keyof S>, never>;
        })
  ): Workflow<I, O, P, A>;
}

// ------------------------------------------------------------------ triggers
export interface WorkflowOptions<S extends SchemaLike, Out extends SchemaLike> {
  /**
   * What the workflow is for and when it runs, in a sentence or two. Studio lists it with the workflow; give the
   * input and output fields `.describe('...')` too, so the run form and the API reference explain them.
   */
  description?: string;
  /** The workflow input: a zod object, or `jsonSchema<T>({ ... })`. Use file() for a file. */
  inputSchema: S;
  /** The declared output, a zod type or `jsonSchema<T>({ ... })`; `.output()` is checked against it. */
  outputSchema?: Out;
  /** How the workflow starts. Left out: by a person in Studio and over the API. */
  triggers?: Triggers<TriggerInput<S>>;
  /**
   * Whether a run that fails is tried again, as an agent's `retry`: `'automatic'` (three attempts), `'never'`
   * or `{ maxAttempts: 1 to 10 }`. A retry reuses the outputs of the steps that finished. Not retried: a
   * cancelled run, an input that does not fit, a `fail` step, a `timeout`, or an error marked not retryable.
   * Left out: never. For the retries of each step, use `stepRetry`.
   */
  retry?: Retry;
  /** The default `retry` of every step that declares none, for a step type that is safe to replay. */
  stepRetry?: Retry;
  /**
   * The longest the whole run may take, in milliseconds, as an agent's `timeout`: `hours(1)`. Time in the queue or
   * parked for a person does not count. Left out: no limit. For the limit of each step, use `stepTimeout`.
   * Invoked inline, the workflow runs inside its caller's run and only the caller's `timeout` counts: invoke it
   * with `mode: 'child'` to apply its own.
   */
  timeout?: number;
  /** The timeout of every step that declares none, in milliseconds. */
  stepTimeout?: number;
  /** The provider id for ai steps that pick none, for example 'openai/gpt-6-luna'. */
  model?: string;
  /** false switches the workflow off without deleting its folder. Default true. */
  enabled?: boolean;
}

/**
 * A workflow: a `workflow.ts` in a folder of its own, anywhere in the project, default-exports one chain made
 * with this. The folder's name is the workflow's name (`invoices/extract-invoice/workflow.ts` is
 * `extract-invoice`); there is no name option.
 */
export function createWorkflow<S extends SchemaLike, Out extends SchemaLike = z.ZodUnknown>(
  o: WorkflowOptions<S, Out>
): Flow<SchemaType<S>, {}, {}, SchemaType<Out>, {}, undefined> {
  const head = checkHead(o as never);
  return start(head) as never;
}

/** What a createStep's code is given: its checked input, and the step's place in the run. */
export interface StepContext<In, E extends string = never> extends StepRun<E> {
  /** The step's input, parsed with its `inputSchema`. */
  readonly input: In;
}
/** A step type of your own: code with a declared input, to use in several workflows or to test alone. */
export function createStep<In extends z.ZodType, O, E extends string = never>(def: {
  /** Shown in Studio. */
  name?: string;
  inputSchema: In;
  /** Validated when given. */
  outputSchema?: z.ZodType<O>;
  /** The variables the step reads; their real values are in `ctx.env`. */
  env?: readonly E[];
  retry?: Retry;
  /** Milliseconds. */
  timeout?: number;
  execute: (ctx: StepContext<z.infer<In>, E>) => O | Promise<O>;
}): StepType<z.input<In>, O> {
  return stepType(def as never) as never;
}
