import type { DefinitionSchema, InferSchema } from './definition.js';
import { assertSchema } from './schema-check.js';
import { DefinitionError } from './workflow/errors.js';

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
  /** The arguments: a zod object, or `jsonSchema<T>({ ... })`. */
  inputSchema: I;
  /** What it returns: a zod object, or `jsonSchema<T>({ ... })`. Checked at run time too. */
  outputSchema: O;
  /** Synchronous, JSON-compatible computation. No host APIs or asynchronous I/O. */
  execute: (ctx: ToolContext<InferSchema<I>>) => InferSchema<O>;
}): ToolDefinition<InferSchema<I>, InferSchema<O>> {
  if (!options.description.trim() || typeof options.execute !== 'function')
    throw new DefinitionError('Tools require a description and execute callback');
  assertSynchronousTool(options.execute);
  assertSchema(options.inputSchema, 'createTool({ inputSchema })');
  assertSchema(options.outputSchema, 'createTool({ outputSchema })');
  return Object.freeze({ ...options });
}
// Runtime data only; executable callbacks stay in the separately isolated bundle.
export interface CompiledTool {
  description: string;
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown>;
}
