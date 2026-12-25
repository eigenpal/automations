/**
 * The builder: `createWorkflow({...}).step().if().branch().forEach().parallel().invoke().output()` keeps the chain as a
 * tree of plain objects (nodes.ts) that hold the author's callbacks, and checks it while the file is loaded.
 * `describe()` gives the manifest, `run()` hands the tree to the engine. Untyped: types.ts is the typed front end.
 */
import { z } from 'zod';
import { compileSchema } from '../compiler.js';
import type { DefinitionSchema } from '../definition.js';
import {
  addEvaluator,
  closeEvaluation,
  compileEvaluation,
  EMPTY_EVALUATION,
  evaluationCode,
  type EvaluationCode,
  type EvaluationState,
} from '../evaluation-chain.js';
import type { CompiledEvaluation, EvaluatorInput } from '../evaluation.js';
import { checkSchema, fieldsOf } from '../schema-check.js';
import { normalizeTriggers, type NormalizedTriggers } from '../triggers.js';
import { FORMER_NAMES, isKnownStepType } from './catalog.js';
import {
  AGENT_NAME,
  agentByName,
  agentName,
  ENV_NAME,
  execute,
  isAgent,
  isOtherWorkflow,
  isRawJsonSchema,
  isVersionSelector,
  isWorkflow,
  jsonSchemaOf,
  nameOf,
  notAVersion,
  privateLabel,
  SAME_PROJECT_AGENT_PIN,
  SAME_PROJECT_PIN,
  splitPin,
  toJsonSchema,
  VERSION_HINT,
  wire,
  withArticle,
  workflowByName,
  type EngineOptions,
  type RunResult,
} from './engine.js';
import { DefinitionError } from './errors.js';
import { reasonProblem } from './fail.js';
import type {
  Body,
  CaseNode,
  CustomStep,
  DocumentKind,
  Fn,
  Head,
  Node,
  Retry,
  StepNode,
} from './nodes.js';
import { isPreviewing, previewSelector, standIn } from './selector-preview.js';

// ------------------------------------------------- what the manifest holds
/** One step or block as the app and Studio show it. Made by loading the file; never executed. */
export interface OutlineNode {
  id: string;
  kind: Node['kind'] | 'if';
  /** A step's type; `custom:<name>` for a step type made with createStep(). */
  type?: string;
  description?: string;
  /**
   * The step's settings: a plain value as written, or for a selector what it gives with each read written as a
   * template (`{{ steps.parse.output.text }}`, see selector-preview.ts). For display; absent when not followed.
   */
  settings?: unknown;
  /** invoke: the name of what it runs (`project/name` for a workflow of another project), and how. */
  target?: string;
  /** invoke: the release the target is pinned to (an exact version, a range, a commit or `live`), as written. */
  version?: string;
  mode?: 'inline' | 'child';
  /** `.parse` and `.extract` (kind `invoke`): what the target is. The step's output is the target's, unwrapped. */
  document?: DocumentKind;
  retry?: Retry;
  timeout?: number;
  concurrency?: number;
  env?: readonly string[];
  /**
   * A createStep step: JSON Schema of the output its step type declares. An invoke: its target's output, an
   * agent's as its `agent.json` holds it or a workflow of this project's as its manifest declares it.
   */
  outputSchema?: unknown;
  /** forEach: what it loops over, as written (`steps.indexed.lines`), for display. */
  items?: string;
  /** A branch or if case's `condition`: the test as written (`steps.assess.risk === 'high'`), for display. */
  groups?: {
    label: string;
    description?: string;
    condition?: string;
    nodes: OutlineNode[];
    output?: true;
  }[];
}
/** What the app stores about a workflow as its index (spec B.7). It is not what runs. */
export interface Manifest {
  /** The workflow's name: its folder's name, when the project was loaded (`identify`, `loadProject`). */
  name?: string;
  /** A parser or an extractor (`createParser`, `createExtractor`). Absent: a workflow. */
  documentKind?: DocumentKind;
  description?: string;
  /** JSON Schema of the input. */
  inputSchema: unknown;
  /** JSON Schema of the declared output. */
  outputSchema?: unknown;
  triggers: NormalizedTriggers;
  /** Every variable a step of the workflow (or of a workflow it runs inline) lists in `env`. */
  env: string[];
  /** Whether a whole run that fails is tried again. */
  retry?: Retry;
  /** The default `retry` of every step that declares none, for a step type that is safe to replay. */
  stepRetry?: Retry;
  /** The whole run's limit, in milliseconds. */
  timeout?: number;
  /** The timeout of every step that declares none, in milliseconds. */
  stepTimeout?: number;
  /** The provider id for ai steps that pick none (`createWorkflow({ model })`). */
  model?: string;
  /** The evaluator plan, the same shape an agent compiles to (`.defineEvaluator()` ... `.defineEvalPass()`). */
  evaluation?: CompiledEvaluation;
  /** The source text of the evaluator callbacks and a custom pass rule, for display (`evaluationCode`). */
  evaluationCode?: EvaluationCode;
  enabled: boolean;
  outline: OutlineNode[];
  /**
   * The fields `.output()` returns, each as a template of what it reads (`{{ steps.summarize.output.overview }}`),
   * when it returns an object the preview can follow. For display, next to the declared `output` schema.
   */
  outputFields?: Record<string, string>;
}
export interface BuiltWorkflow {
  kind: 'workflow';
  readonly documentKind?: DocumentKind;
  head: Head;
  body: Body;
  /** The registered evaluators and, once closed, the pass rule; callbacks included. Absent without evaluators. */
  readonly evaluation?: EvaluationState;
  describe(): Manifest;
  run(input: unknown, options?: EngineOptions): Promise<RunResult>;
}

/** A setting's value as the outline shows it: plain data, a selector previewed, or nothing when not followed. */
function plain(value: unknown): unknown {
  if (typeof value === 'function') value = previewSelector(value as (ctx: unknown) => unknown);
  if (typeof value === 'function' || value === undefined) return undefined;
  try {
    return wire(value, 'settings');
  } catch {
    return undefined;
  }
}
/** The target as the outline shows it. Nothing runs: a target picked by code is "(chosen at run time)". */
function targetLabel(n: Extract<Node, { kind: 'invoke' }>): string {
  if (n.agent !== undefined)
    return typeof n.agent === 'string' ? n.agent : (agentName(n.agent) ?? '(an agent)');
  const t = n.workflow;
  return isWorkflow(t)
    ? (nameOf(t) ?? (n.document ? privateLabel(n.document.kind) : '(a workflow of this project)'))
    : typeof t === 'string'
      ? t
      : '(chosen at run time)';
}
const describeField = (d: string | undefined) => (d ? { description: d } : {});
/** A step type's output as JSON Schema for the outline; nothing when it cannot be expressed. */
function stepOutputSchema(schema: z.ZodType): unknown {
  try {
    return toJsonSchema(schema);
  } catch {
    return undefined;
  }
}
/**
 * The output schema of what an invoke runs, so the canvas types the step without looking the target up: an
 * agent's as the build compiles it into `agent.json`, a workflow of this project's as its manifest declares
 * it. Nothing for a target picked by code, a workflow of another project, or one without a declared output.
 */
function invokeOutputSchema(n: Extract<Node, { kind: 'invoke' }>): { outputSchema?: unknown } {
  if (n.agent !== undefined) {
    const agent = typeof n.agent === 'string' ? agentByName(n.agent.split('@')[0]!) : n.agent;
    const schema = isAgent(agent)
      ? (agent as { outputSchema?: DefinitionSchema }).outputSchema
      : undefined;
    if (schema === undefined) return {};
    try {
      return { outputSchema: compileSchema(schema, 'outputSchema') };
    } catch {
      return {};
    }
  }
  const target = isWorkflow(n.workflow)
    ? n.workflow
    : typeof n.workflow === 'string' && !n.workflow.includes('/')
      ? workflowByName(n.workflow.split('@')[0]!)
      : undefined;
  const schema = target?.head.outputSchema;
  if (!schema) return {};
  if (target.head.rawOutput) return { outputSchema: jsonSchemaOf(target.head.rawOutput) };
  try {
    return { outputSchema: toJsonSchema(schema) };
  } catch {
    return {};
  }
}
/** Longest condition the outline carries; a longer one is cut with an ellipsis. */
const CONDITION_MAX = 300;
/**
 * A case's test as the canvas shows it: the body of `when` as written, without its parameters
 * (`({ steps }) => steps.assess.risk === 'high'` is `steps.assess.risk === 'high'`). Display only; nothing runs.
 */
function conditionOf(when: unknown): { condition?: string } {
  if (typeof when !== 'function') return {};
  let text: string;
  try {
    text = Function.prototype.toString.call(when);
  } catch {
    return {};
  }
  const arrow = /^\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>\s*/.exec(text);
  let body = arrow ? text.slice(arrow[0].length) : text;
  // The bundler renames a parameter that clashes with another name (`input` becomes `input2`) and
  // writes `undefined` as `void 0`: show the names and words the author wrote.
  for (const [renamed, name] of (arrow?.[0] ?? '').matchAll(
    /\b(input|steps|env|runId|item|index)\d+\b/g
  ))
    body = body.replace(new RegExp(`\\b${renamed}\\b`, 'g'), name!);
  body = body.replace(/\bvoid 0\b/g, 'undefined');
  // `=> { return x; }` with a single return is that expression.
  const single = /^\{\s*return\s+([\s\S]*?);?\s*\}$/.exec(body);
  if (single && !/[;{}]/.test(single[1]!)) body = single[1]!;
  body = body.replace(/\s+/g, ' ').trim();
  if (!body || body.startsWith('[native code]')) return {};
  return {
    condition: body.length > CONDITION_MAX ? `${body.slice(0, CONDITION_MAX - 1)}…` : body,
  };
}
/** `.output()` as the end card lists it: each returned field and what it reads. */
function outputFieldsOf(b: Body): { outputFields?: Record<string, string> } {
  const value = b.output ? plain(b.output) : undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const fields = Object.entries(value as Record<string, unknown>).map(
    ([key, v]): [string, string] => [key, typeof v === 'string' ? v : JSON.stringify(v)]
  );
  return fields.length ? { outputFields: Object.fromEntries(fields) } : {};
}
function outline(b: Body): OutlineNode[] {
  return b.nodes.map((n): OutlineNode => {
    if (n.kind === 'invoke') {
      // A private definition has no manifest of its own for the compiler to check.
      const own =
        n.document && isWorkflow(n.workflow) && !nameOf(n.workflow)
          ? n.document.from === 'document'
            ? n.workflow.head.document?.fromDocument
            : n.workflow
          : undefined;
      return {
        id: n.id,
        kind: 'invoke',
        ...describeField(n.description),
        target: targetLabel(n),
        ...(n.version !== undefined ? { version: n.version } : {}),
        mode: n.agent !== undefined || n.version !== undefined ? 'child' : (n.mode ?? 'inline'),
        ...(n.document ? { document: n.document.kind } : {}),
        ...(n.timeout !== undefined ? { timeout: n.timeout } : {}),
        ...invokeOutputSchema(n),
        ...(own ? { groups: [{ label: targetLabel(n), nodes: outline(own.body) }] } : {}),
      };
    }
    if (n.kind === 'step') {
      const settings = n.type === 'code' && !n.custom ? undefined : plain(n.input);
      return {
        id: n.id,
        kind: 'step',
        type: n.custom ? `custom:${n.custom.name}` : n.type,
        ...describeField(n.description),
        ...(settings !== undefined ? { settings } : {}),
        ...(n.retry ? { retry: n.retry } : {}),
        ...((n.timeout ?? n.custom?.timeout) ? { timeout: n.timeout ?? n.custom?.timeout } : {}),
        ...(n.env?.length ? { env: n.env } : {}),
        ...(n.custom?.outputSchema
          ? { outputSchema: stepOutputSchema(n.custom.outputSchema) }
          : {}),
      };
    }
    if (n.kind === 'branch')
      return {
        id: n.id,
        kind: n.sugar ?? 'branch',
        ...describeField(n.description),
        groups: [
          ...n.cases.map((c) => ({
            label: c.id,
            ...describeField(c.description),
            ...conditionOf(c.when),
            nodes: outline(c.body),
          })),
          ...(n.otherwise ? [{ label: 'otherwise', nodes: outline(n.otherwise) }] : []),
        ],
      };
    if (n.kind === 'parallel')
      return {
        id: n.id,
        kind: 'parallel',
        ...describeField(n.description),
        groups: Object.entries(n.lanes).map(([label, body]) => ({
          label,
          ...describeField(body.description),
          nodes: outline(body),
          ...(body.output ? { output: true as const } : {}),
        })),
      };
    // What the loop goes over, written like a condition: a canvas otherwise says only "For each item".
    const items = conditionOf(n.items).condition;
    return {
      id: n.id,
      kind: 'forEach',
      ...describeField(n.description),
      ...(items ? { items } : {}),
      concurrency: n.concurrency,
      groups: [
        {
          label: 'do',
          nodes: outline(n.shape),
          ...(n.shape.output ? { output: true as const } : {}),
        },
      ],
    };
  });
}
const envOf = (b: Body, seen = new Set<Body>()): string[] => {
  if (seen.has(b)) return [];
  seen.add(b);
  return b.nodes.flatMap((n) =>
    n.kind === 'invoke'
      ? (n.mode ?? 'inline') === 'inline'
        ? (() => {
            // Inline, the target's steps run in this run with this run's variables: an imported workflow, or one
            // of this project named by name (no release pin; a pinned one runs as a child run of its own).
            const target = isWorkflow(n.workflow)
              ? n.workflow
              : typeof n.workflow === 'string' &&
                  n.version === undefined &&
                  splitPin(n.workflow).version === undefined
                ? workflowByName(n.workflow)
                : undefined;
            return target ? envOf(target.body, seen) : [];
          })()
        : []
      : n.kind === 'step'
        ? [...(n.env ?? n.custom?.env ?? [])]
        : n.kind === 'branch'
          ? [
              ...n.cases.flatMap((c) => envOf(c.body, seen)),
              ...(n.otherwise ? envOf(n.otherwise, seen) : []),
            ]
          : n.kind === 'parallel'
            ? Object.values(n.lanes).flatMap((l) => envOf(l, seen))
            : envOf(n.shape, seen)
  );
};

/** Rethrow an evaluator chain mistake as the SDK's definition error. */
function definitionError<T>(fn: () => T): T {
  try {
    return fn();
  } catch (error) {
    if (error instanceof DefinitionError) throw error;
    throw new DefinitionError(error instanceof Error ? error.message : String(error));
  }
}

export function finish(
  head: Head,
  body: Body,
  evaluation: EvaluationState = EMPTY_EVALUATION
): BuiltWorkflow {
  const names = Object.keys(evaluation.evaluators);
  const built: BuiltWorkflow = {
    kind: 'workflow',
    ...(head.document ? { documentKind: head.document.kind } : {}),
    head,
    body,
    ...(names.length ? { evaluation } : {}),
    describe: () => {
      const name = nameOf(built);
      if (names.length && !evaluation.pass)
        throw new DefinitionError(
          `${name ? `${name}: ` : ''}Evaluation registration must end with defineEvalPass. After the last .defineEvaluator(...), add .defineEvalPass(weightedScore({ weights: { ${names.map((n) => `${JSON.stringify(n)}: 1`).join(', ')} }, threshold: 1 })) (weightedScore from '@eigenpal/automations').`
        );
      return {
        ...(name ? { name } : {}),
        ...(head.document ? { documentKind: head.document.kind } : {}),
        ...describeField(head.description),
        inputSchema: head.rawInput
          ? jsonSchemaOf(head.rawInput)
          : toJsonSchema(head.inputSchema, 'input'),
        ...(head.outputSchema
          ? {
              outputSchema: head.rawOutput
                ? jsonSchemaOf(head.rawOutput)
                : toJsonSchema(head.outputSchema),
            }
          : {}),
        triggers: head.triggers,
        env: [...new Set(envOf(body))].sort(),
        ...(head.retry !== undefined ? { retry: head.retry } : {}),
        ...(head.stepRetry !== undefined ? { stepRetry: head.stepRetry } : {}),
        ...(head.timeout !== undefined ? { timeout: head.timeout } : {}),
        ...(head.stepTimeout !== undefined ? { stepTimeout: head.stepTimeout } : {}),
        ...(head.model ? { model: head.model } : {}),
        ...(evaluation.pass
          ? { evaluation: definitionError(() => compileEvaluation(evaluation)) }
          : {}),
        ...(evaluation.pass && evaluationCode(evaluation)
          ? { evaluationCode: evaluationCode(evaluation) }
          : {}),
        enabled: head.enabled ?? true,
        outline: outline(body),
        ...outputFieldsOf(body),
      };
    },
    async run(input, options = {}) {
      const parsed = head.inputSchema.safeParse(input);
      if (!parsed.success)
        throw new DefinitionError(
          `The input does not fit the workflow: ${z.prettifyError(parsed.error).replace(/\n/g, '; ')}`
        );
      const result = await execute(body, head, parsed.data, options);
      if (result.state === 'succeeded' && head.outputSchema) {
        const checked = head.outputSchema.safeParse(result.output);
        if (!checked.success)
          throw new DefinitionError(
            `The output does not fit the declared output: ${z.prettifyError(checked.error).replace(/\n/g, '; ')}`
          );
        return { state: 'succeeded', output: checked.data };
      }
      return result;
    },
    // The evaluator chain of every automation kind (evaluation-chain.ts): each call returns a new workflow,
    // and the pass rule closes it.
    ...(evaluation.pass
      ? {}
      : {
          defineEvaluator: (name: string, input: EvaluatorInput<unknown>) =>
            finish(
              head,
              body,
              definitionError(() => addEvaluator(evaluation, name, input))
            ),
          ...(names.length
            ? {
                defineEvalPass: (pass: unknown) =>
                  finish(
                    head,
                    body,
                    definitionError(() => closeEvaluation(evaluation, pass))
                  ),
              }
            : {}),
        }),
  };
  return Object.freeze(built);
}

// ------------------------------------------------------------------- checks
const NAME = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
interface Shared {
  head: Head;
  ids: Set<string>;
  /** A loop body being built again for one element: its ids were checked at load time. */
  rebuild?: boolean;
}
function take(shared: Shared, id: unknown, what = 'Step'): string {
  if (typeof id !== 'string' || !NAME.test(id))
    throw new DefinitionError(
      `${what} id ${JSON.stringify(id)} must be a plain name (letters, digits, underscore), so that steps.<id> works. For example 'parseInvoice', not 'parse-invoice'.`
    );
  if (shared.ids.has(id))
    throw new DefinitionError(
      `${what} id "${id}" is already used in this workflow. Ids are unique in the whole file, so that a run row, an override and a Studio node each name exactly one step.`
    );
  shared.ids.add(id);
  return id;
}
const fn = (v: unknown, where: string): Fn => {
  if (typeof v !== 'function') throw new DefinitionError(`${where} must be a function.`);
  return v as Fn;
};
export function checkRetry(retry: unknown, where: string, option = 'retry'): Retry | undefined {
  if (retry === undefined) return undefined;
  if (retry === 'automatic' || retry === 'never') return retry;
  const n = (retry as { maxAttempts?: unknown } | null)?.maxAttempts;
  if (
    retry &&
    typeof retry === 'object' &&
    Object.keys(retry).length === 1 &&
    typeof n === 'number' &&
    Number.isInteger(n) &&
    n >= 1 &&
    n <= 10
  )
    return { maxAttempts: n };
  throw new DefinitionError(
    `${where}: ${option} is 'automatic', 'never' or { maxAttempts: 1 to 10 }; got ${JSON.stringify(retry)}.`
  );
}
const DAY_MS = 24 * 60 * 60_000;
/**
 * The longest `timeout` of a run, started on its own or by an `.invoke`: 30 days, the platform's limit
 * (`MAX_INVOKE_TIMEOUT_MS` in `@eigenpal/types`). Time waiting for a person does not count.
 */
const MAX_RUN_TIMEOUT_MS = 30 * DAY_MS;
/** The longest `timeout` of a step: a JavaScript timer holds just over 24 days, and fires at once when given more. */
const MAX_STEP_TIMEOUT_MS = 24 * DAY_MS;
export function checkTimeout(
  timeout: unknown,
  where: string,
  { option = 'timeout', max = MAX_STEP_TIMEOUT_MS }: { option?: string; max?: number } = {}
): number | undefined {
  if (timeout === undefined) return undefined;
  if (typeof timeout !== 'number' || !Number.isInteger(timeout) || timeout <= 0)
    throw new DefinitionError(
      `${where}: ${option} is a whole number of milliseconds above 0 (seconds(30), minutes(10)); got ${typeof timeout === 'number' ? timeout : JSON.stringify(timeout)}.`
    );
  if (timeout > max)
    throw new DefinitionError(
      `${where}: ${option} is at most ${max / DAY_MS} days (${max} ms); got ${timeout}. Time waiting for a person does not count.`
    );
  return timeout;
}
export function checkEnv(env: unknown, where: string): readonly string[] | undefined {
  if (env === undefined) return undefined;
  if (!Array.isArray(env))
    throw new DefinitionError(
      `${where}: env is a list of variable names, for example env: ['ERP_TOKEN'].`
    );
  for (const name of env)
    if (typeof name !== 'string' || !ENV_NAME.test(name))
      throw new DefinitionError(
        `${where}: variable ${JSON.stringify(name)} must be uppercase letters, digits and "_".`
      );
  return Object.freeze([...new Set(env as string[])]);
}
function checkDescription(d: unknown, where: string): string | undefined {
  if (d === undefined) return undefined;
  if (typeof d !== 'string') throw new DefinitionError(`${where}: description must be a string.`);
  return d;
}
function refuse(d: Record<string, unknown>, keys: string[], where: string, why: string): void {
  for (const k of keys)
    if (d[k] !== undefined)
      throw new DefinitionError(`${where}: ${k} is not accepted here. ${why}`);
}
/** What a loop body is given for `item` and `index` while the file is loaded: there is no element yet. */
function placeholder(loop: string, name: string): unknown {
  const stop = () => {
    throw new DefinitionError(
      `Loop "${loop}": ${name} was read while the workflow was being loaded, when there is no element yet. Read it inside a callback, for example input: () => ({ text: ${name}.description }).`
    );
  };
  // While a selector is previewed for the outline, the element is a stand-in named like the canvas names it.
  const preview = () => standIn(name) as Record<PropertyKey, unknown>;
  return new Proxy(function () {}, {
    get: (_t, p) => (p === 'then' ? undefined : isPreviewing() ? preview()[p] : stop()),
    apply: () => (isPreviewing() ? (preview() as unknown as () => unknown)() : stop()),
    has: stop,
    ownKeys: stop,
    getPrototypeOf: stop,
  });
}

// ------------------------------------------------------------------- builder
export interface StepDef {
  id: string;
  type: unknown;
  input?: unknown;
  execute?: Fn;
  retry?: Retry;
  timeout?: number;
  env?: readonly string[];
  description?: string;
}
export interface CaseDef {
  id: string;
  when: unknown;
  then: Fn;
  description?: string;
}
/** What `.invoke()` takes; anything else (`execution: 'child'`) is refused rather than ignored. */
const INVOKE_OPTIONS = [
  'id',
  'workflow',
  'agent',
  'version',
  'mode',
  'wait',
  'timeout',
  'tags',
  'maxTurns',
  'input',
  'description',
] as const satisfies readonly (keyof InvokeDef)[];
export interface InvokeDef {
  id: string;
  workflow?: unknown;
  agent?: unknown;
  version?: string;
  mode?: 'inline' | 'child';
  wait?: boolean;
  timeout?: number;
  tags?: unknown;
  maxTurns?: number;
  input?: unknown;
  description?: string;
}
/** What `.parse()` and `.extract()` take. */
const DOCUMENT_CALL_OPTIONS = {
  parser: ['id', 'parser', 'files', 'timeout', 'tags', 'description'],
  extractor: ['id', 'extractor', 'files', 'document', 'timeout', 'tags', 'description'],
} as const;
export interface DocumentCallDef {
  id: string;
  parser?: unknown;
  extractor?: unknown;
  files?: unknown;
  document?: unknown;
  timeout?: number;
  tags?: unknown;
  description?: string;
}
export interface BuiltFlow {
  kind: 'flow';
  nodes: readonly Node[];
  step(d: StepDef): BuiltFlow;
  branch(d: { id: string; cases: Fn; description?: string }): BuiltFlow;
  if(d: { id: string; when: unknown; then: Fn; otherwise?: Fn; description?: string }): BuiltFlow;
  forEach(d: {
    id: string;
    items: unknown;
    concurrency?: number;
    do: Fn;
    description?: string;
  }): BuiltFlow;
  invoke(d: InvokeDef): BuiltFlow;
  parse(d: DocumentCallDef): BuiltFlow;
  extract(d: DocumentCallDef): BuiltFlow;
  parallel(d: { id: string; lanes: Fn; description?: string }): BuiltFlow;
  output(pick: Fn): BuiltWorkflow;
}

export function start(head: Head): BuiltFlow {
  return makeFlow({ head, ids: new Set() }, []);
}
/** The body an arm, a lane or a loop described: a chain, or a chain ended with .output(pick). */
function bodyOf(result: unknown, where: string, mayPick: boolean): Body {
  const r = result as
    { kind?: string; nodes?: Node[]; body?: Body; evaluation?: unknown } | undefined;
  if (r?.kind === 'workflow') {
    if (r.evaluation)
      throw new DefinitionError(
        `${where} defines evaluators. Evaluators score the whole workflow: chain .defineEvaluator(...) after the workflow's own .output(...).`
      );
    if (!mayPick)
      throw new DefinitionError(
        `${where} ends with .output(...). Only the workflow, a loop body and a lane of .parallel pick a value; a case adds its steps to the chain.`
      );
    return r.body!;
  }
  if (r?.kind !== 'flow')
    throw new DefinitionError(
      `${where} must return the chain it was given, with its steps added: (flow) => flow.step({ ... }).`
    );
  return { nodes: [...r.nodes!] };
}
const caseName = (owner: string, what: string, id: unknown, taken: string[]): string => {
  if (typeof id !== 'string' || !NAME.test(id) || id === 'otherwise' || id === 'none')
    throw new DefinitionError(
      `A ${what} of "${owner}" needs an id that is a plain name (and not "otherwise" or "none"); got ${JSON.stringify(id)}.`
    );
  if (taken.includes(id))
    throw new DefinitionError(`"${owner}" has two ${what}s with the id "${id}".`);
  return id;
};
const endsInFail = (nodes: readonly Node[]): string | undefined => {
  const last = nodes.at(-1);
  return last?.kind === 'step' && last.type === 'fail' ? last.id : undefined;
};

// Immutable: every call returns a new flow over a new list of nodes.
function makeFlow(shared: Shared, nodes: readonly Node[]): BuiltFlow {
  const add = (node: Node) => {
    const failed = endsInFail(nodes);
    if (failed)
      throw new DefinitionError(
        `"${node.id}" comes after the fail step "${failed}", so it can never run. Put the fail step inside an .if, or remove what follows it.`
      );
    return makeFlow(shared, [...nodes, node]);
  };
  const arm = (f: unknown, where: string, mayPick = false) =>
    bodyOf(fn(f, where)(makeFlow(shared, []) as never), where, mayPick);
  /** `.parse` and `.extract`: an invoke of a parser or an extractor, inline here or pinned in another project. */
  const documentCall = (kind: DocumentKind, d: DocumentCallDef): BuiltFlow => {
    const method = kind === 'parser' ? 'parse' : 'extract';
    const id = take(shared, d?.id, kind === 'parser' ? 'Parse' : 'Extract');
    const where = `.${method}({ id: '${id}' })`;
    for (const key of Object.keys(d))
      if (!(DOCUMENT_CALL_OPTIONS[kind] as readonly string[]).includes(key))
        throw new DefinitionError(
          `${where}: ${key} is not an option. The options are ${DOCUMENT_CALL_OPTIONS[kind].join(', ')}.`
        );
    const given = d[kind];
    const example = `import invoice from '../invoice/${kind}.ts', its name ('invoice'), or 'other-project/invoice@^2'`;
    const split = typeof given === 'string' ? splitPin(given) : undefined;
    if (split) {
      if (!/^[A-Za-z0-9_-]+(\/[A-Za-z0-9_-]+)?$/.test(split.target))
        throw new DefinitionError(`${where}: ${kind} is ${example}; got "${given}".`);
      const elsewhere = split.target.includes('/');
      if (!elsewhere && split.version !== undefined)
        throw new DefinitionError(
          `${where}: ${withArticle(kind)} of this project always runs this commit's version. Remove the @version.`
        );
      if (elsewhere && split.version === undefined)
        throw new DefinitionError(
          `${where}: "${given}" is in another project: pin a release, '${given}@^2' (${VERSION_HINT}).`
        );
      if (split.version !== undefined && !isVersionSelector(split.version))
        throw new DefinitionError(`${where}: ${notAVersion(split.version)}`);
    } else if (!isWorkflow(given) || given.head.document?.kind !== kind)
      throw new DefinitionError(
        `${where}: ${kind} is ${withArticle(kind)} made with ${kind === 'parser' ? 'createParser' : 'createExtractor'}() (${example}).`
      );
    const child = split?.version !== undefined;
    if ((d.files === undefined) === (d.document === undefined))
      throw new DefinitionError(
        kind === 'parser'
          ? `${where} needs files: a file, or a list of files in page order.`
          : `${where} needs exactly one of files (read and extract) and document (the output of a .parse step).`
      );
    const from = d.files !== undefined ? ('files' as const) : ('document' as const);
    if (child && from === 'document')
      throw new DefinitionError(
        `${where}: an extractor of another project reads the files itself, in a run of its own. Give it files.`
      );
    if (!child)
      refuse(
        d as never,
        ['timeout', 'tags'],
        where,
        `They are for ${withArticle(kind)} of another project, which runs as a child run.`
      );
    const timeout = checkTimeout(d.timeout, where, { max: MAX_RUN_TIMEOUT_MS });
    const picked = d[from];
    return add({
      kind: 'invoke',
      id,
      workflow: split ? split.target : given,
      ...(split?.version !== undefined ? { version: split.version } : {}),
      mode: child ? 'child' : 'inline',
      document: { kind, from },
      ...(timeout !== undefined ? { timeout } : {}),
      ...(d.tags !== undefined ? { tags: d.tags } : {}),
      ...(d.description !== undefined
        ? { description: checkDescription(d.description, where) }
        : {}),
      input: (ctx: unknown) => {
        const value = typeof picked === 'function' ? picked(ctx) : picked;
        if (from === 'document') return { document: value };
        return { files: Array.isArray(value) ? value : [value] };
      },
    });
  };
  const flow: BuiltFlow = {
    kind: 'flow',
    nodes,
    step(d) {
      const id = take(shared, d?.id);
      const where = `Step "${id}"`;
      const common = {
        ...(d.description !== undefined
          ? { description: checkDescription(d.description, where) }
          : {}),
        ...(d.retry !== undefined ? { retry: checkRetry(d.retry, where) } : {}),
        ...(d.timeout !== undefined ? { timeout: checkTimeout(d.timeout, where) } : {}),
      };
      const t = d.type as { kind?: string } | string;
      if (t === 'code') {
        if (typeof d.execute !== 'function')
          throw new DefinitionError(
            `Code step "${id}" needs an execute function: execute: ({ steps }) => ...`
          );
        if (d.input !== undefined)
          throw new DefinitionError(
            `Code step "${id}" has an input. A code step reads input and steps inside execute: execute: ({ input, steps }) => ...`
          );
        const env = checkEnv(d.env, where);
        return add({
          kind: 'step',
          id,
          type: 'code',
          execute: d.execute,
          ...(env ? { env } : {}),
          ...common,
        });
      }
      if (typeof t === 'object' && t?.kind === 'step_type') {
        refuse(
          d as never,
          ['execute', 'env'],
          where,
          'A step type made with createStep() declares them itself: put them in its createStep({ ... }), and pass run values through input.'
        );
        if (d.input === undefined) throw new DefinitionError(`${where} needs an input.`);
        return add({
          kind: 'step',
          id,
          type: 'code',
          custom: t as CustomStep,
          input: d.input,
          ...common,
        });
      }
      if (typeof t === 'object' && t?.kind === 'workflow')
        throw new DefinitionError(
          `${where}: to run another workflow, use .invoke({ id: '${id}', workflow, input }).`
        );
      if (isAgent(t))
        throw new DefinitionError(
          `${where}: to run an agent, use .invoke({ id: '${id}', agent, input }).`
        );
      if (typeof t !== 'string')
        throw new DefinitionError(
          `${where}: type must be the name of a platform step, 'code', or a step type made with createStep().`
        );
      if (!isKnownStepType(t)) {
        const now = FORMER_NAMES[t];
        throw new DefinitionError(
          `${where}: there is no step type "${t}".${now ? ` It is ${now.startsWith('.') || now.includes(' ') ? now : `'${now}'`} now.` : ''}`
        );
      }
      if (typeof d.execute === 'function')
        throw new DefinitionError(
          `${where}: only a code step has execute. A ${t} step is given input.`
        );
      if (d.input === undefined) throw new DefinitionError(`${where} needs an input.`);
      if (t === 'fail' && (d.retry !== undefined || d.env !== undefined))
        throw new DefinitionError(`${where}: a fail step is never retried and reads no variables.`);
      const reason = t === 'fail' ? (d.input as { reason?: unknown } | null)?.reason : undefined;
      const problem = typeof reason === 'string' ? reasonProblem(reason) : null;
      if (problem) throw new DefinitionError(`${where}: ${problem}`);
      if (isRawJsonSchema(d.input) || d.input instanceof z.ZodType)
        throw new DefinitionError(`${where}: input is the step's settings object, not a schema.`);
      const env = checkEnv(d.env, where);
      return add({
        kind: 'step',
        id,
        type: t,
        input: d.input,
        ...(env ? { env } : {}),
        ...common,
      } as StepNode);
    },
    // .branch({ id, cases: (b) => b.case(...).case(...).otherwise(...) }): the cases are built inside the branch.
    branch(d) {
      const id = take(shared, d?.id, 'Branch');
      refuse(
        d as never,
        ['timeout', 'retry'],
        `Branch "${id}"`,
        'A block takes as long as its steps; set them on the steps.'
      );
      const node: Extract<Node, { kind: 'branch' }> = {
        kind: 'branch',
        id,
        cases: [],
        ...(d.description !== undefined
          ? { description: checkDescription(d.description, `Branch "${id}"`) }
          : {}),
      };
      let closed = false;
      const builder = {
        case(c: CaseDef) {
          if (closed)
            throw new DefinitionError(
              `Branch "${id}": .case(...) after .otherwise(...). The otherwise comes last.`
            );
          const caseId = caseName(
            id,
            'case',
            c?.id,
            node.cases.map((x) => x.id)
          );
          const entry: CaseNode = {
            id: caseId,
            when: fn(c.when, `${id}.${caseId}.when`),
            body: arm(c.then, `Case "${caseId}" of "${id}"`),
          };
          if (c.description !== undefined)
            entry.description = checkDescription(c.description, `Case "${caseId}"`);
          node.cases.push(entry);
          return builder;
        },
        otherwise(o: { then: Fn; description?: string }) {
          if (!node.cases.length)
            throw new DefinitionError(`Branch "${id}" has an otherwise but no cases.`);
          if (closed) throw new DefinitionError(`Branch "${id}" has two otherwise.`);
          node.otherwise = arm(o?.then, `${id}.otherwise`);
          if (o.description !== undefined)
            node.otherwise.description = checkDescription(o.description, `${id}.otherwise`);
          closed = true;
          return builder;
        },
      };
      const back = fn(d.cases, `${id}.cases`)(builder as never);
      if (back !== builder)
        throw new DefinitionError(
          `Branch "${id}": cases must return the cases it was given, for example cases: (b) => b.case({ ... }).otherwise({ ... }).`
        );
      if (!node.cases.length)
        throw new DefinitionError(
          `Branch "${id}" has no cases. Add one: cases: (b) => b.case({ id, when, then }).`
        );
      return add(node);
    },
    // `if` is a branch with one case, whose id is "then".
    if(d) {
      const id = take(shared, d?.id, 'Branch');
      refuse(
        d as never,
        ['timeout', 'retry'],
        `If "${id}"`,
        'A block takes as long as its steps; set them on the steps.'
      );
      return add({
        kind: 'branch',
        id,
        sugar: 'if',
        ...(d.description !== undefined
          ? { description: checkDescription(d.description, `If "${id}"`) }
          : {}),
        cases: [{ id: 'then', when: fn(d.when, `${id}.when`), body: arm(d.then, `${id}.then`) }],
        ...(d.otherwise ? { otherwise: arm(d.otherwise, `${id}.otherwise`) } : {}),
      });
    },
    // One loop. concurrency 1 (the default): one element at a time, in order, and an element that waits holds the
    // ones after it. More than 1: that many at once, and an element that waits gives its place to the next one.
    forEach(d) {
      const id = take(shared, d?.id, 'Loop');
      refuse(
        d as never,
        ['timeout', 'retry'],
        `Loop "${id}"`,
        'A block takes as long as its steps; set them on the steps.'
      );
      const body = fn(d.do, `${id}.do`) as (
        flow: unknown,
        item: unknown,
        index: unknown
      ) => unknown;
      if (d.items === undefined) throw new DefinitionError(`Loop "${id}" needs items.`);
      const concurrency = d.concurrency ?? 1;
      if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 50)
        throw new DefinitionError(`Loop "${id}": concurrency must be a whole number from 1 to 50.`);
      const shape = shared.rebuild
        ? { nodes: [] }
        : bodyOf(
            body(makeFlow(shared, []), placeholder(id, 'item'), placeholder(id, 'index')),
            `The body of loop "${id}"`,
            true
          );
      const build = (item: unknown, index: number) =>
        bodyOf(
          body(makeFlow({ head: shared.head, ids: new Set(), rebuild: true }, []), item, index),
          `The body of loop "${id}"`,
          true
        );
      return add({
        kind: 'forEach',
        id,
        items: d.items,
        concurrency,
        shape,
        build,
        ...(d.description !== undefined
          ? { description: checkDescription(d.description, `Loop "${id}"`) }
          : {}),
      });
    },
    // Run another workflow or an agent (spec B.4).
    invoke(d) {
      const id = take(shared, d?.id, 'Invoke');
      const where = `Invoke "${id}"`;
      for (const key of Object.keys(d))
        if (!INVOKE_OPTIONS.includes(key as never))
          throw new DefinitionError(
            key === 'execution'
              ? `${where}: execution is not an option. Write mode: 'child' to run the workflow as a run of its own, or mode: 'inline' (the default) to run its steps inside this run.`
              : `${where}: ${key} is not an option. The options are ${INVOKE_OPTIONS.join(', ')}.`
          );
      if ((d.workflow === undefined) === (d.agent === undefined))
        throw new DefinitionError(`${where} needs exactly one of workflow and agent.`);
      const toAgent = d.agent !== undefined;
      // A pin of a workflow of another project, in the target ('other-project/billing@^2') or beside it
      // (version: '^2'). Both forms give the same node. A workflow or an agent of this project takes none.
      const named = toAgent ? d.agent : d.workflow;
      const split = typeof named === 'string' ? splitPin(named) : undefined;
      if (d.version !== undefined) {
        if (toAgent)
          throw new DefinitionError(
            `${where}: an agent of this project always runs this commit's version, so it takes no version.`
          );
        if (typeof d.version !== 'string' || !d.version.trim())
          throw new DefinitionError(`${where}: version is a string: ${VERSION_HINT}.`);
        if (split?.version !== undefined)
          throw new DefinitionError(
            `${where}: "${named}" already names a version. Give it once: in the target or in version.`
          );
      }
      const version = split?.version ?? d.version;
      if (version !== undefined && !toAgent) {
        if (typeof named === 'function')
          throw new DefinitionError(
            `${where}: a target the code picks names its version itself: ({ input }) => \`other-project/billing@^2\`.`
          );
        if (!isOtherWorkflow(split?.target ?? ''))
          throw new DefinitionError(`${where}: ${SAME_PROJECT_PIN}.`);
        if (!isVersionSelector(version))
          throw new DefinitionError(`${where}: ${notAVersion(version)}`);
      }
      // An agent runs at the commit the workflow runs at: the project is released as a whole.
      const target = split ? split.target : named;
      if (toAgent && version !== undefined)
        throw new DefinitionError(`${where}: ${SAME_PROJECT_AGENT_PIN}.`);
      if (toAgent) {
        if (typeof target === 'string' ? !AGENT_NAME.test(target) : !isAgent(target))
          throw new DefinitionError(
            `${where}: agent is an imported agent or its name: 'contract-reviewer'.`
          );
        refuse(
          d as never,
          ['mode', 'wait'],
          where,
          'An agent always runs as a child run, and it is always awaited.'
        );
      } else {
        if (d.workflow === null)
          throw new DefinitionError(
            `${where}: workflow is null. If it is an import, two workflow files import each other.`
          );
        if (d.maxTurns !== undefined)
          throw new DefinitionError(`${where}: maxTurns is only for agents.`);
        if (d.mode !== undefined && d.mode !== 'inline' && d.mode !== 'child')
          throw new DefinitionError(`${where}: mode is 'inline' or 'child'.`);
        if (version !== undefined && d.mode === 'inline')
          throw new DefinitionError(
            `${where}: a pinned workflow runs the release it names as a child run. Remove mode: 'inline'.`
          );
        if (d.mode !== 'child' && version === undefined) {
          refuse(d as never, ['tags', 'timeout'], where, "It is only for mode: 'child'.");
          if (d.wait !== undefined)
            throw new DefinitionError(`${where}: wait is only for mode: 'child'.`);
          if (typeof target === 'string' && isOtherWorkflow(target))
            throw new DefinitionError(
              `${where}: "${target}" is in another project or named by its id, so its steps cannot run inside this run. Add mode: 'child'.`
            );
        }
      }
      const timeout = checkTimeout(d.timeout, where, { max: MAX_RUN_TIMEOUT_MS });
      if (d.maxTurns !== undefined && (!Number.isInteger(d.maxTurns) || d.maxTurns < 1))
        throw new DefinitionError(`${where}: maxTurns is a whole number above 0.`);
      return add({
        kind: 'invoke',
        id,
        ...(toAgent ? { agent: target } : { workflow: target }),
        ...(version !== undefined ? { version } : {}),
        // A pin runs as a child run whether or not mode says so: both forms give the same node.
        ...(version !== undefined && !toAgent
          ? { mode: 'child' as const }
          : d.mode
            ? { mode: d.mode }
            : {}),
        ...(d.wait !== undefined ? { wait: d.wait } : {}),
        ...(timeout !== undefined ? { timeout } : {}),
        ...(d.tags !== undefined ? { tags: d.tags } : {}),
        ...(d.maxTurns !== undefined ? { maxTurns: d.maxTurns } : {}),
        ...(d.description !== undefined
          ? { description: checkDescription(d.description, where) }
          : {}),
        input: d.input,
      });
    },
    parse: (d) => documentCall('parser', d),
    extract: (d) => documentCall('extractor', d),
    // .parallel({ id, lanes: (p) => p.lane({ id, do }).lane({ id, do }) })
    parallel(d) {
      const id = take(shared, d?.id, 'Parallel');
      refuse(
        d as never,
        ['timeout', 'retry'],
        `Parallel "${id}"`,
        'A block takes as long as its steps; set them on the steps.'
      );
      const lanes: Record<string, Body> = {};
      const builder = {
        lane(l: { id: string; do: Fn; description?: string }) {
          const name = caseName(id, 'lane', l?.id, Object.keys(lanes));
          const body = arm(l.do, `Lane "${name}" of "${id}"`, true);
          lanes[name] =
            l.description !== undefined
              ? { ...body, description: checkDescription(l.description, `Lane "${name}"`) }
              : body;
          return builder;
        },
      };
      const back = fn(d.lanes, `${id}.lanes`)(builder as never);
      if (back !== builder)
        throw new DefinitionError(
          `Parallel "${id}": lanes must return the lanes it was given, for example lanes: (p) => p.lane({ ... }).lane({ ... }).`
        );
      if (Object.keys(lanes).length < 2)
        throw new DefinitionError(`Parallel "${id}" needs at least two lanes.`);
      return add({
        kind: 'parallel',
        id,
        lanes,
        ...(d.description !== undefined
          ? { description: checkDescription(d.description, `Parallel "${id}"`) }
          : {}),
      });
    },
    output(pick) {
      return finish(shared.head, { nodes: [...nodes], output: fn(pick, 'output') });
    },
  };
  return flow;
}

const HEAD_OPTIONS = [
  'description',
  'inputSchema',
  'outputSchema',
  'triggers',
  'retry',
  'stepRetry',
  'timeout',
  'stepTimeout',
  'model',
  'enabled',
];

/** The checked options of `${fn}({...})`. */
export function checkHead(o: Record<string, unknown>, fn = 'createWorkflow'): Head {
  if (!o || typeof o !== 'object')
    throw new DefinitionError(`${fn}() takes an options object: ${fn}({ ... }).`);
  if (o.evaluation !== undefined)
    throw new DefinitionError(
      `${fn}({ evaluation }) is not an option. Chain evaluators after .output(...), as an agent does: .defineEvaluator(name, exactDiff({ ... })).defineEvalPass(weightedScore({ ... })).`
    );
  for (const k of ['id', 'version', 'triggerMethods', 'name', 'kind'])
    if (o[k] !== undefined)
      throw new DefinitionError(
        `${fn}({ ${k} }) is not an option. The folder names the workflow and the commit is its version; triggers go in triggers.`
      );
  for (const k of Object.keys(o))
    if (o[k] !== undefined && !HEAD_OPTIONS.includes(k))
      throw new DefinitionError(
        `${fn}({ ${k} }) is not an option. The options are ${HEAD_OPTIONS.join(', ')}.`
      );
  if (o.inputSchema === undefined)
    throw new DefinitionError(
      `${fn}({ inputSchema }) is required: a zod object, inputSchema: z.object({ ... }), or jsonSchema({ ... }).`
    );
  const input = checkSchema(o.inputSchema, `${fn}({ inputSchema })`);
  const output =
    o.outputSchema === undefined
      ? undefined
      : checkSchema(o.outputSchema, `${fn}({ outputSchema })`);
  if (o.model !== undefined && typeof o.model !== 'string')
    throw new DefinitionError(
      `${fn}({ model }) is a provider id, for example "openai/gpt-6-luna".`
    );
  if (o.enabled !== undefined && typeof o.enabled !== 'boolean')
    throw new DefinitionError(`${fn}({ enabled }) is true or false.`);
  const retry = checkRetry(o.retry, `${fn}()`);
  const stepRetry = checkRetry(o.stepRetry, `${fn}()`, 'stepRetry');
  const timeout = checkTimeout(o.timeout, `${fn}()`, { max: MAX_RUN_TIMEOUT_MS });
  const stepTimeout = checkTimeout(o.stepTimeout, `${fn}()`, { option: 'stepTimeout' });
  return {
    inputSchema: input.parser,
    ...(input.raw ? { rawInput: input.raw } : {}),
    ...(o.description !== undefined
      ? { description: checkDescription(o.description, `${fn}()`) }
      : {}),
    ...(output ? { outputSchema: output.parser } : {}),
    ...(output?.raw ? { rawOutput: output.raw } : {}),
    triggers: normalizeTriggers(`${fn}()`, o.triggers, fieldsOf(o.inputSchema)),
    ...(retry !== undefined ? { retry } : {}),
    ...(stepRetry !== undefined ? { stepRetry } : {}),
    ...(timeout !== undefined ? { timeout } : {}),
    ...(stepTimeout !== undefined ? { stepTimeout } : {}),
    ...(o.model !== undefined ? { model: o.model as string } : {}),
    ...(o.enabled !== undefined ? { enabled: o.enabled as boolean } : {}),
  };
}

export function stepType(def: Omit<CustomStep, 'kind' | 'name'> & { name?: string }): CustomStep {
  if (!def || typeof def.execute !== 'function')
    throw new DefinitionError('createStep needs an execute function.');
  if (!(def.inputSchema instanceof z.ZodType))
    throw new DefinitionError('createStep needs an inputSchema: a zod type.');
  if (def.outputSchema !== undefined && !(def.outputSchema instanceof z.ZodType))
    throw new DefinitionError('createStep({ outputSchema }) must be a zod type.');
  const name = def.name ?? (def.execute.name || 'step');
  const where = `createStep "${name}"`;
  const env = checkEnv(def.env, where);
  const retry = checkRetry(def.retry, where);
  const timeout = checkTimeout(def.timeout, where);
  return Object.freeze({
    kind: 'step_type' as const,
    name,
    inputSchema: def.inputSchema,
    ...(def.outputSchema ? { outputSchema: def.outputSchema } : {}),
    ...(env ? { env } : {}),
    ...(retry ? { retry } : {}),
    ...(timeout ? { timeout } : {}),
    execute: def.execute,
  });
}
