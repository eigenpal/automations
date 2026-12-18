/**
 * `@eigenpal/automations/testing`: run a workflow in a unit test, with recorded outputs and pretend services
 * (spec B.7). Nothing here talks to EigenPal.
 */
import { findAutomations } from './discovery.js';
import type { BuiltWorkflow } from './workflow/core.js';
import { identify, type Host, type InvokeCall, type StepCall } from './workflow/engine.js';
import { DefinitionError, StepFailedError } from './workflow/errors.js';
import type { Extractors, Parsers, RunResult, Workflow, Workflows } from './workflow/types.js';

type ProjectWorkflows = Workflows & Parsers & Extractors;
export interface LoadedProject {
  /**
   * Every workflow, parser and extractor of the project (a `workflow.ts`, `parser.ts` or `extractor.ts` in a
   * folder of its own, anywhere), by name. Typed by
   * `eigenpal-env.d.ts` (`eigenpal check --fix`) once it lists the project's workflows, so a test reads typed inputs
   * and outputs.
   */
  workflows: keyof ProjectWorkflows extends never
    ? // oxlint-disable-next-line typescript/no-explicit-any -- an untyped project holds workflows of any shape
      Record<string, Workflow<any, any, any, any>>
    : ProjectWorkflows;
  /** Every agent of the project (an `agent.ts` in a folder of its own), by name. */
  agents: Record<string, unknown>;
}

const DEFAULT_EXPORTS = {
  workflow: 'createWorkflow({...})...output(...)',
  agent: 'createAgent({...})',
  parser: 'createParser({...})',
  extractor: 'createExtractor({...})',
};

/** The files of the project at `base`, project-relative, without node_modules and dot folders. */
async function listProject(base: string): Promise<string[]> {
  const { readdirSync } = await import('node:fs');
  const out: string[] = [];
  const walk = (dir: string, prefix: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
      const path = `${prefix}${entry.name}`;
      if (entry.isDirectory()) walk(`${dir}/${entry.name}`, `${path}/`);
      else out.push(path);
    }
  };
  walk(base, '');
  return out;
}

/**
 * Load a project: import every workflow, parser, extractor and agent the platform's build finds, once, and give each
 * its name (its folder's name), so that `.invoke` can name them. `root` is the project folder (the one with
 * `eigenpal.config.ts`).
 */
export async function loadProject(root = '.'): Promise<LoadedProject> {
  const { join, resolve } = await import('node:path');
  // Node and Bun: an imported project file is its reference, and `./x.js` finds `x.ts`, as in the build.
  await (await import('./project-files.js')).registerProjectLoaders(resolve(root));
  const { pathToFileURL } = await import('node:url');
  const base = resolve(root);
  const { readFileSync } = await import('node:fs');
  const found = findAutomations(await listProject(base), (path) =>
    readFileSync(join(base, path), 'utf8')
  );
  if (found.problems.length) throw new DefinitionError(found.problems.join('\n'));
  const workflows: Record<string, BuiltWorkflow> = {};
  const agents: Record<string, object> = {};
  for (const automation of found.automations) {
    // A queue never runs; a test sends its review steps' tasks to a pretend 'review' service.
    if (automation.kind === 'queue') continue;
    const loaded = (
      (await import(pathToFileURL(join(base, automation.entry)).href)) as {
        default?: { kind?: string; documentKind?: string };
      }
    ).default;
    if ((loaded?.documentKind ?? loaded?.kind) !== automation.kind)
      throw new DefinitionError(
        `${automation.entry} must default-export ${DEFAULT_EXPORTS[automation.kind]}.`
      );
    if (automation.kind !== 'agent') workflows[automation.name] = loaded as BuiltWorkflow;
    else agents[automation.name] = loaded!;
  }
  identify(workflows, agents);
  return { workflows: workflows as never, agents };
}

/** Recorded step outputs by step path: `book`, `lines[2].classify`, `vendor/lookup`. Those steps do not run. */
export function stored<T extends Record<string, unknown>>(outputs: T): T {
  return outputs;
}

/** Statuses the platform retries an `http.request` on; any other non-2xx fails the step at once. */
const TRANSIENT_HTTP_STATUSES = new Set([408, 425, 429, 500, 502, 503, 504]);

/**
 * An `http.request` answer outside 200-299 fails the step on the platform (`HTTP 404: Not Found`), so a
 * pretend one does too: a test cannot pass on a `status === 404` branch that never runs in production.
 */
function failOnErrorStatus(path: string, output: unknown): void {
  const { status, statusText } = (output ?? {}) as { status?: unknown; statusText?: unknown };
  if (typeof status !== 'number' || (status >= 200 && status <= 299)) return;
  const message = `HTTP ${status}${typeof statusText === 'string' && statusText ? `: ${statusText}` : ''}`;
  throw Object.assign(new StepFailedError(path, message), {
    retryable: TRANSIENT_HTTP_STATUSES.has(status),
  });
}

/** A pretend service: what the step gives for its settings. */
// oxlint-disable-next-line typescript/no-explicit-any -- a pretend service takes any step's settings
export type Service = (input: any, call: StepCall | InvokeCall) => unknown;
/**
 * Pretend platform services for a test. A key is a step type (`'ai.extract'`, `'review'`), a step id or path
 * (`'classify'`, `'lines[0].classify'`), or for `.invoke` the step id or path, or the target's name as `.invoke`
 * writes it (`'vendor-check'`, `'contract-reviewer'`, `'other-project/billing'`).
 * The most specific key wins: path, then id, then type or target. A `wait` without a service ends at once. An
 * `http.request` service that answers a status outside 200-299 fails the step, as on the platform.
 * `options.variables` gives the variables a code step reads in `env`, as text like on the platform
 * (`{ LIMIT_EUR: 500 }` reads as `'500'`); a variable not given reads as `test-value-of-NAME`.
 */
export function mockServices(
  services: Record<string, Service>,
  options: { variables?: TestVariables } = {}
): Host {
  const pick = (keys: string[]) => keys.find((k) => Object.hasOwn(services, k));
  return {
    async execute(call) {
      const key = pick([call.path, call.id, call.type]);
      if (key === undefined) {
        if (call.type === 'wait')
          return { output: { waited: (call.input as { duration?: number }).duration ?? 0 } };
        throw Object.assign(
          new StepFailedError(
            call.path,
            `no service for ${call.type}. Add one to mockServices({ '${call.type}': (input) => ... }).`
          ),
          {
            retryable: false,
          }
        );
      }
      const output = await services[key]!(call.input, call);
      if (call.type === 'http.request') failOnErrorStatus(call.path, output);
      return { output };
    },
    async invoke(call) {
      const key = pick([call.path, call.id, call.target]);
      if (key === undefined)
        throw Object.assign(
          new StepFailedError(
            call.path,
            `no service for ${call.kind} "${call.target}". Add '${call.target}' to mockServices.`
          ),
          { retryable: false }
        );
      const output = await services[key]!(call.input, call);
      if (!call.wait) return { output: output ?? { runId: `run_${call.target}`, state: 'queued' } };
      // A workflow's service gives the child's output; the step gives it with the files its run produced.
      return { output: call.kind === 'agent' ? output : { output, files: [] } };
    },
    // A workflow of this project runs inline unless the test mocks it: then the entry above answers it.
    answersInvoke: (call) => pick([call.path, call.id, call.target]) !== undefined,
    variables: (names) => variablesFor(names, options.variables),
  };
}

/** Variables for a test, by name. Numbers and booleans are given to the step as text, as the platform does. */
export type TestVariables = Record<string, string | number | boolean>;

function variablesFor(names: readonly string[], given: TestVariables = {}): Record<string, string> {
  return Object.fromEntries(
    names.map((n) => [n, Object.hasOwn(given, n) ? String(given[n]) : `test-value-of-${n}`])
  );
}

export interface RunWorkflowOptions<I, P> {
  input: I;
  /** Recorded outputs: these steps are not run. */
  steps?: { [K in keyof P]?: P[K] } | Record<string, unknown>;
  /** The platform services, usually `mockServices({...})`. */
  services?: Host;
  /** The variables code steps read in `env`; they win over the ones `mockServices` gives. */
  variables?: TestVariables;
  runId?: string;
}
/** Run a workflow in this process. */
export function runWorkflow<I, O, P>(
  // oxlint-disable-next-line typescript/no-explicit-any -- whatever steps the chain added
  workflow: Workflow<I, O, P, any>,
  options: RunWorkflowOptions<I, P>
): Promise<RunResult<O>> {
  if (!workflow || (workflow as { kind?: string }).kind !== 'workflow')
    throw new TypeError(
      'runWorkflow() takes a workflow, for example project.workflows["invoice-coding"].'
    );
  const variables = options.variables;
  const services: Host | undefined = variables
    ? {
        ...(options.services ?? mockServices({})),
        variables: async (names, path) => {
          const base = await (options.services?.variables?.(names, path) ?? {});
          const own = variablesFor(
            names.filter((n) => Object.hasOwn(variables, n)),
            variables
          );
          return { ...variablesFor(names), ...base, ...own };
        },
      }
    : options.services;
  return workflow.run(options.input, {
    ...(options.steps ? { steps: options.steps as never } : {}),
    ...(services ? { services } : {}),
    ...(options.runId ? { runId: options.runId } : {}),
  });
}
