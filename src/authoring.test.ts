import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { compileAgent } from './compiler';
import { createAgent, createTool, createWorkflow, DefinitionError, jsonSchema } from './index';

describe('standalone authoring contract', () => {
  test('an agent takes no title: its name is its folder', () => {
    expect(() => createAgent({ title: 'Invoice reader' } as never)).toThrow(
      "title was removed; the agent's name is its folder's name (`eigenpal upgrade` edits it)"
    );
  });

  test('compiles an agent without platform libraries', () => {
    expect(compileAgent(createAgent({ triggers: { api: false } }))).toEqual({
      schemaVersion: 1,
      kind: 'agent',
      manifest: {
        filesystem: false,
        triggers: { manual: true, api: false },
        enabled: true,
      },
    });
  });
  test('preserves required fields, constraints and file annotations', () => {
    const compiled = compileAgent(
      createAgent({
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
    const compiled = compileAgent(createAgent({ inputSchema: jsonSchema(schema) }));
    expect(compiled.inputSchema).toEqual(schema);
    expect(Object.hasOwn(compiled.inputSchema!.properties as object, '__proto__')).toBe(true);
  });
  test('rejects parsing effects rather than silently changing the contract', () => {
    expect(() =>
      compileAgent(createAgent({ inputSchema: z.object({ text: z.string().trim() }) }))
    ).toThrow('inputSchema:');
  });
});

test('async tools fail during authoring or compilation even with raw JSON schemas', () => {
  const options = {
    description: 'Unsupported async tool',
    inputSchema: jsonSchema({ type: 'object' }),
    outputSchema: jsonSchema({ type: 'object' }),
    execute: async () => ({ ok: true }),
  };
  // @ts-expect-error A tool returns its value, not a promise.
  expect(() => createTool(options)).toThrow('synchronous');
  expect(() => compileAgent(createAgent({ tools: { invalid: options as never } }))).toThrow(
    'synchronous'
  );
});

test('the folder names an agent: createAgent takes no id', () => {
  const definition = createAgent({
    description: 'Inspect an invoice.',
  });
  expect(compileAgent(definition).manifest).not.toHaveProperty('name');
  expect(() => createAgent({ id: 'finance' } as never)).toThrow(DefinitionError);
});

test('a limit must be above 0', () => {
  expect(() => createAgent({ maxTurns: 0 })).toThrow(DefinitionError);
  expect(() => createAgent({ timeout: -1 })).toThrow(DefinitionError);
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
