/**
 * The evaluator chain every automation kind shares: `.defineEvaluator(name, input)` registers a named score,
 * `.defineEvalPass(pass)` closes the chain with one decision. Agents and workflows (and later kinds) call
 * these functions, so names, limits, errors, immutability and the compiled plan are the same for all of them.
 *
 * The compiled plan ({@link CompiledEvaluation}) is data: the evaluator kinds and their declarative options,
 * never a callback. The callbacks stay in the code the platform runs in isolation, which answers
 * {@link executeEvaluator} and {@link executeEvalPass}.
 */
import { assertSynchronousTool } from './capabilities.js';
import {
  freezeEvaluationData,
  normalizeEvaluator,
  validateEvaluatorName,
  validateWeightedPass,
  type CompiledEvaluation,
  type EvaluationPass,
  type Evaluator,
  type EvaluatorInput,
} from './evaluation.js';

/** The most evaluators one automation registers. */
export const MAX_EVALUATORS = 32;

/** A chain's state: what was registered, and the pass once it is closed. Frozen; every step returns a new one. */
export interface EvaluationState {
  readonly evaluators: Readonly<Record<string, Evaluator<unknown>>>;
  readonly pass?: EvaluationPass<Record<string, number>>;
}

export const EMPTY_EVALUATION: EvaluationState = Object.freeze({ evaluators: Object.freeze({}) });

/** Register one evaluator: a new state, or the error every kind gives for the same mistake. */
export function addEvaluator(
  state: EvaluationState,
  name: string,
  input: EvaluatorInput<unknown>
): EvaluationState {
  if (state.pass) throw new Error('Evaluation registration is closed by defineEvalPass');
  validateEvaluatorName(name);
  if (Object.hasOwn(state.evaluators, name)) throw new Error(`Duplicate evaluator: ${name}`);
  if (Object.keys(state.evaluators).length >= MAX_EVALUATORS)
    throw new Error(`At most ${MAX_EVALUATORS} evaluators are supported`);
  const evaluator = normalizeEvaluator(input);
  return Object.freeze({
    evaluators: Object.freeze({ ...state.evaluators, [name]: Object.freeze({ ...evaluator }) }),
  });
}

/** Close the chain with a callback predicate or a `weightedScore` decision over the registered names. */
export function closeEvaluation(state: EvaluationState, input: unknown): EvaluationState {
  if (state.pass) throw new Error('Evaluation registration is closed by defineEvalPass');
  const names = Object.keys(state.evaluators);
  if (!names.length) throw new Error('Register an evaluator with defineEvaluator first');
  const descriptor =
    typeof input === 'function'
      ? { kind: 'callback', evaluate: input }
      : (input as { kind?: string; weights?: object; threshold?: number } | undefined);
  if (descriptor?.kind === 'weighted')
    validateWeightedPass(descriptor as { weights: object; threshold: number }, names);
  else if (
    descriptor?.kind !== 'callback' ||
    typeof (descriptor as { evaluate?: unknown }).evaluate !== 'function'
  )
    throw new Error('Invalid evaluation pass');
  if (descriptor.kind === 'callback')
    assertSynchronousTool((descriptor as { evaluate: unknown }).evaluate, 'evaluation.pass');
  return Object.freeze({
    evaluators: state.evaluators,
    pass: freezeEvaluationData({ ...descriptor }) as EvaluationPass<Record<string, number>>,
  });
}

/**
 * The plan the platform stores and the worker reads, the same for every kind. Checks a chain that did not
 * come through {@link addEvaluator} (a hand-built definition) as strictly as one that did.
 */
export function compileEvaluation(evaluation: {
  readonly evaluators: Readonly<Record<string, unknown>>;
  readonly pass?: unknown;
}): CompiledEvaluation {
  const pass = evaluation.pass as EvaluationPass<Record<string, number>> | undefined;
  if (!pass)
    throw new Error(
      'Evaluation registration must end with defineEvalPass. After the last .defineEvaluator(...), add .defineEvalPass(weightedScore({ weights: { <evaluator>: 1 }, threshold: 1 })).'
    );
  const names = Object.keys(evaluation.evaluators);
  if (!names.length || names.length > MAX_EVALUATORS)
    throw new Error(`Evaluations require 1 to ${MAX_EVALUATORS} evaluators`);
  const evaluators: CompiledEvaluation['evaluators'] = {};
  for (const name of names) {
    validateEvaluatorName(name);
    const evaluator = normalizeEvaluator(evaluation.evaluators[name] as EvaluatorInput<unknown>);
    evaluators[name] =
      evaluator.kind === 'exact_diff'
        ? { kind: 'exact_diff', ...(evaluator.options ? { options: evaluator.options } : {}) }
        : evaluator.kind === 'llm_judge'
          ? {
              kind: 'llm_judge',
              prompt: evaluator.prompt,
              ...(evaluator.model ? { model: evaluator.model } : {}),
              ...(evaluator.judgedOnly?.length ? { judgedOnly: [...evaluator.judgedOnly] } : {}),
              ...(evaluator.input === false ? { input: false as const } : {}),
            }
          : { kind: 'custom' };
  }
  if (pass.kind === 'weighted') validateWeightedPass(pass, names);
  else if (pass.kind !== 'callback' || typeof pass.evaluate !== 'function')
    throw new Error('Invalid evaluation pass');
  if (pass.kind === 'callback') assertSynchronousTool(pass.evaluate, 'evaluation.pass');
  return {
    evaluators,
    pass:
      pass.kind === 'weighted'
        ? {
            kind: 'weighted',
            weights: { ...(pass.weights as Record<string, number>) },
            threshold: pass.threshold,
          }
        : { kind: 'callback' },
  };
}

function synchronous<T>(value: T): T {
  if (value && typeof (value as { then?: unknown }).then === 'function')
    throw new Error('Evaluation callbacks must be synchronous');
  return value;
}
function requireSelectedValues(value: unknown, depth = 0): unknown {
  if (
    depth > 100 ||
    value === undefined ||
    typeof value === 'function' ||
    typeof value === 'symbol' ||
    typeof value === 'bigint' ||
    (typeof value === 'number' && !Number.isFinite(value))
  )
    throw new Error('Selected evaluation data is missing or invalid');
  if (Array.isArray(value)) for (const item of value) requireSelectedValues(item, depth + 1);
  else if (value && typeof value === 'object')
    for (const item of Object.values(value)) requireSelectedValues(item, depth + 1);
  return value;
}

/**
 * Run one registered evaluator's callback where the automation's code runs (the agent's QuickJS bundle, a
 * workflow's runner): a custom score, an exact comparison's selected pair, or a judge's selected data.
 */
export function executeEvaluator(
  evaluation: EvaluationState | undefined,
  name: string,
  context: { actual: unknown; expected: unknown; input?: unknown }
): unknown {
  const evaluators = evaluation?.evaluators;
  if (!evaluators || !Object.hasOwn(evaluators, name)) throw new Error('Unknown evaluator');
  const evaluator = evaluators[name]!;
  if (evaluator.kind === 'custom') return synchronous(evaluator.evaluate(context as never));
  if (evaluator.kind === 'exact_diff') {
    if (context.expected === undefined) throw new Error('Expected output is required');
    return {
      actual: requireSelectedValues(synchronous(evaluator.select(context.actual as never))),
      expected: requireSelectedValues(synchronous(evaluator.select(context.expected as never))),
    };
  }
  if (evaluator.kind === 'llm_judge') return synchronous(evaluator.select(context as never));
  throw new Error('Unknown evaluator kind');
}

/** Run a callback pass rule over the scores. */
export function executeEvalPass(
  evaluation: EvaluationState | undefined,
  scores: Record<string, number>
): unknown {
  const pass = evaluation?.pass;
  if (pass?.kind !== 'callback') throw new Error('Expected a callback pass rule');
  return synchronous(pass.evaluate(scores));
}

/** The longest source text kept per callback for display. */
const MAX_CODE_CHARS = 4000;

/** What Studio shows of a chain's callbacks: their source text, by evaluator name, and the pass rule's. */
export interface EvaluationCode {
  /** A custom score's function, or the `select` of a comparison or judge. */
  evaluators: Record<string, string>;
  /** A callback pass rule (`.defineEvalPass((scores) => ...)`); absent for `weightedScore`. */
  pass?: string;
}

function sourceOf(fn: unknown): string | null {
  if (typeof fn !== 'function') return null;
  let text: string;
  try {
    text = Function.prototype.toString.call(fn).trim();
  } catch {
    return null;
  }
  if (!text || text.includes('[native code]')) return null;
  return text.length > MAX_CODE_CHARS ? `${text.slice(0, MAX_CODE_CHARS)}\n// ...` : text;
}

/**
 * The source text of a closed chain's callbacks, for display only (the Scorers tab shows a custom score,
 * a judge's `select` and a custom pass rule as written). Never run: the platform runs the bundle.
 * Undefined when no callback has readable source.
 */
export function evaluationCode(state: EvaluationState): EvaluationCode | undefined {
  const evaluators: Record<string, string> = {};
  for (const [name, evaluator] of Object.entries(state.evaluators)) {
    const text = sourceOf(evaluator.kind === 'custom' ? evaluator.evaluate : evaluator.select);
    if (text) evaluators[name] = text;
  }
  const pass =
    state.pass?.kind === 'callback'
      ? sourceOf((state.pass as { evaluate?: unknown }).evaluate)
      : null;
  if (!Object.keys(evaluators).length && !pass) return undefined;
  return { evaluators, ...(pass ? { pass } : {}) };
}
