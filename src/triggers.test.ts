import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { compileAgent } from './compiler';
import {
  createAgent,
  createWorkflow,
  emailInputSchema,
  jsonSchema,
  type AgentOptions,
  type EmailInput,
} from './index';

const inputSchema = z.object({ text: z.string() });
const agent = (triggers: unknown) => () =>
  compileAgent(createAgent({ inputSchema, triggers } as AgentOptions)).manifest.triggers;
const workflow = (triggers: unknown) => () =>
  createWorkflow({ inputSchema, triggers } as never)
    .output(() => 1)
    .describe().triggers;

const alias = {
  address: 'invoices',
  allowlist: ['*@acme.com', 'ap@partner.com'],
};

describe('triggers: one shape for agents and workflows', () => {
  test('both kinds start by hand and over the API unless switched off', () => {
    for (const of of [agent, workflow]) {
      expect(of(undefined)()).toEqual({ manual: true, api: true });
      expect(of({ manual: false, api: false })()).toEqual({ manual: false, api: false });
    }
  });

  test('both kinds refuse the same mistakes', () => {
    for (const of of [agent, workflow]) {
      expect(of({ api: 'yes' })).toThrow(/triggers\.api/);
      expect(of({ schedule: '* * * * *' })).toThrow(/schedule/);
    }
  });

  test('both kinds take email addresses in the same format, stored as the part before the @', () => {
    const email = {
      enabled: true,
      aliases: [alias, { address: 'claims', allowlist: ['*'], replyConfig: { on: 'never' } }],
    };
    // Inbound mail is routed by `invoices`: a manifest that kept the whole address would receive nothing.
    const aliases = [{ ...alias, address: 'invoices' }, email.aliases[1]];
    for (const of of [agent, workflow])
      expect(of({ email })()).toMatchObject({ email: { enabled: true, aliases } });
    for (const address of ['Invoices', 'invoices+acme@agent.eigenpal.com'])
      expect(agent({ email: { aliases: [{ ...alias, address }] } })()).toMatchObject({
        email: { aliases: [{ address: 'invoices' }] },
      });
  });

  test('both kinds take a webhook, with the input mapped from the payload', () => {
    for (const of of [agent, workflow]) {
      expect(of({ webhook: true })()).toMatchObject({ webhook: { auth: ['bearer'] } });
      expect(of({ webhook: { inputMapping: { text: '/event/text' } } })()).toMatchObject({
        webhook: { inputMapping: { text: '/event/text' } },
      });
      expect(of({ webhook: { inputMapping: { missing: '/event/text' } } })).toThrow(
        'the input has no field "missing"'
      );
    }
  });

  test('an email can map its parts to the input, with attachments as files', () => {
    const email = {
      aliases: [alias],
      inputMapping: { text: '/email/subject' },
    };
    for (const of of [agent, workflow])
      expect(of({ email })()).toMatchObject({ email: { inputMapping: email.inputMapping } });
    expect(workflow({ email: { ...email, inputMapping: { nope: '/email/text' } } })).toThrow(
      'triggers.email.inputMapping.nope: the input has no field "nope"'
    );
  });

  test('both kinds check required fields even when the caller skips TypeScript', () => {
    for (const make of [agent, workflow]) {
      expect(make({ webhook: { inputMapping: {} } })).toThrow('triggers.webhook.inputMapping.text');
      expect(make({ email: { aliases: [alias], inputMapping: {} } })).toThrow(
        'triggers.email.inputMapping.text'
      );
    }
    const inputSchema = z.object({
      from: z.string(),
      extra: z.string().optional(),
      tag: z.string().default('inbox'),
    });
    expect(() =>
      createWorkflow({
        inputSchema,
        triggers: { email: { aliases: [alias], inputMapping: { from: '/email/from' } } },
      })
    ).not.toThrow();
  });

  test('the fields of a hand-written JSON Schema input can be mapped too', () => {
    const schema = jsonSchema<{ text: string }>({
      type: 'object',
      properties: { text: { type: 'string' } },
      required: ['text'],
    });
    const made = () =>
      createWorkflow({
        inputSchema: schema,
        triggers: { webhook: { inputMapping: { nope: '/x' } } },
      } as never);
    expect(made).toThrow('the input has no field "nope"');
    expect(() =>
      createWorkflow({
        inputSchema: schema,
        triggers: { webhook: { inputMapping: {} } },
      } as never)
    ).toThrow('triggers.webhook.inputMapping.text');
  });

  test.each([
    [
      'a foreign domain',
      { aliases: [{ address: 'invoices@acme.com', allowlist: ['*'] }] },
      /part before the @/,
    ],
    ['no allowlist', { aliases: [{ address: 'invoices' }] }, /Say who may send/],
    [
      'a bad sender',
      { aliases: [{ address: 'invoices', allowlist: ['acme.com'] }] },
      /'\*' for anyone/,
    ],
    ['no addresses', { aliases: [] }, /triggers\.email\.aliases/],
    ['an old key', { aliases: [{ address: 'invoices', allowlist: ['*'], reply: 'all' }] }, /reply/],
    ['a bare string', { aliases: ['invoices@agent.eigenpal.com'] }, /triggers\.email\.aliases\.0/],
  ])('refuses %s', (_label, email, message) => {
    expect(agent({ email })).toThrow(message);
    expect(workflow({ email })).toThrow(message);
  });

  test('refuses one address twice, however it is written', () => {
    const email = {
      aliases: [
        { address: 'invoices', allowlist: ['*'] },
        { address: 'Invoices@agent.eigenpal.com', allowlist: ['*'] },
      ],
    };
    expect(agent({ email })).toThrow(
      'createAgent(): triggers.email.aliases.1.address: This address is already in the list'
    );
  });
});

test('both manifests use the local alias that inbound mail looks up', () => {
  for (const make of [agent, workflow])
    expect(
      make({ email: { aliases: [{ ...alias, address: 'Invoices@agent.eigenpal.com' }] } })().email
        ?.aliases[0]?.address
    ).toBe('invoices');
});

test('both definitions reject invalid email paths and non-scalar defaults before mail arrives', () => {
  for (const make of [agent, workflow])
    for (const text of [
      'email/text',
      '/email/typo',
      '/attachments/-1',
      '/email/to/01',
      '/attachments/1.5',
      '/email/attachments/0/path',
      { pointer: '/email/text', default: {} },
    ])
      expect(make({ email: { aliases: [alias], inputMapping: { text } } })).toThrow(
        'triggers.email.inputMapping.text'
      );
});

test('the default email schema compiles for either kind and parses messages with and without files', async () => {
  const options = { inputSchema: emailInputSchema, triggers: { email: { aliases: [alias] } } };
  const flow = createWorkflow(options).output(({ input }) => ({
    from: input.email.from,
    subject: input.email.subject ?? '(no subject)',
    files: input.attachments?.map((file) => file.fileId) ?? [],
  }));
  const compiled = compileAgent(createAgent(options));
  const { $schema: _dialect, ...schema } = compiled.inputSchema!;
  expect(flow.describe().inputSchema).toEqual(schema);
  const input: EmailInput = {
    email: {
      from: 'ap@partner.com',
      to: ['invoices+acme@agent.eigenpal.com'],
      subject: null,
      text: null,
      messageId: null,
    },
    _trigger: { type: 'email', alias: 'invoices', invocationId: 'inv_1' },
  };
  expect(await flow.run(input)).toEqual({
    state: 'succeeded',
    output: { from: 'ap@partner.com', subject: '(no subject)', files: [] },
  });
  expect(await flow.run({ ...input, attachments: [{ fileId: 'file_1' }] })).toMatchObject({
    state: 'succeeded',
    output: { files: ['file_1'] },
  });
});
