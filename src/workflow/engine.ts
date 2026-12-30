/**
 * The engine: it walks the tree a workflow chain built and runs it. Selectors and conditions are ordinary
 * functions over real values. A host (the worker, the CLI, a test) provides the platform steps and stores what
 * happened; the engine itself runs `code` steps, `createStep` types and `fail`.
 */
import { z } from 'zod';
import { NotDeterministicError, SelectorError, StepFailedError, Suspend } from './errors.js';
import { detailsProblem, reasonProblem } from './fail.js';
import type { Body, DocumentKind, Head, InvokeNode, Node, Retry, StepNode } from './nodes.js';

// ------------------------------------------------------------------ protocol
/** One step path the selector of a step read, `whole` when that step's output object was passed on unchanged. */
export interface StepRead {
  path: string;
  whole: boolean;
}
/** A platform step the host runs. */
export interface StepCall {
  runId: string;
  /** The step's place in the run: `book`, `lines[2].classify`, `vendor/lookup`. */
  path: string;
  id: string;
  type: string;
  /** The resolved settings: plain data, zod schemas as JSON Schema, `env` references as `{{ env.NAME }}`. */
  input: unknown;
  attempt: number;
  /** How many attempts the step may use in all. */
  maxAttempts: number;
  /** The same on every attempt of this step in this run. */
  idempotencyKey: string;
  /** The steps the selector read (spec B.8). */
  reads: StepRead[];
  /** The variables the step listed in `env`. The host fills in their references. */
  env: string[];
  /** Milliseconds, when the step sets a timeout or the workflow a `stepTimeout`. */
  timeout?: number;
  /**
   * The `defaultModel` of the workflow this step belongs to: the run's workflow, or for a step of a workflow
   * invoked inline, that workflow's own. Left out when it sets none.
   */
  defaultModel?: string;
  /**
   * The step belongs to a parser or an extractor: `ai.parse` is given `files` (a list, in order) instead of
   * `file`, `ai.extract` is given `document` (a parsed document) instead of `text`, and both answer with the
   * document output (`ParsedResult`, `Extraction`). Absent on every other step.
   */
  documentOutput?: true;
  /** The enclosing definition. An extractor's private parse is part of the extractor. */
  documentKind?: DocumentKind;
}
/** A request to start (or look up) a separate run of another workflow or of an agent. The host answers like a step. */
export interface InvokeCall {
  runId: string;
  path: string;
  id: string;
  kind: 'workflow' | 'agent';
  /** A workflow name (`vendor-check`, `billing/invoice-post` in another project) or an agent name. */
  target: string;
  /**
   * The version the call is pinned to (`'billing@^2'`, `version: '^2'`, `'reviewer@3'`): an exact release, a
   * range, a commit or `live`, as written. The host resolves it when the child starts: the newest release that
   * matches.
   */
  version?: string;
  input: unknown;
  wait: boolean;
  timeout: number;
  tags: string[];
  maxTurns?: number;
  idempotencyKey: string;
  /** `.parse` / `.extract`: what the target must be. The host refuses a target of another kind. */
  documentKind?: DocumentKind;
  /**
   * The target was picked at run time by a selector (`workflow: ({ input }) => ...`), not written in the step.
   * Whoever supplies the run's data may have chosen it, so the host never lends it the author's access.
   */
  pickedAtRunTime?: boolean;
}
export type StepResult = { output: unknown } | { suspend: string };
export type RunEvent =
  | { kind: 'step.reused'; path: string }
  | { kind: 'step.started'; path: string; type: string; attempt: number }
  | {
      kind: 'step.completed';
      path: string;
      type: string;
      attempt: number;
      output: unknown;
      /** For a `code` step: the steps it read, so the host can follow lineage through it (spec B.8). */
      reads?: StepRead[];
    }
  | {
      kind: 'step.failed';
      path: string;
      attempt: number;
      error: string;
      stack?: string;
      willRetry: boolean;
      statusCode?: number;
    }
  | { kind: 'step.suspended'; path: string; type: string; attempt: number; reason: string }
  | { kind: 'branch.decided'; path: string; decision: string }
  /** The case a branch took has run: the branch's row ends here, not when it decided. */
  | { kind: 'branch.completed'; path: string }
  /** A step inside a parallel block or a branch failed the run: the block failed with it (a wait is not a failure). */
  | { kind: 'block.failed'; path: string; type: 'parallel' | 'branch'; error: string }
  | { kind: 'loop.started'; path: string; count: number; concurrency: number }
  /** A parallel block starts its lanes, and later has every lane's value: the host keeps a row for the block. */
  | { kind: 'parallel.started'; path: string; lanes: string[] }
  | { kind: 'parallel.completed'; path: string }
  | {
      kind: 'invoke.started';
      path: string;
      mode: 'inline' | 'child';
      target: string;
      /** See {@link InvokeCall.pickedAtRunTime}. */
      pickedAtRunTime?: boolean;
    }
  | { kind: 'loop.completed'; path: string; output: unknown[] };
/** Everything the engine needs from outside. */
export interface Host {
  /** Run one platform step. Answer with its output, or say that the run must wait. */
  execute(call: StepCall): Promise<StepResult> | StepResult;
  /** Called before and after every step and for every decision. A durable host writes rows here. Throwing stops the run. */
  event?(e: RunEvent): Promise<void> | void;
  /** Start a child run (or an agent run), or answer with its output once it has finished. Asked again with the same key on every resume. */
  invoke?(call: InvokeCall): Promise<StepResult> | StepResult;
  /**
   * Tests: whether `invoke` answers this `.invoke` itself (a `mockServices` entry for its path, id or target).
   * Then a workflow of this project is not run inline: `invoke` gives its output, as for a child run.
   */
  answersInvoke?(call: { path: string; id: string; target: string }): boolean;
  /** The real values of the variables a code step listed in `env`. */
  variables?(
    names: readonly string[],
    path: string
  ): Promise<Record<string, string>> | Record<string, string>;
}
/** What `workflow.run(input, options)` takes. */
export interface RunOptions {
  /** Recorded step outputs by step path (`book`, `lines[2].classify`): those steps do not run. */
  steps?: Record<string, unknown>;
  /** The platform services: what `mockServices()` gives. */
  services?: Host;
  runId?: string;
}
/** Internal: what the runner adds when it resumes a run. Not part of the public SDK. */
export interface EngineOptions extends RunOptions {
  /**
   * The highest attempt number each step path has started (the host counts them from its rows, interrupted ones
   * included): the next attempt of the step takes the number after it.
   */
  attempts?: Record<string, number>;
  /**
   * Of those attempts, how many per step path the infrastructure interrupted (the worker restarted or lost its
   * lease, the sandbox was reclaimed). They are not charged to the step's `retry`: only an error the step's
   * code threw, or its timeout, uses an attempt. The host bounds how often a step may be interrupted.
   */
  interrupted?: Record<string, number>;
  /** Branch and invoke decisions of earlier sessions. A recorded decision is used; its condition is not evaluated again. */
  decisions?: Record<string, string>;
  /** Loop lengths recorded by earlier sessions. A different length now stops the run. */
  counts?: Record<string, number>;
  /** Waits between two attempts of a step (the backoff). Tests pass one that does not wait. */
  sleep?: (ms: number) => Promise<void>;
}
/** How a run in this process ended: `succeeded` with its output, or `waiting` for these steps (a person, a timer, a child run). */
export type RunResult<O = unknown> =
  | { state: 'succeeded'; output: O }
  | { state: 'waiting'; waiting: { path: string; reason: string }[] };

export const noServices: Host = {
  execute(call) {
    throw Object.assign(
      new StepFailedError(
        call.path,
        `no service for ${call.type}. Give run() a stored output for "${call.path}", or options.services with a service for ${call.type}.`
      ),
      { retryable: false }
    );
  },
};

// ------------------------------------------------------------ which is which
/** What the engine needs of a built workflow. */
export interface EngineWorkflow {
  kind: 'workflow';
  head: Head;
  body: Body;
}
// A workflow's name is the name of its folder (`<folder>/<name>/workflow.ts`). The file does not say it, so the
// program that loads the project (the runner, the build, `loadProject`) tells the SDK once.
const workflowNames = new WeakMap<object, string>();
const workflowsByName = new Map<string, EngineWorkflow>();
const agentNames = new WeakMap<object, string>();
const agentsByName = new Map<string, object>();
/** Internal: tell the SDK the name of every workflow and agent of the project. */
export function identify(
  workflows: Record<string, EngineWorkflow>,
  agents: Record<string, object> = {}
): void {
  for (const [name, wf] of Object.entries(workflows)) {
    workflowNames.set(wf, name);
    workflowsByName.set(name, wf);
  }
  for (const [name, agent] of Object.entries(agents)) {
    agentNames.set(agent, name);
    agentsByName.set(name, agent);
  }
}
/** A workflow of this project by its name, once the program that loaded the project has called `identify`. */
export const workflowByName = (id: string): EngineWorkflow | undefined => workflowsByName.get(id);
/** An agent of this project by its name, once `identify` has named it. */
export const agentByName = (name: string): object | undefined => agentsByName.get(name);
export const nameOf = (wf: unknown): string | undefined =>
  wf && typeof wf === 'object' ? workflowNames.get(wf) : undefined;
export const isWorkflow = (v: unknown): v is EngineWorkflow =>
  !!v && typeof v === 'object' && (v as { kind?: string }).kind === 'workflow';
export const isAgent = (v: unknown): v is { kind: 'agent' } =>
  !!v && typeof v === 'object' && (v as { kind?: string }).kind === 'agent';
/** An imported agent's name: the folder it was loaded from. */
export function agentName(agent: unknown): string | undefined {
  return isAgent(agent) ? agentNames.get(agent) : undefined;
}
const WORKFLOW_ID = /^[A-Za-z0-9_-]+(\/[A-Za-z0-9_-]+)?$/;
export const AGENT_NAME = /^[A-Za-z0-9_-]+$/;
/**
 * An id the server minted for a workflow (`wf_...`) or an agent (`agent_...`, `awf_...` before 1.1), which
 * `.invoke` takes where it takes a name. A name is better in code: ids differ between environments. The
 * grammar is `isWorkflowIdRef` and `isAgentIdRef` of the platform's types.
 */
export const isWorkflowId = (ref: string): boolean =>
  /^wf_(?:[A-Za-z0-9_-]{21}|[0-9a-f]{40})$/.test(ref);
export const isAgentId = (ref: string): boolean =>
  /^(?:agent_[A-Za-z0-9]{21}|awf_[A-Za-z0-9_-]{21})$/.test(ref);
/** A workflow whose code is not part of this project's build: `project/name`, or its id. It runs as a child run. */
export const isOtherWorkflow = (target: string): boolean =>
  target.includes('/') || isWorkflowId(target);

// The version a pin of a workflow of another project names, in the platform's grammar
// (`parseWorkflowVersionSelector`; the parity test holds the two together): live, an exact release, a range
// or a commit sha, the one grammar of runs, reruns and the CLI.
const NUM = '(?:0|[1-9][0-9]*)';
const PRE = '(?:-[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)';
const PART = `${NUM}(?:\\.${NUM}(?:\\.${NUM}${PRE}?)?)?`;
const COMPARATOR = `(?:>=|<=|>|<|=)${PART}`;
const SELECTOR = new RegExp(
  [
    '^live$',
    '^[0-9a-f]{40}$',
    '^[0-9]+\\.[0-9]+\\.[0-9]+$',
    `^${NUM}(?:\\.${NUM})?$`,
    `^${NUM}(?:\\.${NUM})?\\.[x*]$`,
    `^[\\^~]${PART}$`,
    `^${COMPARATOR}(?: +${COMPARATOR})*$`,
  ].join('|')
);
export const VERSION_HINT =
  "an exact release ('2.1.0'), a range ('2', '^2', '~2.1', '>=1 <3'), a commit sha or 'live'";
/** Why `version` cannot be pinned: a version id and the old words get their own reason. */
export function notAVersion(version: string): string {
  if (version === 'latest' || version === 'main')
    return `"${version}" is not a version any more. Write 'live'.`;
  return /^(?:wfv_|wfh_|version_)/.test(version)
    ? `"${version}" is a version id, which only names a version in one environment, and code travels between environments. Pin a release instead: ${VERSION_HINT}.`
    : `"${version}" is not a version. Use ${VERSION_HINT}.`;
}
/** Whether `version` is a version a pin can name: live, a release, a range or a commit; never a version id. */
export function isVersionSelector(version: string): boolean {
  return SELECTOR.test(version);
}
export const SAME_PROJECT_PIN =
  "a workflow of this project always runs this commit's version: the project is built and versioned as a whole. Only a workflow of another project ('other-project/billing@^2') or one named by its id ('wf_...@^2') can be pinned";
export const SAME_PROJECT_AGENT_PIN =
  "an agent of this project always runs this commit's version: the project is built and versioned as a whole. Remove the version";
/** `'billing@^2'` to its target and version; a target without `@` has none. */
export function splitPin(target: string): { target: string; version?: string } {
  const at = target.indexOf('@');
  return at < 0 ? { target } : { target: target.slice(0, at), version: target.slice(at + 1) };
}
const MAX_INLINE_DEPTH = 16;

/** What an invoke step gives: the target's output, and the files its run produced. */
export const invoked = (output: unknown, files: unknown[] = []): Record<string, unknown> => ({
  output,
  files,
});

/** The step types that produce files, and the files in one of their outputs (as the worker counts a run's files). */
const FILE_PRODUCERS = new Set([
  'file.fillTemplate',
  'file.embedText',
  'file.crop',
  'file.readSheet',
  'file.writeSheet',
  'file.extractArchive',
  'file.merge',
]);
function filesIn(type: string, out: unknown): unknown[] {
  if (!FILE_PRODUCERS.has(type)) return [];
  const isFile = (v: unknown) =>
    !!v && typeof v === 'object' && typeof (v as { fileId?: unknown }).fileId === 'string';
  if (isFile(out)) return [out];
  if (!out || typeof out !== 'object') return [];
  const o = out as Record<string, unknown>;
  return [
    ...(isFile(o.file) ? [o.file] : []),
    ...(Array.isArray(o.regions)
      ? o.regions.map((r) => (r as { file?: unknown } | null)?.file).filter(isFile)
      : []),
  ];
}

// ------------------------------------------------------------- wire values
const RAW_SCHEMA = Symbol.for('eigenpal.jsonSchema');
/** A JSON Schema given by hand, typed as T: `schema: jsonSchema<Invoice>({ type: 'object', ... })`. */
export interface RawJsonSchema<T = unknown> {
  readonly [RAW_SCHEMA]: Record<string, unknown>;
  readonly __type?: T;
}
export function rawJsonSchema<T>(schema: Record<string, unknown>): RawJsonSchema<T> {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema))
    throw new TypeError('jsonSchema() takes a JSON Schema object.');
  return Object.freeze({ [RAW_SCHEMA]: schema }) as RawJsonSchema<T>;
}
export const jsonSchemaOf = (v: RawJsonSchema): Record<string, unknown> => v[RAW_SCHEMA];
export const isRawJsonSchema = (v: unknown): v is RawJsonSchema =>
  !!v && typeof v === 'object' && RAW_SCHEMA in v;

/**
 * Drop what zod adds that hand-written schemas never say: objects are open (extra keys pass through)
 * and integers carry no safe-integer bounds. The same as 0.25 compiled.
 */
function tidySchema(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(tidySchema);
  if (!value || typeof value !== 'object') return value;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    if (k === 'additionalProperties' && v === false) continue;
    if (k === 'minimum' && v === Number.MIN_SAFE_INTEGER) continue;
    if (k === 'maximum' && v === Number.MAX_SAFE_INTEGER) continue;
    out[k] = tidySchema(v);
  }
  return out;
}
/** A zod type as JSON Schema, as the worker reads it. */
export function toJsonSchema(
  schema: z.ZodType,
  io: 'input' | 'output' = 'output'
): Record<string, unknown> {
  const json = z.toJSONSchema(schema, { target: 'draft-7', io, unrepresentable: 'any' }) as Record<
    string,
    unknown
  >;
  delete json.$schema;
  return tidySchema(json) as Record<string, unknown>;
}
/**
 * A resolved step input as the host receives it: plain data, zod schemas as JSON Schema, dates as ISO strings, and
 * an object with a `toJSON` (a decimal, a URL) as what that gives, which is also what it is once stored.
 */
export function wire(value: unknown, where: string, asked = false): unknown {
  if (value instanceof z.ZodType) return toJsonSchema(value);
  if (isRawJsonSchema(value)) return value[RAW_SCHEMA];
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'function')
    throw new SelectorError(`${where} is a function. A platform step is given data.`);
  if (typeof value === 'bigint' || typeof value === 'symbol')
    throw new SelectorError(`${where} is a ${typeof value}, which is not JSON.`);
  if (typeof value === 'number' && !Number.isFinite(value))
    throw new SelectorError(`${where} is ${value}, which is not JSON.`);
  if (Array.isArray(value)) return value.map((v, i) => wire(v, `${where}[${i}]`));
  if (value && typeof value === 'object') {
    const { toJSON } = value as { toJSON?: unknown };
    // Asked once, as JSON.stringify does: an object may give itself, or another one like it.
    if (!asked && typeof toJSON === 'function') {
      let json: unknown;
      try {
        json = toJSON.call(value, '');
      } catch (error) {
        throw new SelectorError(`${where} cannot be turned into JSON: ${messageOf(error)}`);
      }
      return wire(json, where, true);
    }
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, v]) => v !== undefined)
        .map(([k, v]) => [k, wire(v, `${where}.${k}`)])
    );
  }
  return value;
}
function deepFreeze<T>(v: T): T {
  if (v && typeof v === 'object' && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const x of Object.values(v)) deepFreeze(x);
  }
  return v;
}
/** A place in an output for a message; a very deep one is cut. */
const placeOf = (at: string): string => (at.length > 200 ? `${at.slice(0, 200)}...` : at);
/**
 * Where `value` holds binary data, which `deepFreeze` cannot freeze. It looks where `deepFreeze` goes, but reads
 * no getter: an output is read once, when it is stored.
 */
function binaryIn(value: unknown, at: string, seen: Set<unknown>): string | undefined {
  if (!value || typeof value !== 'object' || seen.has(value) || Object.isFrozen(value))
    return undefined;
  seen.add(value);
  if (ArrayBuffer.isView(value) && (value as Uint8Array).length > 0)
    return `${placeOf(at)} is binary data (${value.constructor.name}), which is not JSON. Return it as text, for example base64`;
  for (const k of Object.keys(value)) {
    const v: unknown = Object.getOwnPropertyDescriptor(value, k)?.value;
    if (!v || typeof v !== 'object') continue;
    const found = binaryIn(v, Array.isArray(value) ? `${at}[${k}]` : `${at}.${k}`, seen);
    if (found) return found;
  }
  return undefined;
}
/** Where `value` holds what `JSON.stringify` refuses: a bigint, or an object inside itself. */
function refusedIn(value: unknown, at: string, inside: readonly unknown[]): string | undefined {
  if (typeof value === 'bigint')
    return typeof (BigInt.prototype as { toJSON?: unknown }).toJSON === 'function'
      ? undefined
      : `${placeOf(at)} is a bigint, which is not JSON. Return String(value) or Number(value)`;
  if (!value || typeof value !== 'object') return undefined;
  if (inside.includes(value))
    return `${placeOf(at)} refers back to an object it is part of, which is not JSON. Return only the fields you need`;
  const within = [...inside, value];
  const own = (value as { toJSON?: unknown }).toJSON;
  if (typeof own === 'function') return refusedIn(own.call(value, ''), at, within);
  for (const [k, v] of Object.entries(value)) {
    const found = refusedIn(v, Array.isArray(value) ? `${at}[${k}]` : `${at}.${k}`, within);
    if (found) return found;
  }
  return undefined;
}
/** Why `output` cannot be sent as JSON, or undefined when it can. Asked only once sending it has failed. */
export function notJson(output: unknown): string | undefined {
  try {
    JSON.stringify(output);
    return undefined;
  } catch (error) {
    let found: string | undefined;
    try {
      found = refusedIn(output, 'output', []);
    } catch {
      // A getter or a toJSON threw, or the output is too deep to search: the error of JSON.stringify says why.
    }
    return found ?? `output cannot be stored as JSON: ${messageOf(error)}`;
  }
}

// ---------------------------------------------------- variables (`env`)
/** A reference the worker fills in (spec C, decision 9): what a platform step's input holds on the wire. */
export const envReference = (name: string): string => `{{ env.${name} }}`;
export const ENV_NAME = /^[A-Z_][A-Z0-9_]*$/;
/**
 * Inside a selector `env.NAME` is a token only this process can write; `wire` turns it into `{{ env.NAME }}`.
 * The worker fills in every `{{ env.NAME }}` of a step's input, so the same text arriving as data (a
 * document, a webhook payload, a run input) would otherwise be filled in with the variable's value.
 */
// Made on first use, not at import: agent definitions load this module in a sandbox without `crypto`.
let envTokenState: { nonce: string; pattern: RegExp; changed: RegExp } | undefined;
function envTokens(): { nonce: string; pattern: RegExp; changed: RegExp } {
  if (!envTokenState) {
    const bytes = new Uint8Array(12);
    globalThis.crypto.getRandomValues(bytes);
    const nonce = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    envTokenState = {
      nonce,
      pattern: new RegExp(`\u0002${nonce}:([A-Za-z_][A-Za-z0-9_]*)\u0003`, 'g'),
      // What encoding leaves of a token: its nonce, or the nonce's base64 at each of the three offsets.
      changed: new RegExp(
        `${nonce}(?:(?::|%3A)([A-Za-z_][A-Za-z0-9_]*))?|${[0, 1, 2]
          .map((n) => btoa('-'.repeat(n) + nonce).slice(n && n + 1, 30))
          .join('|')}`,
        'i'
      ),
    };
  }
  return envTokenState;
}
const envToken = (name: string): string => `\u0002${envTokens().nonce}:${name}\u0003`;
const FOREIGN_ENV_REFERENCE = /\{\{\s*env\.[A-Za-z_][A-Za-z0-9_]*\s*\}\}/;
/**
 * A string of a platform step's input as it goes on the wire: tokens become references, and a reference in data is
 * refused. So is a token that was encoded: the worker could not fill it in, and would send it as it is.
 */
function wireString(value: string, where: string, declared: readonly string[]): string {
  const foreign = FOREIGN_ENV_REFERENCE.exec(value);
  if (foreign)
    throw new SelectorError(
      `${where} holds the text "${foreign[0]}", which the worker would fill in with a variable. Variables come from env.NAME (listed in the step's env), never from data such as a document or the run's input.`
    );
  if (!declared.length) return value;
  const { pattern, changed } = envTokens();
  const wired = value.replace(pattern, (_m, n: string) => envReference(n));
  const encoded = changed.exec(wired);
  if (encoded) {
    const names = declared.includes(encoded[1] ?? '') ? [encoded[1]] : declared;
    throw new SelectorError(
      `${where} changes the reference ${names.map((n) => `env.${n}`).join(' or ')}, for example with JSON.stringify, encodeURIComponent, new URL or base64. In a platform step it stands for a value that is filled in later, so the change would not reach that value. Use it whole or inside a template literal: give body an object instead of JSON.stringify, and keep a value that has to be encoded in the variable already encoded.`
    );
  }
  return wired;
}
/** A key of a platform step's input. The worker fills in values only, so a reference here would be sent as it is. */
function wireKey(key: string, where: string, declared: readonly string[]): string {
  const wired = wireString(key, `${where} (a key)`, declared);
  if (wired !== key)
    throw new SelectorError(
      `${where} uses the reference ${wired.replace(/\{\{ (env\.\w+) \}\}/g, '$1')} as a key. Only a value can hold a reference: write the key out.`
    );
  return wired;
}
/** A platform step's wired input with its `env` tokens as references (see {@link wireString}). */
function wireEnv(value: unknown, where: string, declared: readonly string[]): unknown {
  if (typeof value === 'string') return wireString(value, where, declared);
  if (Array.isArray(value)) return value.map((v, i) => wireEnv(v, `${where}[${i}]`, declared));
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [
        wireKey(k, where, declared),
        wireEnv(v, `${where}.${k}`, declared),
      ])
    );
  return value;
}
const PASS_THROUGH = new Set<PropertyKey>(['then', 'toJSON', 'constructor', 'valueOf', 'toString']);
/** `env` as a selector or a code step sees it: the declared names only, anything else is a mistake that is named. */
function envView(
  values: Record<string, string>,
  declared: readonly string[],
  where: string,
  kind: 'reference' | 'value' | 'none'
): Record<string, string> {
  const target = Object.freeze({ ...values });
  return new Proxy(target, {
    get(t, p, r) {
      if (typeof p !== 'string' || PASS_THROUGH.has(p)) return Reflect.get(t, p, r);
      if (Object.hasOwn(t, p)) return Reflect.get(t, p, r);
      if (kind === 'none')
        throw new SelectorError(
          `${where} read env.${p}. Only a step reads variables: list it in the step's env (env: ['${p}']).`
        );
      throw new SelectorError(
        `${where} read env.${p}, which the step does not list in env. Add it: env: [${[
          ...declared,
          p,
        ]
          .map((n) => `'${n}'`)
          .join(', ')}].`
      );
    },
  });
}

// ----------------------------------------------------- guards for selectors
let inSelector = 0;
let fetchGuarded = false;
/** Network calls in a selector are refused. Installed when the first run starts, not on import. */
function guardFetch(): void {
  if (fetchGuarded) return;
  fetchGuarded = true;
  const realFetch = globalThis.fetch;
  if (!realFetch) return;
  globalThis.fetch = ((...args: Parameters<typeof fetch>) => {
    if (inSelector)
      throw new SelectorError(
        'fetch was called inside a selector or a condition. Network calls belong in a step, where they are retried, logged and stored.'
      );
    return realFetch(...args);
  }) as typeof fetch;
}
/** Which step's code is running, so that a log line can name it, also when steps run at the same time. */
export interface RunningStep {
  getStore(): { path: string } | undefined;
  run<R>(store: { path: string }, fn: () => R): R;
}
/**
 * The step whose code is running now, for log lines. AsyncLocalStorage is taken with process.getBuiltinModule
 * (Node 22.3+, Bun), so that the SDK has no static Node import and type-checks without @types/node. Without it,
 * a store that only knows the step whose code started last.
 */
function makeRunning(): RunningStep {
  const builtin = (
    globalThis as {
      process?: {
        getBuiltinModule?: (
          id: string
        ) => { AsyncLocalStorage?: new () => RunningStep } | undefined;
      };
    }
  ).process?.getBuiltinModule?.('node:async_hooks');
  if (builtin?.AsyncLocalStorage) return new builtin.AsyncLocalStorage();
  let current: { path: string } | undefined;
  return {
    getStore: () => current,
    run(store, fn) {
      current = store;
      return fn();
    },
  };
}
export const running: RunningStep = makeRunning();

// --------------------------------------------------------------- the engine
interface Scope {
  steps: Record<string, unknown>;
  /** The run path of every step in `steps`. */
  paths: Record<string, string>;
  parent?: Scope;
}
/** The workflow being run at this point: the top one, or a workflow invoked inline. */
interface Frame {
  head: Head;
  input: unknown;
}
/**
 * How long an invoked child run may run when the `.invoke` sets no `timeout`, counted from when the child starts
 * running (time queued for capacity is bounded separately by the platform). An agent gets 30 minutes: the
 * platform stops an agent on its own after 20 active minutes, so this limit only ends an agent that is stuck,
 * never a normal multi-turn run; 5 minutes cut ordinary research agents short.
 */
export const DEFAULT_INVOKE_TIMEOUT_MS = 5 * 60_000;
export const DEFAULT_AGENT_INVOKE_TIMEOUT_MS = 30 * 60_000;
/** What `'automatic'` means: three attempts in all. */
const AUTOMATIC_ATTEMPTS = 3;
const attemptsOf = (retry: Retry): number =>
  retry === 'never' ? 1 : retry === 'automatic' ? AUTOMATIC_ATTEMPTS : retry.maxAttempts;
/**
 * How often a step may be tried when the step itself declares no `retry` (0.25's rules, kept as they were):
 * - nothing declared on the workflow either: once, every step type;
 * - the workflow's `retry` applies only to step types that are safe to replay: `web.read`, `email.send` (it is
 *   marked retryable only when the provider did not take the message), and `http.request` with GET or HEAD.
 *   A write over HTTP (POST, PUT, PATCH, DELETE), a step that writes files (`file.*`), an AI step (its provider
 *   calls retry inside the step), `review`, `wait` and a `code` step run once.
 * A `retry` on the step itself is always honoured: the author decided.
 */
const REPLAY_SAFE = new Set(['web.read', 'email.send']);
function defaultAttempts(type: string, workflowRetry: Retry | undefined, method: unknown): number {
  if (workflowRetry === undefined || type === 'code') return 1;
  const safe =
    REPLAY_SAFE.has(type) ||
    (type === 'http.request' &&
      (method === undefined ||
        (typeof method === 'string' && ['GET', 'HEAD'].includes(method.toUpperCase()))));
  return safe ? attemptsOf(workflowRetry) : 1;
}
/**
 * A step type that sends a write out of the platform, which an interrupted attempt may already have made:
 * `email.send` and `http.request` with a write method. Only these keep at-most-once on an interruption.
 */
function externalWrite(type: string, method: () => unknown): boolean {
  if (type === 'email.send') return true;
  if (type !== 'http.request') return false;
  const m = method();
  return !(m === undefined || (typeof m === 'string' && ['GET', 'HEAD'].includes(m.toUpperCase())));
}
/** Exponential backoff from 1 s, capped at 30 s, with jitter (as 0.25); a Retry-After the error carries is a floor. */
export function retryDelay(attempt: number, retryAfterMs?: number, random = Math.random): number {
  const base = Math.min(1_000 * 2 ** Math.max(0, attempt - 1), 30_000);
  const jittered = Math.max(0, Math.round(base * (0.75 + random() * 0.5)));
  return Math.max(jittered, retryAfterMs ?? 0);
}
const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function execute(
  body: Body,
  head: Head,
  input: unknown,
  options: EngineOptions
): Promise<RunResult> {
  guardFetch();
  const stored = options.steps ?? {};
  const host = options.services ?? noServices;
  const runId = options.runId ?? 'local';
  const emit = async (e: RunEvent) => {
    await host.event?.(e);
  };
  /** Emit the event that stores an output the project's code made. Gives the reason when it cannot be stored. */
  const emitOutput = async (
    e: Extract<RunEvent, { output: unknown }>
  ): Promise<string | undefined> => {
    let binary: string | undefined;
    try {
      binary = binaryIn(e.output, 'output', new Set());
    } catch {
      // Too deep to search, which is no reason to refuse it.
    }
    if (binary) return binary;
    try {
      await emit(e);
      return undefined;
    } catch (error) {
      const why = notJson(e.output);
      if (why === undefined) throw error;
      return why;
    }
  };
  const noEnv = (where: string) => envView({}, [], where, 'none');
  /** The files every step of this run produced, by step path: what an inline invoke gives as `files`. */
  const produced: { path: string; files: unknown[] }[] = [];
  const keepFiles = (path: string, type: string, out: unknown) => {
    const files = filesIn(type, out);
    if (files.length) produced.push({ path, files });
  };

  /** The steps visible from a scope; with `track`, every step that is read is recorded with its path. */
  function visible(scope: Scope, track?: Map<string, string>): Record<string, unknown> {
    const all: Record<string, unknown> = {};
    const paths: Record<string, string> = {};
    for (let s: Scope | undefined = scope; s; s = s.parent)
      for (const [k, v] of Object.entries(s.steps))
        if (!(k in all)) {
          all[k] = v;
          paths[k] = s.paths[k]!;
        }
    Object.freeze(all);
    if (!track) return all;
    return new Proxy(all, {
      get(t, p, r) {
        if (typeof p === 'string' && Object.hasOwn(paths, p)) track.set(p, paths[p]!);
        return Reflect.get(t, p, r);
      },
    });
  }
  /** A stored output for exactly this step, or (inside a loop) one given by the bare step id for every element. */
  const storedFor = (path: string, id: string): [boolean, unknown] =>
    Object.hasOwn(stored, path)
      ? [true, stored[path]]
      : path !== id && !path.includes('/') && Object.hasOwn(stored, id)
        ? [true, stored[id]]
        : [false, undefined];

  /** Run a selector or a condition: synchronously, on real values, with nothing to await. */
  function select(
    v: unknown,
    scope: Scope,
    frame: Frame,
    where: string,
    env?: Record<string, string>,
    track?: Map<string, string>
  ): unknown {
    if (typeof v !== 'function') return v;
    inSelector += 1;
    let out: unknown;
    try {
      out = (v as (ctx: unknown) => unknown)(
        Object.freeze({
          input: frame.input,
          steps: visible(scope, track),
          env: env ?? noEnv(where),
          runId,
        })
      );
    } catch (error) {
      if (error instanceof SelectorError) throw error;
      throw new SelectorError(`${where} threw: ${(error as Error).message}`);
    } finally {
      inSelector -= 1;
    }
    if (out && typeof (out as { then?: unknown }).then === 'function')
      throw new SelectorError(
        `${where} returned a promise. Selectors and conditions are synchronous; put the await in a code step.`
      );
    return out;
  }
  /** Which of the steps read were passed on whole: their output object appears unchanged in the value. */
  function readsOf(track: Map<string, string>, value: unknown, scope: Scope): StepRead[] {
    if (!track.size) return [];
    const outputs = new Map<unknown, string>();
    const all = visible(scope);
    for (const id of track.keys()) {
      const out = all[id];
      if (out && typeof out === 'object') outputs.set(out, id);
    }
    const whole = new Set<string>();
    const seen = new Set<unknown>();
    const walk = (v: unknown, depth: number) => {
      if (!v || typeof v !== 'object' || seen.has(v) || depth > 8 || v instanceof z.ZodType) return;
      seen.add(v);
      const id = outputs.get(v);
      if (id !== undefined) whole.add(id);
      for (const x of Object.values(v)) walk(x, depth + 1);
    };
    walk(value, 0);
    return [...track].map(([id, path]) => ({ path, whole: whole.has(id) }));
  }

  async function leaf(node: StepNode, scope: Scope, path: string, frame: Frame): Promise<unknown> {
    const [has, value] = storedFor(path, node.id);
    if (has) {
      await emit({ kind: 'step.reused', path });
      keepFiles(path, node.type, value);
      return deepFreeze(value);
    }
    if (node.type === 'fail') return fail(node, scope, path, frame);
    const isCode = node.type === 'code';
    const own = node.retry ?? node.custom?.retry;
    /** The `method` of an `http.request`, read only when a rule needs it. */
    const method = () =>
      (
        select(
          node.input,
          scope,
          frame,
          `${path}.input`,
          envView(
            Object.fromEntries((node.env ?? []).map((n) => [n, envToken(n)])),
            [...(node.env ?? [])],
            `${path}.input`,
            'reference'
          )
        ) as { method?: unknown } | null
      )?.method;
    const max =
      own !== undefined
        ? attemptsOf(own)
        : defaultAttempts(
            node.type,
            frame.head.stepRetry,
            node.type === 'http.request' && frame.head.stepRetry !== undefined
              ? method()
              : undefined
          );
    const timeout = node.timeout ?? node.custom?.timeout ?? frame.head.stepTimeout;
    const used = options.attempts?.[path] ?? 0;
    // Attempts the infrastructure interrupted keep their numbers, but the step's retries are not spent on them
    // (#2232: a deploy during a step failed the run). Not for a write the platform sends out that may have
    // reached the other side before the worker stopped (a POST, an email): only a `retry` of more than one
    // attempt on the step itself accepts sending it again. Otherwise (no step `retry`, even under the
    // workflow's, or a step `retry` of one attempt) the step fails rather than send twice.
    const interrupted = Math.min(used, options.interrupted?.[path] ?? 0);
    if (
      interrupted > 0 &&
      externalWrite(node.type, method) &&
      !(own !== undefined && attemptsOf(own) > 1)
    )
      throw Object.assign(
        new StepFailedError(
          path,
          `was interrupted while it ran (the worker stopped or lost the run), so it may or may not have been sent. ` +
            `It is not sent again, to avoid sending it twice; set a \`retry\` on the step to allow that`
        ),
        { retryable: false }
      );
    const free = interrupted;
    if (used - free >= max)
      throw new StepFailedError(
        path,
        `was interrupted on attempt ${used} and may run ${max} time${max === 1 ? '' : 's'}`
      );
    const names = [...(node.env ?? node.custom?.env ?? [])];
    for (let attempt = used + 1; ; attempt++) {
      await emit({ kind: 'step.started', path, type: node.type, attempt });
      const idempotencyKey = `${runId}:${path}`;
      let result: StepResult;
      /** The steps a code step read (its `steps`, or a `createStep` type's input selector). */
      let codeReads: StepRead[] | undefined;
      try {
        if (isCode) {
          const values = names.length ? await (host.variables?.(names, path) ?? {}) : {};
          for (const n of names)
            if (!(n in values))
              throw Object.assign(
                new StepFailedError(
                  path,
                  `needs the variable ${n}, which is not defined for this workflow`
                ),
                { retryable: false }
              );
          const env = envView(
            Object.fromEntries(names.map((n) => [n, values[n]!])),
            names,
            path,
            'value'
          );
          const abort = new AbortController();
          const info = { runId, attempt, idempotencyKey, path, env, signal: abort.signal };
          const custom = node.custom;
          const track = new Map<string, string>();
          const work = running.run({ path }, async () => {
            if (custom) {
              const given = select(node.input, scope, frame, `${path}.input`, undefined, track);
              const parsed = custom.inputSchema.safeParse(given);
              if (!parsed.success)
                throw Object.assign(
                  new StepFailedError(
                    path,
                    `the input does not fit ${custom.name}: ${z.prettifyError(parsed.error).replace(/\n/g, '; ')}`
                  ),
                  { retryable: false }
                );
              const out = await (custom.execute as (c: unknown) => unknown)(
                Object.freeze({ input: parsed.data, ...info })
              );
              if (!custom.outputSchema) return out;
              // Output that does not fit fails the same way on every attempt: never tried again (as 0.25).
              const checked = custom.outputSchema.safeParse(out);
              if (!checked.success)
                throw Object.assign(
                  new StepFailedError(
                    path,
                    `the output does not fit ${custom.name}: ${z.prettifyError(checked.error).replace(/\n/g, '; ')}`
                  ),
                  { retryable: false }
                );
              return checked.data;
            }
            return (node.execute as (c: unknown) => unknown)(
              Object.freeze({ input: frame.input, steps: visible(scope, track), ...info })
            );
          });
          let timer: ReturnType<typeof setTimeout> | undefined;
          const output = await (timeout
            ? Promise.race([
                work,
                new Promise<never>((_, reject) => {
                  timer = setTimeout(() => {
                    abort.abort();
                    reject(new Error(`timed out after ${timeout} ms`));
                  }, timeout);
                }),
              ]).finally(() => clearTimeout(timer))
            : work);
          result = { output: output === undefined ? null : output };
          codeReads = readsOf(track, result.output, scope);
        } else {
          const track = new Map<string, string>();
          const env = envView(
            Object.fromEntries(names.map((n) => [n, envToken(n)])),
            names,
            `${path}.input`,
            'reference'
          );
          const selected = select(node.input, scope, frame, `${path}.input`, env, track);
          if (node.type === 'wait') checkWait(selected, path);
          const call: StepCall = {
            runId,
            path,
            id: node.id,
            type: node.type,
            input: wireEnv(wire(selected, `${path}.input`), `${path}.input`, names),
            attempt,
            maxAttempts: max + free,
            idempotencyKey,
            reads: readsOf(track, selected, scope),
            env: names,
            ...(timeout !== undefined ? { timeout } : {}),
            ...(frame.head.model ? { defaultModel: frame.head.model } : {}),
            ...(node.documentOutput
              ? { documentOutput: true as const, documentKind: frame.head.document?.kind }
              : {}),
          };
          result = await host.execute(call);
        }
      } catch (error) {
        const retryable =
          !(error instanceof SelectorError) &&
          (error as { retryable?: unknown } | null)?.retryable !== false;
        const willRetry = attempt - free < max && retryable;
        await emit({
          kind: 'step.failed',
          path,
          attempt,
          error: messageOf(error),
          stack: stackOf(error),
          willRetry,
        });
        if (!willRetry)
          throw error instanceof StepFailedError || error instanceof SelectorError
            ? error
            : new StepFailedError(path, messageOf(error), { cause: error });
        const after = (error as { retryAfterMs?: unknown } | null)?.retryAfterMs;
        await (options.sleep ?? realSleep)(
          retryDelay(attempt, typeof after === 'number' ? after : undefined)
        );
        continue;
      }
      if ('suspend' in result) {
        await emit({
          kind: 'step.suspended',
          path,
          type: node.type,
          attempt,
          reason: result.suspend,
        });
        throw new Suspend([{ path, reason: result.suspend }]);
      }
      const completed = {
        kind: 'step.completed' as const,
        path,
        type: node.type,
        attempt,
        output: result.output,
        ...(codeReads ? { reads: codeReads } : {}),
      };
      if (!isCode) await emit(completed);
      else {
        // It fails the same way on every attempt: never tried again.
        const error = await emitOutput(completed);
        if (error !== undefined) {
          await emit({ kind: 'step.failed', path, attempt, error, willRetry: false });
          throw new StepFailedError(path, error);
        }
      }
      keepFiles(path, node.type, result.output);
      return deepFreeze(result.output);
    }
  }

  /** `fail`: ends the run as failed with a business code. Never retried. */
  async function fail(node: StepNode, scope: Scope, path: string, frame: Frame): Promise<never> {
    const given = select(node.input, scope, frame, `${path}.input`) as
      { message?: unknown; statusCode?: unknown; reason?: unknown; details?: unknown } | undefined;
    const message = given?.message;
    const statusCode = given?.statusCode ?? 422;
    await emit({ kind: 'step.started', path, type: 'fail', attempt: 1 });
    if (typeof message !== 'string' || !message)
      throw new SelectorError(`${path}.input: a fail step needs a message (a string).`);
    if (
      typeof statusCode !== 'number' ||
      !Number.isInteger(statusCode) ||
      statusCode < 400 ||
      statusCode > 599
    )
      throw new SelectorError(`${path}.input: statusCode must be a whole number from 400 to 599.`);
    const reason = given?.reason ?? undefined;
    const details =
      given?.details == null ? undefined : wire(given.details, `${path}.input.details`);
    const problem =
      (reason === undefined ? null : reasonProblem(reason)) ??
      (details === undefined ? null : detailsProblem(details));
    if (problem) throw new SelectorError(`${path}.input: ${problem}`);
    await emit({
      kind: 'step.failed',
      path,
      attempt: 1,
      error: message,
      willRetry: false,
      statusCode,
    });
    // The event does not carry them: a step's error is shown and traced in more places than the run's.
    throw new StepFailedError(path, message, {
      statusCode,
      ...(reason === undefined ? {} : { reason: reason as string }),
      ...(details === undefined ? {} : { details: details as Record<string, unknown> }),
    });
  }

  /**
   * Run another workflow. Inline: its steps run in this run, under `<step>/`, and are stored, retried and resumed
   * like any other step. Child (and every agent): the host starts a separate run and this run waits for it.
   */
  async function invoke(
    node: InvokeNode,
    scope: Scope,
    path: string,
    frame: Frame
  ): Promise<unknown> {
    const [has, value] = storedFor(path, node.id);
    if (has) {
      await emit({ kind: 'step.reused', path });
      return deepFreeze(value);
    }
    // Which workflow, and how: decided once. A later session uses the recorded answer, also when code picks the target.
    let decided = options.decisions?.[path];
    if (decided === undefined) {
      const t = resolveTarget(node, select(node.workflow, scope, frame, `${path}.workflow`), path);
      // An agent and a pinned workflow always run as a child run: the code here is only the current commit's.
      const mode =
        t.kind === 'agent' || t.version !== undefined ? 'child' : (node.mode ?? 'inline');
      if (t.version !== undefined && node.mode === 'inline')
        throw new StepFailedError(
          path,
          `"${t.label}" is pinned to a release, and the code of a release is not part of this run. Remove mode: 'inline'.`
        );
      if (mode === 'inline' && !t.workflow)
        throw new StepFailedError(
          path,
          `"${t.label}" is not a workflow of this project, so its steps cannot run inside this run. Use mode: 'child' to start it as a run of its own.`
        );
      decided = `${mode}:${t.label}`;
      await emit({
        kind: 'invoke.started',
        path,
        mode,
        target: t.label,
        ...(typeof node.workflow === 'function' ? { pickedAtRunTime: true } : {}),
      });
    }
    const colon = decided.indexOf(':');
    const mode = decided.slice(0, colon) as 'inline' | 'child';
    const label = decided.slice(colon + 1);
    const given = select(node.input, scope, frame, `${path}.input`);
    // A test that mocks this invoke (by path, id or target) gets the mock, not the workflow's own steps.
    const mocked =
      mode === 'inline' && host.answersInvoke?.({ path, id: node.id, target: label }) === true;
    if (mode === 'inline' && !mocked) {
      const child = localTarget(node, label, path);
      if (!child)
        throw new NotDeterministicError(
          `${path}: an earlier session started "${label}" inline, and this version of the project does not have that workflow.`
        );
      if (path.split('/').length > MAX_INLINE_DEPTH)
        throw new StepFailedError(
          path,
          `workflows are nested more than ${MAX_INLINE_DEPTH} deep inline. Check for a workflow that invokes itself.`
        );
      const parsed = child.head.inputSchema.safeParse(given);
      if (!parsed.success)
        throw new StepFailedError(
          path,
          `the input does not fit "${label}": ${z.prettifyError(parsed.error).replace(/\n/g, '; ')}`
        );
      let out: unknown;
      try {
        out = await runBody(child.body, { steps: {}, paths: {} }, `${path}/`, {
          head: child.head,
          input: parsed.data,
        });
      } catch (error) {
        // A step of the inline workflow failed: so did this step, with that error (it is not "skipped").
        if (!(error instanceof Suspend) && !(error instanceof NotDeterministicError))
          await emit({
            kind: 'step.failed',
            path,
            attempt: 1,
            error: `"${label}" failed: ${messageOf(error)}`,
            willRetry: false,
          });
        throw error;
      }
      let value = out;
      if (child.head.outputSchema) {
        const checked = child.head.outputSchema.safeParse(out);
        if (!checked.success)
          throw new StepFailedError(
            path,
            `the output of "${label}" does not fit its declared output: ${z.prettifyError(checked.error).replace(/\n/g, '; ')}`
          );
        // The declared output as a child run gives it: with its defaults filled in.
        value = checked.data;
      }
      const prefix = `${path}/`;
      const output = node.document
        ? value
        : invoked(
            value,
            produced.filter((p) => p.path.startsWith(prefix)).flatMap((p) => p.files)
          );
      const refused = await emitOutput({
        kind: 'step.completed',
        path,
        type: 'invoke',
        attempt: 1,
        output,
      });
      if (refused !== undefined) throw new StepFailedError(path, refused);
      return deepFreeze(output);
    }
    if (!host.invoke)
      throw new StepFailedError(
        path,
        `"${label}" runs as a child run, which needs a host that can start runs.`
      );
    const used = options.attempts?.[path] ?? 0;
    const tags = select(node.tags, scope, frame, `${path}.tags`);
    const agent = node.agent !== undefined;
    const pin = splitPin(label);
    // A child run (or a test's mock) of a workflow of this project gets the input checked here, as an inline run
    // does: the platform checks it before it starts the child, so a test must not pass what the platform refuses.
    const own = agent || pin.version !== undefined ? undefined : localTarget(node, label, path);
    const fits = own?.head.inputSchema.safeParse(given);
    if (fits && !fits.success)
      throw new StepFailedError(
        path,
        `the input does not fit "${label}": ${z.prettifyError(fits.error).replace(/\n/g, '; ')}`
      );
    const call: InvokeCall = {
      runId,
      path,
      id: node.id,
      kind: agent ? 'agent' : 'workflow',
      target: pin.target,
      ...(pin.version !== undefined ? { version: pin.version } : {}),
      input: wire(given, `${path}.input`),
      wait: node.wait ?? true,
      timeout:
        node.timeout ?? (agent ? DEFAULT_AGENT_INVOKE_TIMEOUT_MS : DEFAULT_INVOKE_TIMEOUT_MS),
      tags:
        tags === undefined || tags === null
          ? []
          : Array.isArray(tags)
            ? tags.map(String)
            : [String(tags)],
      ...(node.maxTurns !== undefined ? { maxTurns: node.maxTurns } : {}),
      idempotencyKey: `${runId}:${path}`,
      ...(node.document ? { documentKind: node.document.kind } : {}),
      ...(typeof node.workflow === 'function' ? { pickedAtRunTime: true } : {}),
    };
    await emit({ kind: 'step.started', path, type: 'invoke', attempt: used + 1 });
    let result: StepResult;
    try {
      result = await host.invoke(call);
    } catch (error) {
      await emit({
        kind: 'step.failed',
        path,
        attempt: used + 1,
        error: messageOf(error),
        willRetry: false,
      });
      throw error instanceof StepFailedError
        ? error
        : new StepFailedError(path, messageOf(error), { cause: error });
    }
    if ('suspend' in result) {
      await emit({
        kind: 'step.suspended',
        path,
        type: 'invoke',
        attempt: used + 1,
        reason: result.suspend,
      });
      throw new Suspend([{ path, reason: result.suspend }]);
    }
    // A test's mock of a workflow of this project must give what the workflow gives: its output only (the
    // step adds the files). Dogfood R6 #38: a mock returning `{ output }` failed a later step with a long
    // schema error about that step's input, never naming the mock.
    if (mocked && call.wait) {
      const schema = localTarget(node, label, path)?.head.outputSchema;
      const given = (result.output as { output?: unknown } | null)?.output;
      const checked = schema?.safeParse(given);
      if (checked && !checked.success) {
        const message = `the mockServices entry for "${label}" gives a value that does not fit the output of "${label}": ${z.prettifyError(checked.error).replace(/\n/g, '; ')}. A mock of an invoked workflow returns that workflow's output itself (the step adds its files), not { output: ... }.`;
        await emit({
          kind: 'step.failed',
          path,
          attempt: used + 1,
          error: message,
          willRetry: false,
        });
        throw new StepFailedError(path, message);
      }
    }
    // A child run answers `{ output, files }`; a parsed or extracted document is the output itself.
    const output = node.document
      ? documentOutput(node, label, path, (result.output as { output?: unknown } | null)?.output)
      : result.output;
    await emit({ kind: 'step.completed', path, type: 'invoke', attempt: used + 1, output });
    return deepFreeze(output);
  }

  /** Run the nodes of a body in order, adding their outputs to `scope`. Returns the value of the body. */
  async function runBody(b: Body, scope: Scope, prefix: string, frame: Frame): Promise<unknown> {
    for (const node of b.nodes) await run(node, scope, prefix, frame);
    if (b.output) return select(b.output, scope, frame, `${prefix}output`);
    const last = b.nodes.at(-1);
    return last ? scope.steps[last.id] : undefined;
  }
  /** Settle several pieces of work that may each have to wait. All of them get to run; then one outcome is reported. */
  async function together(work: Promise<void>[]): Promise<void> {
    const waiting: { path: string; reason: string }[] = [];
    let failed: unknown;
    for (const r of await Promise.allSettled(work)) {
      if (r.status === 'fulfilled') continue;
      if (r.reason instanceof Suspend) waiting.push(...r.reason.waiting);
      else failed ??= r.reason;
    }
    if (failed) throw failed;
    if (waiting.length) throw new Suspend(waiting);
  }
  /** A block whose inner step failed fails too, with that error; a block that waits only waits. */
  async function failsBlock<T>(
    path: string,
    type: 'parallel' | 'branch',
    work: Promise<T>
  ): Promise<T> {
    try {
      return await work;
    } catch (error) {
      if (!(error instanceof Suspend) && !(error instanceof NotDeterministicError))
        await emit({
          kind: 'block.failed',
          path,
          type,
          error: error instanceof Error ? error.message : String(error),
        });
      throw error;
    }
  }
  const put = (scope: Scope, id: string, path: string, value: unknown) => {
    scope.steps[id] = value;
    scope.paths[id] = path;
  };

  async function run(node: Node, scope: Scope, prefix: string, frame: Frame): Promise<void> {
    const path = `${prefix}${node.id}`;
    if (node.kind === 'invoke')
      return put(scope, node.id, path, await invoke(node, scope, path, frame));
    if (node.kind === 'step')
      return put(scope, node.id, path, await leaf(node, scope, path, frame));
    if (node.kind === 'branch') {
      let decision = options.decisions?.[path];
      if (decision === undefined) {
        const hit = node.cases.find((c) => select(c.when, scope, frame, `${path}.${c.id}.when`));
        decision = hit ? hit.id : node.otherwise ? 'otherwise' : 'none';
        await emit({ kind: 'branch.decided', path, decision }); // stored before the arm starts: a decision is made once
      }
      const arm =
        decision === 'otherwise' ? node.otherwise : node.cases.find((c) => c.id === decision)?.body;
      if (decision !== 'none' && !arm)
        throw new NotDeterministicError(
          `${path}: an earlier session took the case "${decision}", which this version of the workflow does not have.`
        );
      put(scope, node.id, path, Object.freeze({ case: decision === 'none' ? null : decision }));
      if (arm) {
        await failsBlock(path, 'branch', runBody(arm, scope, prefix, frame));
        await emit({ kind: 'branch.completed', path });
      }
      return;
    }
    if (node.kind === 'parallel') {
      const values: Record<string, unknown> = {};
      await emit({ kind: 'parallel.started', path, lanes: Object.keys(node.lanes) });
      await failsBlock(
        path,
        'parallel',
        together(
          Object.entries(node.lanes).map(async ([lane, b]) => {
            values[lane] = await runBody(b, scope, prefix, frame);
          })
        )
      );
      put(
        scope,
        node.id,
        path,
        deepFreeze(Object.fromEntries(Object.keys(node.lanes).map((k) => [k, values[k]])))
      );
      await emit({ kind: 'parallel.completed', path });
      return;
    }
    // forEach: concurrency 1 runs one element at a time, in order; more than 1 runs that many at once.
    const [has, value] = storedFor(path, node.id);
    if (has) {
      await emit({ kind: 'step.reused', path });
      put(scope, node.id, path, deepFreeze(value));
      return;
    }
    const items = select(node.items, scope, frame, `${path}.items`);
    if (!Array.isArray(items))
      throw new StepFailedError(
        path,
        `items must be a list, got ${items === null ? 'null' : typeof items}`
      );
    const recorded = options.counts?.[path];
    if (recorded !== undefined && recorded !== items.length)
      throw new NotDeterministicError(
        `${path}: an earlier session looped over ${recorded} items, this one computes ${items.length}. The stored outputs or the workflow changed under the run.`
      );
    if (recorded === undefined)
      await emit({
        kind: 'loop.started',
        path,
        count: items.length,
        concurrency: node.concurrency,
      });
    const results: unknown[] = new Array(items.length);
    const one = async (i: number) => {
      results[i] = await runBody(
        node.build(items[i], i),
        { steps: {}, paths: {}, parent: scope },
        `${path}[${i}].`,
        frame
      );
    };
    if (node.concurrency === 1) for (let i = 0; i < items.length; i++) await one(i);
    else {
      let next = 0;
      // Once an element fails, no lane starts another one; the elements already running finish. An element
      // that waits (a review) is not a failure: the others still get to run up to their own wait.
      let failed = false;
      const lane = async () => {
        const mine: Promise<void>[] = [];
        while (next < items.length && !failed) {
          const i = next++;
          const p = one(i);
          mine.push(p);
          await p.catch((error: unknown) => {
            if (!(error instanceof Suspend)) failed = true;
          });
        }
        await together(mine);
      };
      await together(Array.from({ length: Math.min(node.concurrency, items.length) }, lane));
    }
    const refused = await emitOutput({ kind: 'loop.completed', path, output: results });
    if (refused !== undefined) throw new StepFailedError(path, refused);
    put(scope, node.id, path, deepFreeze(results));
  }

  try {
    return {
      state: 'succeeded',
      output: await runBody(body, { steps: {}, paths: {} }, '', { head, input }),
    };
  } catch (error) {
    if (error instanceof Suspend) return { state: 'waiting', waiting: error.waiting };
    throw error;
  }
}

/**
 * The code an inline invoke runs: the workflow of this project `label` names. A parser or an extractor that
 * is no file of its own (a constant, a helper's export) has no name, so the step's own reference is it.
 */
function localTarget(node: InvokeNode, label: string, path: string): EngineWorkflow | undefined {
  const own = isWorkflow(node.workflow) ? node.workflow : undefined;
  const child =
    workflowsByName.get(label) ??
    (own && (nameOf(own) ?? (node.document && privateLabel(node.document.kind))) === label
      ? own
      : undefined);
  if (!child || !node.document) return child;
  const { kind, from } = node.document;
  if (child.head.document?.kind !== kind)
    throw new StepFailedError(path, `"${label}" is not ${withArticle(kind)} of this project.`);
  return from === 'document' ? child.head.document.fromDocument : child;
}
/** What a child run (or a test's mock) of a parser or an extractor gave, with what it may leave out filled in. */
function documentOutput(node: InvokeNode, label: string, path: string, output: unknown): unknown {
  const schema = localTarget(node, label, path)?.head.outputSchema;
  if (schema) return schema.parse(output);
  const key = node.document!.kind === 'parser' ? 'text' : 'data';
  if (output && typeof output === 'object' && Object.hasOwn(output, key)) return output;
  throw new StepFailedError(
    path,
    `"${label}" did not give what ${withArticle(node.document!.kind)} gives: an object with ${key}.`
  );
}
export const withArticle = (kind: DocumentKind) =>
  kind === 'parser' ? 'a parser' : 'an extractor';
/** What a run records for a parser or an extractor without a name; no folder can be called this. */
export const privateLabel = (kind: DocumentKind) => `(private ${kind})`;

/**
 * What an invoke target is: a workflow of this project (its code is here), a workflow named by name, or an agent.
 * `label` is what the run records: the name, with `@<version>` when the call is pinned.
 */
function resolveTarget(
  node: InvokeNode,
  picked: unknown,
  where: string
): { kind: 'workflow' | 'agent'; label: string; workflow?: EngineWorkflow; version?: string } {
  const pinned = (label: string, version: string | undefined) =>
    version === undefined ? label : `${label}@${version}`;
  if (node.agent !== undefined) {
    const name = typeof node.agent === 'string' ? node.agent : agentName(node.agent);
    if (!name)
      throw new StepFailedError(
        where,
        'the agent has no name: load the project with loadProject() from @eigenpal/automations/testing.'
      );
    return {
      kind: 'agent',
      label: pinned(name, node.version),
      ...(node.version !== undefined ? { version: node.version } : {}),
    };
  }
  const t = picked;
  if (isWorkflow(t)) {
    const id = nameOf(t) ?? (node.document ? privateLabel(node.document.kind) : undefined);
    if (!id)
      throw new StepFailedError(
        where,
        "the workflow to run is not one of this project's workflows (a workflow.ts in a folder of its own), so it has no name. Load the project with loadProject()."
      );
    if (node.version !== undefined)
      throw new StepFailedError(
        where,
        `the code picked the imported workflow "${id}", but ${SAME_PROJECT_PIN}.`
      );
    return { kind: 'workflow', label: id, workflow: t };
  }
  if (typeof t === 'string') {
    // A selector may pick a pinned target of another project: ({ input }) => `billing/post@${input.line}`.
    const split = splitPin(t);
    if (split.version !== undefined && node.version !== undefined)
      throw new StepFailedError(
        where,
        `the code picked "${t}", and the step pins version ${node.version} as well. Give the version once.`
      );
    const version = split.version ?? node.version;
    if (version !== undefined && !isVersionSelector(version))
      throw new StepFailedError(where, notAVersion(version));
    if (version !== undefined && !isOtherWorkflow(split.target))
      throw new StepFailedError(where, `the code picked "${t}", but ${SAME_PROJECT_PIN}.`);
    if (WORKFLOW_ID.test(split.target))
      return {
        kind: 'workflow',
        label: pinned(split.target, version),
        // A pinned workflow runs as a child of the release it names, never from the code here.
        workflow: version === undefined ? workflowsByName.get(split.target) : undefined,
        ...(version !== undefined ? { version } : {}),
      };
  }
  throw new StepFailedError(
    where,
    `the workflow to run must be an imported workflow or a workflow name ("vendor-check", or "project/vendor-check" in another project); got ${typeof t === 'string' ? JSON.stringify(t) : typeof t}.`
  );
}

function checkWait(input: unknown, path: string): void {
  const i = (input ?? {}) as { duration?: unknown; until?: unknown };
  const hasDuration = i.duration !== undefined;
  const hasUntil = i.until !== undefined;
  if (hasDuration === hasUntil)
    throw new SelectorError(`${path}.input: a wait needs exactly one of duration and until.`);
  if (
    hasDuration &&
    (typeof i.duration !== 'number' || !(i.duration > 0) || !Number.isFinite(i.duration))
  )
    throw new SelectorError(
      `${path}.input: duration is a number of milliseconds above 0 (days(1), minutes(5)).`
    );
  if (hasUntil) {
    const ms =
      i.until instanceof Date
        ? i.until.getTime()
        : typeof i.until === 'string'
          ? Date.parse(i.until)
          : NaN;
    if (Number.isNaN(ms))
      throw new SelectorError(
        `${path}.input: until is a Date or an ISO 8601 string, for example '2026-12-01T09:00:00Z'.`
      );
  }
}

/** An error's stack with those of the errors that caused it: `fetch failed` says why only in its cause. */
function stackOf(error: unknown): string | undefined {
  const stacks: string[] = [];
  const seen = new Set<unknown>();
  try {
    let at = error;
    while (at != null && !seen.has(at) && seen.size < 10) {
      seen.add(at);
      const { stack, message } = at as Partial<Error>;
      // An object that is no error, such as an API's answer, says more than its message: all of it is kept.
      const said = stack ?? (at instanceof Error ? message : JSON.stringify(at));
      // Text that the step threw itself is its `error` already.
      if (typeof at === 'object') stacks.push(String(said));
      else if (stacks.length > 0) stacks.push(String(at));
      // Read last: a cause that cannot be read must not cost what is known already.
      at = (at as Partial<Error>).cause;
    }
  } catch {
    // A getter of the error threw. It must not take the place of the error, nor of the step's next try.
  }
  return stacks.join('\n\nCaused by: ') || undefined;
}
/** What an error says in a sentence. An object without a message is in the step's stack (`stackOf`). */
function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  try {
    const { message } = (error ?? {}) as Partial<Error>;
    if (typeof message === 'string' && message) return message;
    const text = String(error);
    if (text !== '[object Object]') return text;
  } catch {
    // It cannot be read, which must not take the place of the step's failure.
  }
  return 'The step threw an object that has no message.';
}
