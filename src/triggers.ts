/**
 * How an automation starts: the same for workflows and agents. `createWorkflow` and `createAgent` check it
 * here when the file is loaded, and both manifests hold what {@link normalizeTriggers} gives.
 */
import { z } from 'zod';
import { parseCron } from './cron.js';
import type { EmailInput } from './email-input.js';
import type { fieldsOf } from './schema-check.js';
import {
  formatWebhookIssues,
  WebhookOptionsSchema,
  type WebhookTriggerOptions,
} from './webhook-trigger.js';
import { DefinitionError } from './workflow/errors.js';
import type { SchemaType } from './workflow/values.js';

type Scalar = string | number | boolean | null;
/** A mapping builds the input before Zod applies defaults or transforms. */
export type TriggerInput<S> = [S] extends [never]
  ? unknown
  : S extends { readonly _zod: { readonly input: infer Input } }
    ? Input
    : SchemaType<S>;

type Fallback<T> = undefined extends T ? { default?: T & Scalar } : { default: T & Scalar };
/** A JSON pointer selects the whole payload ('') or a path into it. */
export type JsonPointer = '' | `/${string}`;
/** Map every required input. An optional pointer needs a fallback for a required field. */
export type InputMapping<I, Pointer extends string = JsonPointer> = unknown extends I
  ? Record<string, Pointer | { pointer: Pointer; default?: Scalar }>
  : { [K in keyof I]: Pointer | ({ pointer: Pointer } & Fallback<I[K]>) };
/** The webhook options, with `inputMapping` checked against the input. */
export type WebhookTrigger<I> = Omit<WebhookTriggerOptions, 'inputMapping'> & {
  /** Input fields mapped to JSON pointers in the payload. Without it, the payload is the input. */
  inputMapping?: InputMapping<I>;
};

/** One address people write to. Every accepted email starts a run. */
export interface EmailAlias {
  /**
   * The part of the address you choose: `invoices` receives mail at `invoices+<your organization>@agent.eigenpal.com`.
   * `invoices@agent.eigenpal.com` means the same. Unique in the organization.
   */
  address: string;
  /** Who may start a run: `['*']` anyone, `['*@acme.com']` a domain, or exact addresses. `[]` accepts nobody. */
  allowlist: string[];
  /** Send results to Reply-To or From by default. `on: 'never'` mutes replies. `mode: 'all'` can copy other participants. */
  replyConfig?: { on?: 'always' | 'never'; mode?: 'sender' | 'all' };
  /** Verify the From domain by default. Set to false only if you can trust an unverified sender. */
  requireSenderAuth?: boolean;
  /** false keeps the address and takes no mail. Default true. */
  enabled?: boolean;
}

/** JSON pointers into an incoming message. Top-level attachments are files. */
const index = z.number().int().nonnegative();
const directPointer = z.enum([
  '/email',
  '/email/from',
  '/email/to',
  '/email/subject',
  '/email/text',
  '/email/messageId',
  '/email/attachments',
  '/attachments',
  '/_trigger',
  '/_trigger/type',
  '/_trigger/alias',
  '/_trigger/invocationId',
]);
const metadataKey = z.enum(['filename', 'field', 'size']);
// A number in a template literal also accepts negative numbers, fractions and leading zeros.
type DecimalIndex = '0' | (`${bigint}` & `${1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9}${string}`);
export type EmailPointer =
  | z.infer<typeof directPointer>
  | `/email/to/${DecimalIndex}`
  | `/attachments/${DecimalIndex}`
  | `/email/attachments/${DecimalIndex}`
  | `/email/attachments/${DecimalIndex}/${z.infer<typeof metadataKey>}`;
const emailPointer = z
  .union([
    directPointer,
    z.templateLiteral(['/email/to/', index]),
    z.templateLiteral(['/attachments/', index]),
    z.templateLiteral(['/email/attachments/', index]),
    z.templateLiteral(['/email/attachments/', index, '/', metadataKey]),
  ])
  .refine((path) => !/\/(?:-|0\d)/.test(path), 'Use a zero-based array index')
  .transform((path) => path as EmailPointer);

// Resolve the finite set of supported paths against the SDK input schema. A required
// pointer rejects missing entries, so only null (a present value) can reach the field.
type FieldAt<T, K extends string> = T extends readonly (infer Item)[]
  ? Item
  : K extends keyof T
    ? T[K]
    : never;
type ValueAt<T, Path extends string> = Path extends `/${infer Key}/${infer Rest}`
  ? ValueAt<NonNullable<FieldAt<T, Key>>, `/${Rest}`>
  : Path extends `/${infer Key}`
    ? Exclude<FieldAt<T, Key>, undefined>
    : never;
type PointersFor<Value> = {
  [P in EmailPointer]: ValueAt<EmailInput, P> extends Value ? P : never;
}[EmailPointer];

/** Map all required fields. Only an optional field can omit its default on a missing or null value. */
export type EmailInputMapping<I = unknown> = unknown extends I
  ? InputMapping<I, EmailPointer>
  : {
      [K in keyof I]: PointersFor<I[K]> | ({ pointer: PointersFor<I[K] | null> } & Fallback<I[K]>);
    };

export interface EmailTrigger<I = unknown> {
  /** false switches every address off. Default true. */
  enabled?: boolean;
  aliases: EmailAlias[];
  /**
   * Map only the fields you need. Use `/attachments/0` for one file or `/attachments` for all.
   * Parsers and extractors default to `{ files: '/attachments' }`. For workflows and
   * agents, use `emailInputSchema` without a mapping for the message and delivery metadata.
   */
  inputMapping?: EmailInputMapping<I>;
}

/**
 * Five cron fields (minute, hour, day of month, month, day of week) in UTC: `'0 6 * * *'` is every day at 06:00.
 * Use a list of up to 10 for times that one string cannot express. A time that two of them name starts one run.
 */
export type CronSchedule = string | readonly string[];
/** A schedule that can be switched off and stay in the code. */
export interface CronTrigger {
  schedule: CronSchedule;
  /** false keeps the schedule and starts nothing. Default true. */
  enabled?: boolean;
}

export interface Triggers<I = unknown> {
  /** Runs started by a person in Studio. On unless set to false. */
  manual?: boolean;
  /** `POST /v1/runs` and `eigenpal run`. On unless set to false. */
  api?: boolean;
  /** Start a run from an inbound email. */
  email?: EmailTrigger<I>;
  /** `true` is short for `{ auth: ['bearer'] }`. */
  webhook?: boolean | WebhookTrigger<I>;
  /**
   * Start a run at set times, in UTC: `'0 6 * * *'`. The run gets no input, so every input is optional or has
   * a default. `{ schedule: '0 6 * * *', enabled: false }` keeps the schedule and starts nothing.
   */
  cron?: CronSchedule | CronTrigger;
}

/** The triggers as a manifest holds them: `manual` and `api` filled in, email addresses as the part before the @, schedules as a list, the rest as written. */
export interface NormalizedTriggers {
  manual: boolean;
  api: boolean;
  email?: EmailTrigger<unknown>;
  webhook?: WebhookTriggerOptions;
  cron?: { schedule: string[]; enabled: boolean };
}

const domain = '[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+';
const ALLOWED_SENDER = new RegExp(`^(?:\\*|\\*@${domain}|[^@\\s*]+@${domain})$`, 'i');
const ADDRESS = /^[a-z0-9][a-z0-9._-]{0,63}(?:\+[a-z0-9._-]+)?(?:@agent\.eigenpal\.com)?$/i;

const mapping = z.record(
  z.string().min(1),
  z.union([
    emailPointer,
    z.strictObject({
      pointer: emailPointer,
      default: z.union([z.string(), z.number(), z.boolean(), z.null()]).optional(),
    }),
  ])
);
/** `Invoices@agent.eigenpal.com` as `invoices`: what inbound mail is routed by, and all a manifest holds. */
const localPart = (address: string) => address.toLowerCase().split('@')[0]!.split('+')[0]!;
const aliasSchema = z.strictObject({
  address: z
    .string()
    .regex(
      ADDRESS,
      "Use the part before the @ ('invoices'), or a whole address on agent.eigenpal.com"
    )
    .transform(localPart),
  allowlist: z.array(
    z
      .string()
      .regex(
        ALLOWED_SENDER,
        "Use '*' for anyone, '*@acme.com' for a domain, or an address such as 'ap@partner.com'"
      ),
    { error: "Say who may send: allowlist: ['*@acme.com', 'ap@partner.com'], or ['*'] for anyone" }
  ),
  replyConfig: z
    .strictObject({
      on: z.enum(['always', 'never']).optional(),
      mode: z.enum(['sender', 'all']).optional(),
    })
    .optional(),
  requireSenderAuth: z.boolean().optional(),
  enabled: z.boolean().optional(),
});
const MAX_SCHEDULES = 10;
/** One readable sentence for each mistake: a union would only say "Invalid input". */
const cronSchema = z.unknown().transform((written, context) => {
  const fail = (message: string, path: (string | number)[] = []) => {
    context.addIssue({ code: 'custom', message, path });
    return z.NEVER;
  };
  const isObject = !!written && typeof written === 'object' && !Array.isArray(written);
  const { schedule, enabled, ...rest } = (isObject ? written : { schedule: written }) as Record<
    string,
    unknown
  >;
  const [unknown] = Object.keys(rest);
  if (unknown) return fail(`"${unknown}" is not an option. The options are schedule and enabled.`);
  if (enabled !== undefined && typeof enabled !== 'boolean')
    return fail('Use true or false.', ['enabled']);
  const list: unknown[] = Array.isArray(schedule) ? schedule : [schedule];
  if (!list.length || !list.every((item) => typeof item === 'string'))
    return fail(
      "Write a schedule such as '0 6 * * *' (every day at 06:00 UTC), a list of them, or { schedule, enabled }."
    );
  if (list.length > MAX_SCHEDULES) return fail(`Use at most ${MAX_SCHEDULES} schedules.`);
  try {
    list.forEach((item) => parseCron(item));
  } catch (error) {
    return fail((error as Error).message);
  }
  // One spelling of the same schedule: a deploy that only changes spaces changes nothing.
  const schedules = [...new Set(list.map((item) => item.trim().split(/\s+/).join(' ')))];
  return { schedule: schedules, enabled: enabled ?? true };
});
export const triggersSchema = z.strictObject({
  manual: z.boolean().optional(),
  api: z.boolean().optional(),
  email: z
    .strictObject({
      enabled: z.boolean().optional(),
      aliases: z
        .array(aliasSchema)
        .min(1)
        .max(20)
        .superRefine((list, context) => {
          list.forEach(({ address }, index) => {
            if (list.findIndex((other) => other.address === address) !== index)
              context.addIssue({
                code: 'custom',
                path: [index, 'address'],
                message:
                  'This address is already in the list: name each address once, with all its settings',
              });
          });
        }),
      inputMapping: mapping.optional(),
    })
    .optional(),
  webhook: z.union([z.boolean(), z.record(z.string(), z.unknown())]).optional(),
  cron: cronSchema.optional(),
});

/** Check `triggers` and fill in its defaults. `where` names the call for the error. */
export function normalizeTriggers(
  where: `${string}()`,
  triggers: unknown,
  inputFields?: ReturnType<typeof fieldsOf>
): NormalizedTriggers {
  const parsed = triggersSchema.safeParse(triggers ?? {});
  if (!parsed.success)
    // `issues` stays on the error: the platform's agent compiler reports the field from it.
    throw Object.assign(
      new DefinitionError(
        `${where}: ${parsed.error.issues
          .map((issue) => `${['triggers', ...issue.path.map(String)].join('.')}: ${issue.message}`)
          .join('; ')}`
      ),
      {
        issues: parsed.error.issues.map((issue) => ({
          ...issue,
          path: ['triggers', ...issue.path],
        })),
      }
    );
  const { manual, api, email, webhook, cron } = parsed.data;
  const hook =
    webhook && typeof webhook === 'object' ? WebhookOptionsSchema.safeParse(webhook) : null;
  if (hook && !hook.success)
    throw new DefinitionError(formatWebhookIssues(hook.error, 'triggers.webhook'));
  for (const [trigger, fields] of [
    ['webhook', hook?.success ? hook.data.inputMapping : undefined],
    ['email', email?.inputMapping],
  ] as const) {
    if (!inputFields || !fields) continue;
    for (const field of Object.keys(fields))
      if (!inputFields.names.includes(field))
        throw new DefinitionError(
          `triggers.${trigger}.inputMapping.${field}: the input has no field "${field}".`
        );
    for (const field of inputFields.required)
      if (!Object.hasOwn(fields, field))
        throw new DefinitionError(
          `triggers.${trigger}.inputMapping.${field}: map the required input "${field}".`
        );
  }
  const [required] = (cron && inputFields?.required) || [];
  if (required !== undefined)
    throw new DefinitionError(
      `triggers.cron: a scheduled run gets no input, so make the required input "${required}" optional or, in a workflow, give it a default.`
    );
  return {
    manual: manual ?? true,
    api: api ?? true,
    ...(email ? { email } : {}),
    ...(webhook === true ? { webhook: { auth: ['bearer'] } } : hook ? { webhook: hook.data } : {}),
    ...(cron ? { cron } : {}),
  };
}
