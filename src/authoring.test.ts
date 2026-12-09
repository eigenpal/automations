import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { compileAgent } from './compiler';
import { createAgent, createTool, createWorkflow, DefinitionError } from './index';

describe('standalone authoring contract', () => {
  test('an agent without a title says it is required and what it is for', () => {
    expect(() => createAgent({} as never)).toThrow(
      "title is required: the name people see, for example createAgent({ title: 'Invoice reader', ... })"
    );
  });

  test('compiles an agent without platform libraries', () => {
    expect(compileAgent(createAgent({ title: 'Standalone', triggers: { api: false } }))).toEqual({
      schemaVersion: 1,
      kind: 'agent',
      manifest: {
        schemaVersion: 1,
        name: 'Standalone',
        filesystem: false,
        triggers: { api: false },
      },
    });
  });
  test('preserves required fields, constraints and file annotations', () => {
    const compiled = compileAgent(
      createAgent({
        title: 'Schema',
        inputSchema: z.strictObject({
          document: z.string().meta({ 'x-eigenpal-type': 'file' }),
          count: z.number().int().min(1),
          optional: z.string().optional(),
        }),
      })
    );
    expect(compiled.inputSchema?.required).toEqual(['document', 'count']);
    expect(compiled.inputSchema?.additionalProperties).toBe(false);
    expect(compiled.inputSchema?.properties).toMatchObject({
      document: { type: 'string', 'x-eigenpal-type': 'file' },
      count: { type: 'integer', minimum: 1 },
    });
  });
  test('preserves special JSON Schema keys as data', () => {
    const schema = JSON.parse(
      '{"type":"object","properties":{"__proto__":{"type":"string"},"constructor":{"type":"number"}}}'
    );
    const compiled = compileAgent(createAgent({ title: 'Raw schema', inputSchema: schema }));
    expect(compiled.inputSchema).toEqual(schema);
    expect(Object.hasOwn(compiled.inputSchema!.properties as object, '__proto__')).toBe(true);
  });
  test('rejects parsing effects rather than silently changing the contract', () => {
    expect(() =>
      compileAgent(
        createAgent({ title: 'Invalid', inputSchema: z.object({ text: z.string().trim() }) })
      )
    ).toThrow('inputSchema:');
  });
});

test('async tools fail during authoring or compilation even with raw JSON schemas', () => {
  const options = {
    description: 'Unsupported async tool',
    inputSchema: { type: 'object' },
    outputSchema: { type: 'object' },
    execute: async () => ({ ok: true }),
  };
  expect(() => createTool(options)).toThrow('synchronous');
  expect(() =>
    compileAgent(createAgent({ title: 'Raw tool', tools: { invalid: options } }))
  ).toThrow('synchronous');
});

test('the folder names an agent: createAgent takes no id', () => {
  const definition = createAgent({
    title: 'Friendly invoice reviewer',
    description: 'Inspect an invoice.',
  });
  expect(compileAgent(definition).manifest).not.toHaveProperty('id');
  expect(() => createAgent({ id: 'finance', title: 'Invalid' } as never)).toThrow(DefinitionError);
});

test('agent limits are plain keys, stored as the guards the worker enforces', () => {
  const definition = createAgent({
    title: 'Limited',
    maxTurns: 5,
    timeout: 60_000,
    maxCredits: 20,
  });
  expect(compileAgent(definition).manifest.guards).toEqual([
    { kind: 'turns', value: 5 },
    { kind: 'timeMs', value: 60_000 },
    { kind: 'credits', value: 20 },
  ]);
  expect(() => createAgent({ title: 'Bad', maxTurns: 0 })).toThrow(DefinitionError);
});

describe('webhook trigger signing secret', () => {
  const inputSchema = z.object({ text: z.string() });
  test('names a secret variable as exactly {{ env.NAME }}', () => {
    expect(() =>
      createWorkflow({
        inputSchema,
        triggers: {
          webhook: {
            auth: ['signature'],
            verify: 'slack',
            challenge: 'slack',
            signingSecret: '{{ env.SLACK_SIGNING_SECRET }}',
            inputMapping: { text: '/event/text' },
          },
        },
      })
    ).not.toThrow();
  });
  test('a non-exact template, or a template in another field, is refused while the file loads', () => {
    const load = (webhook: Record<string, unknown>) => () =>
      createWorkflow({ inputSchema, triggers: { webhook: webhook as never } });
    expect(load({ verify: 'slack', signingSecret: 'v0={{ env.SLACK_SIGNING_SECRET }}' })).toThrow(
      /triggers\.webhook\.signingSecret: signingSecret is exactly \{\{ env\.NAME \}\}/
    );
    expect(load({ verify: 'slack', signingSecret: 'a-literal-value' })).toThrow(DefinitionError);
    expect(load({ signingSecret: '{{ env.SLACK_SIGNING_SECRET }}' })).toThrow(
      /signingSecret is set but verify is not/
    );
    expect(
      load({ verify: { type: 'hmac', header: 'x-sig', prefix: '{{ env.SLACK_SIGNING_SECRET }}' } })
    ).toThrow(/triggers\.webhook\.verify\.prefix: Templates are read only in filter values/);
  });
});
