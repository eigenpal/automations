/**
 * The protocol between the worker (the host) and the runner (the project's bundle, in its own sandbox). JSON,
 * one message per line. The runner holds no platform credential: everything that needs one is a `call` or an
 * `invoke` that the host answers.
 */
import type { Manifest } from '../workflow/core.js';
import type { InvokeCall, RunEvent, RunResult, StepCall, StepResult } from '../workflow/engine.js';

/** Host to runner. */
export type ToRunner =
  | { t: 'describe'; id: string }
  | {
      t: 'run';
      id: string;
      runId: string;
      input: unknown;
      /** Outputs of steps that already ran, by step path. */
      stored: Record<string, unknown>;
      /** The highest attempt number each step path started, interrupted ones included. */
      attempts: Record<string, number>;
      /**
       * Of those, the attempts per step path the infrastructure interrupted: not charged to the step's retries.
       * Sent only to a runner that announces `attempts.interrupted`.
       */
      interrupted?: Record<string, number>;
      /** Branch and invoke decisions of earlier sessions, by path. */
      decisions: Record<string, string>;
      /** Loop lengths of earlier sessions, by path. */
      counts: Record<string, number>;
    }
  | {
      t: 'reply';
      n: number;
      value?: unknown;
      error?: string;
      retryable?: boolean;
      /** The wait the service asked for before another try (Retry-After), in milliseconds. */
      retryAfterMs?: number;
    }
  /** Run one of the workflow's evaluator callbacks (`.defineEvaluator`) on a finished run's output. */
  | {
      t: 'evaluate';
      id: string;
      name: string;
      actual: unknown;
      expected: unknown;
      /** The run's input (EvaluationContext.input), for judges and custom scores. */
      input?: unknown;
    }
  /** Run the workflow's callback pass rule (`.defineEvalPass(fn)`) on the scores. */
  | { t: 'pass'; id: string; scores: Record<string, number> }
  | { t: 'exit' };
/** Runner to host. `call`, `invoke`, `event` and `variables` wait for a `reply` with the same n; `log` does not wait. */
export type ToHost =
  | {
      t: 'ready';
      ids: string[];
      importMs: number;
      sees: { env: string[]; runtime: string };
      /**
       * Events this runner sends that an older one does not (`branch.completed`, `block.failed`): the host
       * writes a branch's row as running until its case has run only when the runner will end it.
       */
      features?: string[];
    }
  | { t: 'manifest'; id: string; manifest: Manifest }
  | { t: 'call'; n: number; call: StepCall }
  | { t: 'invoke'; n: number; call: InvokeCall }
  | { t: 'event'; n: number; event: RunEvent }
  | { t: 'variables'; n: number; names: string[]; path: string }
  | { t: 'log'; level: 'log' | 'info' | 'warn' | 'error'; path: string | null; text: string }
  | { t: 'done'; result: RunResult }
  /** The answer to `evaluate` or `pass`: the callback's JSON value, or that it failed (no message: it may hold data). */
  | { t: 'evaluated'; value?: unknown; error?: true }
  | {
      t: 'failed';
      error: string;
      stack?: string;
      path?: string;
      /** The three a `fail` step gives. A worker or a build older than `reason` and `details` leaves them out. */
      statusCode?: number;
      reason?: string;
      details?: Record<string, unknown>;
    };
export type Reply = StepResult | Record<string, string> | undefined;
/** What a runner of this version announces in `ready.features`. */
export const RUNNER_FEATURES = [
  'branch.completed',
  'block.failed',
  'attempts.interrupted',
] as const;

/** Runner output that is part of the protocol starts with this character. Anything else is the project's own printing. */
export const MARK = '\u001e';
