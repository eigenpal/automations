/**
 * A verification queue: `createQueue({...})` in a `queue.ts`. It is settings, never code that runs: what people
 * check, how, and the name of the webhook that hears about a decision. Who may submit and who reviews is set per
 * environment in Studio, not in Git.
 */
import { assertSchema } from '../schema-check.js';
import { wire } from './engine.js';
import { DefinitionError } from './errors.js';
import type { StepInputs } from './registry.generated.js';
import type { SchemaLike } from './values.js';

export interface QueueOptions {
  /** What the queue is for, in a sentence or two. */
  description?: string;
  /**
   * What the reviewer should check, shown above each task. Long instructions fit better in a file:
   * `import instructions from './instructions.md' with { type: 'text' }`.
   */
  instructions?: string;
  /** The data a task holds: a zod object, or `jsonSchema({ ... })`. A reviewer's edits are checked against it. */
  schema?: SchemaLike;
  /** Which fields a person has to confirm, as in a `review` step. Thresholds are numbers or levels. */
  selection?: StepInputs['review']['selection'];
  /** The logical name of the webhook that is told about each decision (`'erp-callback'`). Each environment binds it to an address. */
  webhook?: string;
}
/** A queue, made with `createQueue()`. A `review` step sends its tasks there by name: `queue: 'invoice-checks'`. */
export interface QueueDefinition extends Readonly<QueueOptions> {
  readonly kind: 'queue';
}

const OPTIONS = ['description', 'instructions', 'schema', 'selection', 'webhook'];

/**
 * A queue: a `queue.ts` in a folder of its own default-exports it, and the folder's name is the queue's name. A
 * project may hold nothing but queues. Tasks come from the `review` steps of workflows, from finished runs, or from
 * any system over the API.
 */
export function createQueue(options: QueueOptions = {}): QueueDefinition {
  if (!options || typeof options !== 'object' || Array.isArray(options))
    throw new DefinitionError('createQueue() takes an options object: createQueue({ ... }).');
  for (const [key, value] of Object.entries(options))
    if (value !== undefined && !OPTIONS.includes(key))
      throw new DefinitionError(
        `createQueue({ ${key} }) is not an option. The options are ${OPTIONS.join(', ')}.${
          key === 'name' ? ' The folder names the queue.' : ''
        }`
      );
  for (const key of ['description', 'instructions', 'webhook'] as const)
    if (options[key] !== undefined && typeof options[key] !== 'string')
      throw new DefinitionError(
        `createQueue({ ${key} }) is text.${
          key === 'instructions'
            ? " Import a file as text: import instructions from './instructions.md' with { type: 'text' }."
            : ''
        }`
      );
  if (options.schema !== undefined) assertSchema(options.schema, 'createQueue({ schema })');
  return Object.freeze({
    kind: 'queue' as const,
    ...Object.fromEntries(Object.entries(options).filter(([, value]) => value !== undefined)),
  });
}

/** The settings of a queue as a build holds them: plain data, the schema as JSON Schema. */
export function describeQueue(queue: QueueDefinition): Record<string, unknown> {
  const { kind: _kind, ...settings } = queue;
  return wire(settings, 'createQueue()') as Record<string, unknown>;
}
