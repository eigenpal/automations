import { z } from 'zod';
import { assertSynchronousTool } from './capabilities.js';
export type DeepReadonly<T> = T extends object
  ? { readonly [K in keyof T]: DeepReadonly<T[K]> }
  : T;
export type JsonProjection =
  | string
  | number
  | boolean
  | null
  | undefined
  | readonly JsonProjection[]
  | { readonly [key: string]: JsonProjection };
type Join<K extends string, P> = P extends string ? `${K}.${P}` : never;
type Previous = [never, 0, 1, 2, 3, 4];
type ProjectionPath<T, Depth extends number = 4> = [Depth] extends [0]
  ? never
  : T extends readonly (infer U)[]
    ? '[]' | Join<'[]', ProjectionPath<U, Previous[Depth]>>
    : T extends object
      ? {
          [K in keyof T & string]:
            | K
            | (0 extends 1 & T[K]
                ? `${K}[]` | `${K}.${string}` | `${K}[].${string}`
                : NonNullable<T[K]> extends readonly (infer U)[]
                  ? `${K}[]` | Join<`${K}[]`, ProjectionPath<U, Previous[Depth]>>
                  : Join<K, ProjectionPath<NonNullable<T[K]>, Previous[Depth]>>);
        }[keyof T & string]
      : never;
type ArrayIdentityPath<P, D extends number = 4> = [D] extends [0]
  ? never
  : P extends readonly (infer I)[]
    ? ProjectionPath<I>
    : P extends object
      ? { [K in keyof P]: ArrayIdentityPath<NonNullable<P[K]>, Previous[D]> }[keyof P]
      : never;
/** Whether the path of a rule ends at or goes through an `any` (`await response.json()`), which has no known fields. */
type Untyped<P, K> = 0 extends 1 & P
  ? true
  : K extends `${infer Head}.${infer Rest}`
    ? Untyped<FieldAt<NonNullable<P>, Head>, Rest>
    : 0 extends 1 & FieldAt<NonNullable<P>, K>
      ? true
      : false;
type FieldAt<P, K> = K extends keyof P
  ? P[K]
  : K extends `${infer List}[]`
    ? List extends keyof P
      ? NonNullable<P[List]> extends readonly (infer U)[]
        ? U
        : never
      : never
    : never;
export type SelectedDiffOptions<P> = {
  rules?: {
    [K in '$' | ProjectionPath<P>]?: Omit<ExactDiffRule, 'matchBy'> & {
      matchBy?: Untyped<P, K> extends true
        ? string | string[]
        : ArrayIdentityPath<P> | ArrayIdentityPath<P>[];
    };
  };
};
/** Stored expected answers may be partial; they are never exposed to the agent. */
export type DeepPartial<T> = T extends readonly unknown[]
  ? { [K in keyof T]: DeepPartial<T[K]> }
  : T extends object
    ? { [K in keyof T]?: DeepPartial<T[K]> }
    : T;

/** A file of a dataset example's input, as evaluators get it (`input/<name>` in the example's folder). */
export type ExampleFileRef = {
  readonly $file: string;
  /** For a model judge: the file's text (a PDF with a text layer or a text file), added by EigenPal. */
  readonly text?: string;
  /** For a model judge: why the file has no text (a scan, an image, an office file). */
  readonly unreadable?: string;
};
/**
 * The example's input.json as evaluators get it: the automation's input type, read only, with each file
 * input as an {@link ExampleFileRef}. Without a typed input it is plain JSON.
 */
export type ExampleInput<T> = unknown extends T
  ? JsonProjection
  : T extends { readonly fileId: string }
    ? ExampleFileRef
    : T extends readonly (infer U)[]
      ? readonly ExampleInput<U>[]
      : T extends object
        ? { readonly [K in keyof T]: ExampleInput<T[K]> }
        : T;

export interface EvaluationContext<T, In = JsonProjection> {
  readonly actual: DeepReadonly<T>;
  readonly expected: DeepReadonly<DeepPartial<T>> | undefined;
  /**
   * The run's input (the example's input.json), for a judge or a custom score that checks the output
   * against its source: quotes against the contract, totals against the invoice. Typed as the automation's
   * input; a file in it is a `{ "$file": "input/<name>" }` reference, and a model judge receives the file's
   * text with it. Undefined when the example has none, and for exact comparisons, which compare outputs only.
   */
  readonly input?: ExampleInput<In>;
}
export type EvaluationCallback<T, In = JsonProjection> = (
  context: EvaluationContext<T, In>
) => number;
export interface ExactDiffRule {
  ignore?: true;
  order?: 'ordered' | 'unordered';
  items?: 'at_least' | 'at_most' | 'exactly';
  matchBy?: string | string[];
  allowExtraFields?: boolean;
  numericTolerance?: number;
}
export interface ExactDiffOptions {
  /** Comparison rules by path; `$` is the whole selected value, and deeper rules inherit from it. */
  rules?: Record<string, ExactDiffRule>;
}
const exactOptionsSchema = z.strictObject({
  rules: z
    .record(
      z.string().min(1),
      z
        .strictObject({
          ignore: z.literal(true).optional(),
          order: z.enum(['ordered', 'unordered']).optional(),
          items: z.enum(['at_least', 'at_most', 'exactly']).optional(),
          matchBy: z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]).optional(),
          allowExtraFields: z.boolean().optional(),
          numericTolerance: z.number().finite().nonnegative().optional(),
        })
        .superRefine((rule, ctx) => {
          if (rule.ignore && Object.keys(rule).length > 1)
            ctx.addIssue({
              code: 'custom',
              message: 'An ignore rule cannot include other options',
            });
          if (rule.matchBy && rule.order !== 'unordered')
            ctx.addIssue({ code: 'custom', message: 'matchBy requires unordered order' });
        })
    )
    .optional(),
});
export interface ExactDiffEvaluator<T> {
  readonly kind: 'exact_diff';
  readonly options?: ExactDiffOptions;
  /**
   * Applied to actual and expected separately. It gets the declared output type: `eigenpal check` holds
   * expected.json to the output schema (only a judge's `judgedOnly` fields may be left out), and a
   * selected value that is missing fails the comparison either way.
   */
  readonly select: (output: DeepReadonly<T>) => JsonProjection;
}
export interface LlmJudgeEvaluator<T, In = JsonProjection> {
  readonly kind: 'llm_judge';
  readonly prompt: string;
  readonly select: (context: EvaluationContext<T, In>) => JsonProjection;
  readonly model?: string;
  /**
   * Output fields only this judge grades, with no expected value (free text such as an email). The dataset's
   * expected.json may leave them out and `eigenpal check` does not ask for them. Dotted paths: `message`,
   * `letter.body`.
   */
  readonly judgedOnly?: readonly string[];
  /**
   * `false`: the judge sees only what `select` returns, not the run's input as well. Default `true`.
   */
  readonly input?: boolean;
}
export interface CustomEvaluator<T, In = JsonProjection> {
  readonly kind: 'custom';
  readonly evaluate: EvaluationCallback<T, In>;
}
export type Evaluator<T, In = JsonProjection> =
  ExactDiffEvaluator<T> | LlmJudgeEvaluator<T, In> | CustomEvaluator<T, In>;
/** What `.defineEvaluator(name, ...)` takes: `T` is the automation's output type, `In` its input type. */
export type EvaluatorInput<T, In = JsonProjection> = EvaluationCallback<T, In> | Evaluator<T, In>;
export interface WeightedPass<S extends Record<string, number>> {
  readonly kind: 'weighted';
  readonly weights: S;
  readonly threshold: number;
}
export interface CallbackPass<S extends Record<string, number>> {
  readonly kind: 'callback';
  readonly evaluate: (scores: Readonly<S>) => boolean;
}
export type EvaluationPass<S extends Record<string, number>> = WeightedPass<S> | CallbackPass<S>;
export interface AgentEvaluation<
  T = unknown,
  S extends Record<string, number> = Record<string, number>,
> {
  readonly evaluators: Readonly<Record<string, Evaluator<T>>>;
  readonly pass: EvaluationPass<S>;
}
export interface CompiledEvaluation {
  evaluators: Record<
    string,
    | { kind: 'custom' }
    | { kind: 'exact_diff'; options?: ExactDiffOptions }
    | { kind: 'llm_judge'; prompt: string; model?: string; judgedOnly?: string[] }
  >;
  pass:
    { kind: 'callback' } | { kind: 'weighted'; weights: Record<string, number>; threshold: number };
}

/** Compare a typed projection, keeping full dataset expected answers unchanged. */
export function exactDiff<T, const P extends JsonProjection>(options: {
  select: (output: DeepReadonly<T>) => P;
  options?: SelectedDiffOptions<P>;
}): ExactDiffEvaluator<T> {
  if (typeof options.select !== 'function') throw new Error('exactDiff requires select');
  assertSynchronousTool(options.select, 'exactDiff.select');
  return Object.freeze({
    kind: 'exact_diff',
    select: options.select,
    ...(options.options
      ? { options: freezeEvaluationData(exactOptionsSchema.parse(options.options)) }
      : {}),
  });
}
/** The most output fields one judge declares as judged only, and the longest such path. */
const MAX_JUDGED_ONLY = 64;
const MAX_JUDGED_PATH = 256;

/**
 * Judge the selected data through the worker model connection. `select` sees the run's `actual` output,
 * the example's `expected` output and its `input`. The judge also sees the run's input by default (with the
 * text of its readable files, and its images for a model that reads images) unless `select` returns it;
 * `input: false` turns that off, so the judge sees only what `select` returns. Facts in neither belong in
 * `prompt`. Calls use a fixed seed and temperature 0 where the model accepts them. Name free-text fields
 * that only this judge grades in `judgedOnly`, so a dataset may leave them out of expected.json.
 */
export function llmJudge<T, In = JsonProjection>(options: {
  prompt: string;
  select: (context: EvaluationContext<T, In>) => JsonProjection;
  model?: string;
  judgedOnly?: readonly (keyof T & string)[] | readonly string[];
  /** `false`: show the judge only what `select` returns, not the run's input too. Default `true`. */
  input?: boolean;
}): LlmJudgeEvaluator<T, In> {
  if (
    !options.prompt.trim() ||
    options.prompt.length > 128 * 1024 ||
    options.prompt.trim().length < 10
  )
    throw new Error('llmJudge requires a prompt between 10 and 131072 characters');
  if (typeof options.select !== 'function') throw new Error('llmJudge requires select');
  assertSynchronousTool(options.select, 'llmJudge.select');
  if (options.model !== undefined && !options.model.trim())
    throw new Error('llmJudge model cannot be empty');
  if (options.input !== undefined && typeof options.input !== 'boolean')
    throw new Error('llmJudge input must be true or false');
  const { judgedOnly, input, ...rest } = options;
  if (judgedOnly !== undefined) {
    if (
      !Array.isArray(judgedOnly) ||
      judgedOnly.length > MAX_JUDGED_ONLY ||
      judgedOnly.some(
        (path) =>
          typeof path !== 'string' ||
          !path.trim() ||
          path.length > MAX_JUDGED_PATH ||
          path.split('.').some((part) => !part)
      )
    )
      throw new Error(
        `llmJudge judgedOnly takes up to ${MAX_JUDGED_ONLY} output field paths such as 'message' or 'letter.body'`
      );
  }
  return Object.freeze({
    kind: 'llm_judge',
    ...rest,
    ...(judgedOnly?.length
      ? { judgedOnly: Object.freeze([...judgedOnly]) as readonly string[] }
      : {}),
    ...(input === false ? { input: false } : {}),
  });
}
/** A declarative weighted average, rendered as controls in the evaluation UI. */
export function weightedScore<const S extends Record<string, number>>(options: {
  weights: S;
  threshold: number;
}): WeightedPass<S> {
  validateWeightedPass(options);
  return Object.freeze({
    kind: 'weighted',
    weights: Object.freeze({ ...options.weights }),
    threshold: options.threshold,
  });
}
export function validateWeightedPass(
  options: { weights: object; threshold: number },
  names?: readonly string[]
): void {
  if (!Number.isFinite(options.threshold) || options.threshold < 0 || options.threshold > 1)
    throw new Error('Evaluation threshold must be between 0 and 1');
  const entries = Object.entries(options.weights);
  if (
    !entries.length ||
    entries.some(
      ([name, weight]) =>
        (names && !names.includes(name)) ||
        typeof weight !== 'number' ||
        !Number.isFinite(weight) ||
        weight < 0
    ) ||
    !entries.some(([, weight]) => weight > 0) ||
    !Number.isFinite(entries.reduce((sum, [, weight]) => sum + weight, 0))
  )
    throw new Error(
      'Weights must reference registered evaluators, be finite and nonnegative, with a positive total'
    );
}

export function freezeEvaluationData<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const nested of Object.values(value)) freezeEvaluationData(nested);
    Object.freeze(value);
  }
  return value;
}

export function validateEvaluatorName(name: string): void {
  if (
    !/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(name) ||
    ['constructor', 'prototype', '__proto__'].includes(name)
  )
    throw new Error('Invalid evaluator name');
}
export function normalizeEvaluator<T>(input: EvaluatorInput<T>): Evaluator<T> {
  if (typeof input === 'function') {
    assertSynchronousTool(input, 'evaluator.evaluate');
    return Object.freeze({ kind: 'custom', evaluate: input });
  }
  if (!input || typeof input !== 'object') throw new Error('Invalid evaluator');
  switch (input.kind) {
    case 'custom':
      if (typeof input.evaluate !== 'function')
        throw new Error('Custom evaluator requires a callback');
      assertSynchronousTool(input.evaluate, 'evaluator.evaluate');
      return Object.freeze({ kind: 'custom', evaluate: input.evaluate });
    case 'exact_diff':
      if (typeof input.select !== 'function') throw new Error('exactDiff requires select');
      assertSynchronousTool(input.select, 'exactDiff.select');
      return Object.freeze({
        kind: 'exact_diff',
        select: input.select,
        ...(input.options
          ? { options: freezeEvaluationData(exactOptionsSchema.parse(input.options)) }
          : {}),
      });
    case 'llm_judge':
      return llmJudge(input);
    default:
      throw new Error('Invalid evaluator');
  }
}
