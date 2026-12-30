/**
 * The runner side of a session: `runSession(workflows)` is called by the project's bundle inside the sandbox.
 * It speaks the protocol of protocol.ts on stdin and stdout, runs workflows with the engine and asks the host
 * for every platform step, child run, variable and event. console.* of the project's code becomes a `log`
 * message that names the step it came from.
 */
import { executeEvalPass, executeEvaluator } from '../evaluation-chain.js';
import type { BuiltWorkflow, Manifest } from '../workflow/core.js';
import { notJson, running } from '../workflow/engine.js';
import { StepFailedError } from '../workflow/errors.js';
import { MARK, RUNNER_FEATURES, type ToHost, type ToRunner } from './protocol.js';

export interface SessionIO {
  /** Lines from the host. Default: stdin. */
  lines?: AsyncIterable<string>;
  /** Writes one line to the host. Default: stdout. */
  write?: (line: string) => void;
  /** Milliseconds the bundle took to import, for the `ready` message. */
  importMs?: number;
}

/** The manifest of every workflow of the project, by name. */
export function describeProject(
  workflows: Record<string, BuiltWorkflow>
): Record<string, Manifest> {
  return Object.fromEntries(Object.entries(workflows).map(([id, wf]) => [id, wf.describe()]));
}

async function* stdinLines(): AsyncIterable<string> {
  const { createInterface } = await import('node:readline');
  yield* createInterface({ input: process.stdin });
}
const inspectValue = (v: unknown): string => {
  if (typeof v === 'string') return v;
  try {
    return JSON.stringify(v) ?? String(v);
  } catch {
    return String(v);
  }
};

export async function runSession(
  workflows: Record<string, BuiltWorkflow>,
  io: SessionIO = {}
): Promise<void> {
  const raw = io.write ?? ((line: string) => void process.stdout.write(line));
  const send = (m: ToHost) => raw(`${MARK}${JSON.stringify(m)}\n`);
  for (const level of ['log', 'info', 'warn', 'error'] as const)
    console[level] = (...args: unknown[]) =>
      send({
        t: 'log',
        level,
        path: running.getStore()?.path ?? null,
        text: args.map(inspectValue).join(' '),
      });
  for (const [id, wf] of Object.entries(workflows))
    if ((wf as { kind?: string })?.kind !== 'workflow')
      return send({
        t: 'failed',
        error: `"${id}" has no default export made by createWorkflow({...})...output(...), createParser({...}) or createExtractor({...}).`,
      });
  // What the sandbox gives the project's code, for the host to verify: the names only, never the values.
  // eslint-disable-next-line no-process-env
  const envNames = Object.keys(process.env).sort();
  send({
    t: 'ready',
    ids: Object.keys(workflows),
    importMs: io.importMs ?? 0,
    sees: {
      env: envNames,
      runtime: process.versions.bun
        ? `bun ${process.versions.bun}`
        : `node ${process.versions.node}`,
    },
    features: [...RUNNER_FEATURES],
  });
  let seq = 0;
  const waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  const ask = <T>(m: Record<string, unknown>) =>
    new Promise<T>((resolve, reject) => {
      const n = ++seq;
      waiting.set(n, { resolve: resolve as never, reject });
      send({ ...m, n } as ToHost);
    });
  for await (const line of io.lines ?? stdinLines()) {
    if (!line.trim()) continue;
    const m = JSON.parse(line) as ToRunner;
    if (m.t === 'exit') break;
    if (m.t === 'reply') {
      const w = waiting.get(m.n);
      waiting.delete(m.n);
      if (m.error !== undefined) {
        const error: Error & { retryable?: false; retryAfterMs?: number } = new Error(m.error);
        if (m.retryable === false) error.retryable = false;
        if (typeof m.retryAfterMs === 'number') error.retryAfterMs = m.retryAfterMs;
        w?.reject(error);
      } else w?.resolve(m.value);
      continue;
    }
    const workflow = workflows[m.id];
    if (!workflow) {
      send({
        t: 'failed',
        error: `there is no workflow "${m.id}" in this build. It has: ${Object.keys(workflows).join(', ')}.`,
      });
      continue;
    }
    if (m.t === 'describe') {
      send({ t: 'manifest', id: m.id, manifest: workflow.describe() });
      continue;
    }
    if (m.t === 'evaluate' || m.t === 'pass') {
      // The callbacks are synchronous (the chain refuses async ones); a throw is only reported, never its text.
      try {
        const value =
          m.t === 'evaluate'
            ? executeEvaluator(workflow.evaluation, m.name, {
                actual: m.actual,
                expected: m.expected,
                ...(m.input === undefined ? {} : { input: m.input }),
              })
            : executeEvalPass(workflow.evaluation, m.scores);
        send({ t: 'evaluated', value: JSON.parse(JSON.stringify(value) ?? 'null') });
      } catch {
        send({ t: 'evaluated', error: true });
      }
      continue;
    }
    // Not awaited: the replies to this run's calls arrive on the same loop.
    workflow
      .run(m.input, {
        steps: m.stored,
        runId: m.runId,
        attempts: m.attempts,
        ...(m.interrupted ? { interrupted: m.interrupted } : {}),
        decisions: m.decisions,
        counts: m.counts,
        services: {
          execute: (call) => ask({ t: 'call', call }),
          invoke: (call) => ask({ t: 'invoke', call }),
          event: (event) => ask({ t: 'event', event }),
          variables: (names, path) => ask({ t: 'variables', names: [...names], path }),
        },
      })
      .then(
        (result) => {
          try {
            send({ t: 'done', result });
          } catch (error) {
            const why = result.state === 'succeeded' ? notJson(result.output) : undefined;
            send({ t: 'failed', error: why ? `The workflow's ${why}` : String(error) });
          }
        },
        (error: Error) =>
          send({
            t: 'failed',
            error: `${error.name}: ${error.message}`,
            ...(error.stack ? { stack: error.stack } : {}),
            ...(error instanceof StepFailedError
              ? {
                  path: error.path,
                  ...(error.statusCode !== undefined ? { statusCode: error.statusCode } : {}),
                  ...(error.reason !== undefined ? { reason: error.reason } : {}),
                  ...(error.details !== undefined ? { details: error.details } : {}),
                }
              : {}),
          })
      );
  }
}
