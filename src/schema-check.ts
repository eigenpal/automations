import { z } from 'zod';
import { isRawJsonSchema, jsonSchemaOf, type RawJsonSchema } from './workflow/engine.js';
import { DefinitionError } from './workflow/errors.js';

/**
 * The one check of an `inputSchema` or `outputSchema`, for agents, workflows and tools: a zod type, or a JSON
 * Schema written by hand in `jsonSchema({ ... })`. A bare JSON Schema object is an error that says to wrap it.
 */
export function assertSchema(
  value: unknown,
  where: string
): asserts value is z.ZodType | RawJsonSchema {
  if (value instanceof z.ZodType || isRawJsonSchema(value)) return;
  throw new DefinitionError(
    value && typeof value === 'object' && !Array.isArray(value)
      ? `${where} is a bare JSON Schema object. Wrap it: jsonSchema({ ... }).`
      : `${where} must be a zod object (z.object({ ... })), or a JSON Schema written by hand in jsonSchema({ ... }).`
  );
}

/** A schema as a workflow runs it: what parses, and the JSON Schema as written when it was written by hand. */
export function checkSchema(
  value: unknown,
  where: string
): { parser: z.ZodType; raw?: RawJsonSchema } {
  assertSchema(value, where);
  if (value instanceof z.ZodType) return { parser: value };
  return { parser: z.fromJSONSchema(jsonSchemaOf(value) as never), raw: value };
}

/** Fields a mapping can provide, including which ones are required before parsing. */
export function fieldsOf(schema: unknown): { names: string[]; required: string[] } | undefined {
  if (schema instanceof z.ZodObject) {
    const names = Object.keys(schema.shape);
    // Inspect the same input metadata as Zod's JSON Schema writer. Do not execute user parsers.
    return {
      names,
      required: names.filter((name) => schema.shape[name]!._zod.optin === undefined),
    };
  }
  if (!isRawJsonSchema(schema)) return undefined;
  const { properties, required } = jsonSchemaOf(schema);
  return properties && typeof properties === 'object'
    ? {
        names: Object.keys(properties),
        required: Array.isArray(required)
          ? required.filter((name): name is string => typeof name === 'string')
          : [],
      }
    : undefined;
}
