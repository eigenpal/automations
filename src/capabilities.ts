import type { DefinitionSchema, InferSchema } from './definition.js';
import { DefinitionError } from './workflow/errors.js';

/**
 * The stored form of an agent's limits (`maxTurns`, `timeout`, `maxCredits`): the compiled manifest keeps them
 * as the `guards` list the worker enforces.
 */
export function limitGuards<T extends { maxTurns?: number; timeout?: number; maxCredits?: number }>(
  config: T
): Omit<T, 'maxTurns' | 'timeout' | 'maxCredits'> & {
  guards?: { kind: 'turns' | 'timeMs' | 'credits'; value: number }[];
} {
  const { maxTurns, timeout, maxCredits, ...rest } = config;
  const guards = [
    ...(maxTurns !== undefined ? [{ kind: 'turns' as const, value: maxTurns }] : []),
    ...(timeout !== undefined ? [{ kind: 'timeMs' as const, value: timeout }] : []),
    ...(maxCredits !== undefined ? [{ kind: 'credits' as const, value: maxCredits }] : []),
  ];
  return { ...rest, ...(guards.length ? { guards } : {}) };
}

/** What a tool's `execute` is given. */
export interface ToolContext<I> {
  /** The arguments the model passed, checked against `inputSchema`. */
  readonly input: I;
}
export interface ToolDefinition<I = unknown, O = unknown> {
  readonly description: string;
  readonly inputSchema: DefinitionSchema;
  readonly outputSchema: DefinitionSchema;
  readonly execute: (ctx: ToolContext<I>) => O;
}
/** Validate callbacks without invoking author code. Runtime also rejects returned promises. */
export function assertSynchronousTool(execute: unknown, field = 'execute'): void {
  if (
    typeof execute !== 'function' ||
    [
      '[object AsyncFunction]',
      '[object AsyncGeneratorFunction]',
      '[object GeneratorFunction]',
    ].includes(Object.prototype.toString.call(execute))
  )
    throw new DefinitionError(`${field} must be a synchronous callback returning JSON data`);
}
/** Define a typed calculation tool. Callbacks run in bounded QuickJS, without Node, network or filesystem access. */
export function createTool<I extends DefinitionSchema, O extends DefinitionSchema>(options: {
  /** Model-facing explanation of when this tool is useful. */
  description: string;
  /** Zod 4 or raw JSON object schema. Zod infers arguments; raw schemas infer unknown. */
  inputSchema: I;
  /** Zod 4 or raw JSON object schema. Zod checks return types; both validate the returned JSON at runtime. */
  outputSchema: O;
  /** Synchronous, JSON-compatible computation. No host APIs or asynchronous I/O. */
  execute: (ctx: ToolContext<InferSchema<I>>) => InferSchema<O>;
}): ToolDefinition<InferSchema<I>, InferSchema<O>> {
  if (!options.description.trim() || typeof options.execute !== 'function')
    throw new DefinitionError('Tools require a description and execute callback');
  assertSynchronousTool(options.execute);
  return Object.freeze({ ...options });
}
// Runtime data only; executable callbacks stay in the separately isolated bundle.
export interface CompiledTool {
  description: string;
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown>;
}
