import { z } from 'zod';
import { INSTRUCTIONS_MAX_CHARS } from './resources.js';

export const filesystemOptionsSchema = z
  .strictObject({
    cwd: z
      .string()
      .max(512)
      .refine(
        (value) => value === '.' || safePath(value),
        'Use a repository-relative directory containing only ASCII letters, digits, _, ., - and /, without traversal'
      )
      .nullable()
      .optional(),
    files: z
      .record(
        z
          .string()
          .refine(
            safePath,
            'Use a relative file path containing only ASCII letters, digits, _, ., - and /, without traversal'
          ),
        z.string()
      )
      .optional(),
    packages: z
      .strictObject({
        python: z
          .record(
            z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]*$/),
            z.string().regex(/^[0-9]+(?:\.[0-9]+){1,3}$/)
          )
          .optional(),
        npm: z
          .record(
            z.string().regex(/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/),
            z.string().regex(/^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?$/)
          )
          .optional(),
      })
      .optional(),
    // The shape of a workflow step's `env` (`ENV_NAME` of the workflow engine).
    env: z
      .array(
        z
          .string()
          .regex(/^[A-Z_][A-Z0-9_]*$/, 'Variable names are uppercase letters, digits and "_"')
      )
      .max(100)
      .optional(),
  })
  .superRefine((value, context) => {
    const files = Object.entries(value.files ?? {});
    if (
      files.length > 100 ||
      files.reduce((total, [path, text]) => total + utf8Length(path + text), 0) > 256 * 1024
    )
      context.addIssue({
        code: 'custom',
        message: 'Workspace files allow at most 100 files and 256 KiB total',
      });
    if (
      Object.keys(value.packages?.python ?? {}).length +
        Object.keys(value.packages?.npm ?? {}).length >
      32
    )
      context.addIssue({
        code: 'custom',
        message: 'Workspace allows at most 32 additional packages',
      });
  });

// No host globals: the public SDK also runs inside the isolated source compiler.
function utf8Length(value: string): number {
  let bytes = 0;
  for (const character of value) {
    const code = character.codePointAt(0)!;
    bytes += code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4;
  }
  return bytes;
}

function safePath(value: string): boolean {
  return (
    value.length <= 512 &&
    /^[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)*$/.test(value) &&
    !value
      .split('/')
      .some((part) =>
        ['.', '..', '.git', '.eigenpal', 'node_modules', 'eigenpal_modules'].includes(part)
      )
  );
}

const positiveInteger = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
/** The settings of `createAgent`, besides its schemas, instructions, files, tools and triggers. */
export const agentConfigSchema = z.strictObject({
  title: z
    .undefined({
      error:
        "title was removed; the agent's name is its folder's name (`eigenpal upgrade` edits it)",
    })
    .optional(),
  description: z.string().optional(),
  model: z.string().optional(),
  reasoningEffort: z.enum(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']).optional(),
  instructions: z
    .string()
    .min(1)
    .max(INSTRUCTIONS_MAX_CHARS)
    .refine((v) => v.trim().length > 0)
    .optional(),
  filesystem: z.boolean().optional(),
  workspace: filesystemOptionsSchema.optional(),
  maxTurns: positiveInteger.optional(),
  timeout: positiveInteger.optional(),
  maxCredits: z.number().positive().finite().optional(),
  retry: z
    .union([
      z.enum(['automatic', 'never']),
      z.strictObject({ maxAttempts: z.number().int().min(1).max(10) }),
    ])
    .optional(),
  reviewQueue: z
    .string()
    .max(200)
    .regex(
      /^[a-z0-9][a-z0-9_-]*$/,
      "Use the queue's name: the folder that holds its queue.ts, in lowercase letters, digits, - and _"
    )
    .optional(),
  enabled: z.boolean().optional(),
});
