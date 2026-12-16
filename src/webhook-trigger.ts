import { z } from 'zod';

/**
 * Webhook options for `triggers.webhook` in `createAgent` and `createWorkflow`.
 * Mirrors `WebhookTriggerOptionsSchema` in @eigenpal/types (this package is
 * published without it); the platform parses the compiled definition again.
 * Secret values never appear here: `signingSecret` names the secret variable
 * that holds the signing secret (`{{ env.NAME }}`); secret URLs and bearer
 * secrets are created per instance in Studio.
 */

const Pointer = z
  .string()
  .max(512)
  .refine(
    (value) => value === '' || (value.startsWith('/') && !/~(?![01])/u.test(value)),
    'Use a JSON pointer such as /event/text'
  );
const Header = z
  .string()
  .min(1)
  .max(100)
  .regex(/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/u, 'Use an HTTP header name such as X-Hub-Signature-256');
const Scalar = z.union([z.string(), z.number(), z.boolean(), z.null()]);
const PLACEHOLDER = /\{([^{}]*)\}/gu;
const ALLOWED_PLACEHOLDER = /^(body|timestamp|id|header\.[A-Za-z0-9!#$%&'*+.^_`|~-]+)$/u;
/** A filter value of exactly `{{ env.NAME }}` reads a non-secret installation variable. */
const FILTER_ENV = /^\{\{\s*env\.([A-Z][A-Z0-9_]*)\s*\}\}$/u;

/** The path of the first string holding `{{`, or null. */
function templatePath(value: unknown, path: string[]): string[] | null {
  if (typeof value === 'string') return value.includes('{{') ? path : null;
  if (value && typeof value === 'object')
    for (const [key, child] of Object.entries(value)) {
      const found = templatePath(child, [...path, key]);
      if (found) return found;
    }
  return null;
}

export const WEBHOOK_VERIFY_PRESET_NAMES = [
  'slack',
  'github',
  'meta',
  'stripe',
  'linear',
  'shopify',
  'standard_webhooks',
  'svix',
  'twilio',
] as const;
export const WEBHOOK_CHALLENGE_PRESET_NAMES = ['slack', 'meta', 'microsoft_graph'] as const;

const Hmac = z.strictObject({
  type: z.literal('hmac'),
  algorithm: z.enum(['sha256', 'sha1', 'sha512']).optional(),
  header: Header,
  format: z.enum(['plain', 'stripe', 'standard_webhooks', 'twilio']).optional(),
  prefix: z.string().max(32).optional(),
  scheme: z.string().max(16).optional(),
  encoding: z.enum(['hex', 'base64']).optional(),
  secretEncoding: z.enum(['utf8', 'base64']).optional(),
  signedPayload: z
    .string()
    .min(1)
    .max(200)
    .refine(
      (value) =>
        [...value.matchAll(PLACEHOLDER)].every((match) => ALLOWED_PLACEHOLDER.test(match[1] ?? '')),
      'Use only {body}, {timestamp}, {id} and {header.<name>} placeholders'
    )
    .optional(),
  idHeader: Header.optional(),
  timestamp: z
    .union([
      z.strictObject({ header: Header, unit: z.enum(['s', 'ms']).optional() }),
      z.strictObject({ pointer: Pointer, unit: z.enum(['s', 'ms']).optional() }),
    ])
    .optional(),
  toleranceSeconds: z.number().int().min(1).max(86_400).optional(),
});
const BodyRule = z.strictObject({
  when: z.record(z.string(), Scalar),
  respond: z.strictObject({
    pointer: Pointer,
    as: z.enum(['text', 'json']).optional(),
    key: z.string().min(1).max(100).optional(),
  }),
});
const QueryRule = z.strictObject({
  query: z.string().min(1).max(100),
  when: z.record(z.string().min(1).max(100), z.string().max(200)).optional(),
  verifyToken: z.string().min(1).max(100).optional(),
});
const Rule = z.union([BodyRule, QueryRule]);

export const WebhookOptionsSchema = z
  .strictObject({
    auth: z
      .array(z.enum(['url', 'signature', 'bearer']))
      .min(1)
      .max(3)
      .optional(),
    verify: z.union([z.enum(WEBHOOK_VERIFY_PRESET_NAMES), Hmac]).optional(),
    challenge: z.union([z.enum(WEBHOOK_CHALLENGE_PRESET_NAMES), Rule, z.array(Rule)]).optional(),
    dedupe: z
      .union([Pointer, z.strictObject({ header: Header }), z.strictObject({ pointer: Pointer })])
      .optional(),
    filter: z
      .record(
        z.string(),
        z.union([
          Scalar,
          z.strictObject({ equals: Scalar }),
          z.strictObject({ in: z.array(Scalar).min(1).max(100) }),
          z.strictObject({ exists: z.boolean() }),
        ])
      )
      .optional(),
    /** The secret variable holding the signing secret, exactly `{{ env.NAME }}`. */
    signingSecret: z.string().max(200).optional(),
    /** A pointer (required), or `{ pointer, default? }` for an optional path. */
    inputMapping: z
      .record(
        z.string().min(1),
        z.union([Pointer, z.strictObject({ pointer: Pointer, default: Scalar.optional() })])
      )
      .optional(),
    ack: z.enum(['run', 'empty']).optional(),
  })
  .superRefine((value, ctx) => {
    for (const [key, condition] of Object.entries(value.filter ?? {})) {
      if (!(key === '' || (key.startsWith('/') && !/~(?![01])/u.test(key))))
        ctx.addIssue({
          code: 'custom',
          path: ['filter', key],
          message: `Filter keys are JSON pointers: write /${key.replaceAll('.', '/')} rather than ${key}.`,
        });
      const values =
        condition !== null && typeof condition === 'object'
          ? 'in' in condition
            ? condition.in
            : 'equals' in condition
              ? [condition.equals]
              : []
          : [condition];
      if (
        values.some(
          (item) => typeof item === 'string' && item.includes('{{') && !FILTER_ENV.test(item)
        )
      )
        ctx.addIssue({
          code: 'custom',
          path: ['filter', key],
          message:
            'Filter values are literals or exactly {{ env.NAME }} (an installation variable); other templates are not evaluated.',
        });
    }
    if (value.signingSecret !== undefined && !FILTER_ENV.test(value.signingSecret))
      ctx.addIssue({
        code: 'custom',
        path: ['signingSecret'],
        message:
          'signingSecret is exactly {{ env.NAME }}: one secret variable, with no other text around it.',
      });
    if (value.signingSecret !== undefined && !value.verify)
      ctx.addIssue({
        code: 'custom',
        path: ['signingSecret'],
        message:
          "signingSecret is set but verify is not. Set verify to a preset such as 'slack' or to { type: 'hmac', ... }.",
      });
    for (const [key, option] of Object.entries(value)) {
      if (key === 'filter' || key === 'signingSecret') continue;
      const path = templatePath(option, [key]);
      if (path)
        ctx.addIssue({
          code: 'custom',
          path,
          message:
            'Templates are read only in filter values and signingSecret; write a literal value here.',
        });
    }
    const auth = value.auth;
    if (auth && new Set(auth).size !== auth.length)
      ctx.addIssue({ code: 'custom', path: ['auth'], message: 'List each auth mode once.' });
    if (auth?.includes('signature') && !value.verify)
      ctx.addIssue({
        code: 'custom',
        path: ['verify'],
        message:
          "auth includes 'signature', so set verify to a preset such as 'github' or to { type: 'hmac', ... }.",
      });
    if (auth && !auth.includes('signature') && value.verify)
      ctx.addIssue({
        code: 'custom',
        path: ['auth'],
        message: "verify is set but auth does not include 'signature'. Add 'signature' to auth.",
      });
  });

export type WebhookTriggerOptions = z.infer<typeof WebhookOptionsSchema>;

/** Format a schema failure as `triggers.webhook.<path>: <message>` lines. */
export function formatWebhookIssues(error: z.ZodError, prefix: string): string {
  return error.issues
    .map((issue) => `${[prefix, ...issue.path.map(String)].join('.')}: ${issue.message}`)
    .join('\n');
}
