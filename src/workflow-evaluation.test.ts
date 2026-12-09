import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { compileAgent } from './compiler';
import { executeEvalPass, executeEvaluator } from './evaluation-chain';
import { createAgent, exactDiff, llmJudge, weightedScore } from './index';
import { createWorkflow } from './workflow/types';

const Output = z.object({ total: z.number(), summary: z.string() });
const agent = () => createAgent({ title: 'Invoice', outputSchema: Output });
const flow = () =>
  createWorkflow({ inputSchema: z.object({}), outputSchema: Output }).output(() => ({
    total: 1,
    summary: 'ok',
  }));

/** Run the same chain on an agent and a workflow; both must succeed or fail with the same message. */
function both(chain: (target: any) => unknown): { agent: unknown; workflow: unknown } {
  const run = (make: () => unknown) => {
    try {
      return { value: chain(make()) };
    } catch (error) {
      return { error: (error as Error).message };
    }
  };
  const a = run(agent);
  const w = run(flow);
  expect(w.error).toBe(a.error);
  return { agent: a.value, workflow: w.value };
}

describe('workflow evaluators chain like agent evaluators', () => {
  test('the compiled plan is the same for an agent and a workflow with the same evaluators', () => {
    const chain = (target: any) =>
      target
        .defineEvaluator(
          'fields',
          exactDiff<z.infer<typeof Output>, { total: number }>({
            select: (out) => ({ total: out.total as number }),
            options: { rules: { $: { numericTolerance: 0.01 } } },
          })
        )
        .defineEvaluator(
          'quality',
          llmJudge<z.infer<typeof Output>>({
            prompt: 'Is the summary faithful to the invoice?',
            select: ({ actual }) => ({ summary: actual.summary }),
            model: 'openai/gpt-6-luna',
          })
        )
        .defineEvaluator('positive', ({ actual }: any) => (actual.total > 0 ? 1 : 0))
        .defineEvalPass(weightedScore({ weights: { fields: 2, quality: 1 }, threshold: 0.8 }));
    const { agent: a, workflow: w } = both(chain);
    const plan = compileAgent(a as never).evaluation;
    expect(plan).toEqual({
      evaluators: {
        fields: { kind: 'exact_diff', options: { rules: { $: { numericTolerance: 0.01 } } } },
        quality: {
          kind: 'llm_judge',
          prompt: 'Is the summary faithful to the invoice?',
          model: 'openai/gpt-6-luna',
        },
        positive: { kind: 'custom' },
      },
      pass: { kind: 'weighted', weights: { fields: 2, quality: 1 }, threshold: 0.8 },
    });
    expect((w as ReturnType<typeof flow>).describe().evaluation).toEqual(plan!);
  });

  test("a judge names the fields only it grades, and sees the run's input", () => {
    const { workflow: w } = both((target: any) =>
      target
        .defineEvaluator(
          'quality',
          llmJudge<z.infer<typeof Output>>({
            prompt: 'Is the summary faithful to the invoice?',
            select: ({ actual, input }) => ({ summary: actual.summary, invoice: input as never }),
            judgedOnly: ['summary'],
          })
        )
        .defineEvalPass(weightedScore({ weights: { quality: 1 }, threshold: 0.7 }))
    );
    const built = w as any;
    expect(built.describe().evaluation.evaluators.quality).toEqual({
      kind: 'llm_judge',
      prompt: 'Is the summary faithful to the invoice?',
      judgedOnly: ['summary'],
    });
    expect(
      executeEvaluator(built.evaluation, 'quality', {
        actual: { total: 1, summary: 'ok' },
        expected: { total: 1 },
        input: { invoice: 'INV-7' },
      })
    ).toEqual({ summary: 'ok', invoice: { invoice: 'INV-7' } });
    expect(() =>
      llmJudge({ prompt: 'Is the summary faithful?', select: () => null, judgedOnly: ['a..b'] })
    ).toThrow('judgedOnly');
  });

  test('a judge can opt out of seeing the run input (input: false)', () => {
    const { workflow: w } = both((target: any) =>
      target
        .defineEvaluator(
          'tone',
          llmJudge<z.infer<typeof Output>>({
            prompt: 'Is the summary polite and clear?',
            select: ({ actual }) => ({ summary: actual.summary }),
            input: false,
          })
        )
        .defineEvalPass(weightedScore({ weights: { tone: 1 }, threshold: 0.7 }))
    );
    expect((w as any).describe().evaluation.evaluators.tone).toEqual({
      kind: 'llm_judge',
      prompt: 'Is the summary polite and clear?',
      input: false,
    });
    expect(() =>
      llmJudge({ prompt: 'Is the summary faithful?', select: () => null, input: 'no' as never })
    ).toThrow('llmJudge input must be true or false');
  });

  test('a callback pass compiles to the same plan and runs where the code runs', () => {
    const { workflow: w } = both((target: any) =>
      target
        .defineEvaluator('positive', ({ actual }: any) => (actual.total > 0 ? 1 : 0))
        .defineEvalPass(({ positive }: any) => positive === 1)
    );
    const built = w as any;
    expect(built.describe().evaluation).toEqual({
      evaluators: { positive: { kind: 'custom' } },
      pass: { kind: 'callback' },
    });
    expect(
      executeEvaluator(built.evaluation, 'positive', { actual: { total: 3 }, expected: undefined })
    ).toBe(1);
    expect(executeEvalPass(built.evaluation, { positive: 1 })).toBe(true);
    // The Scorers tab shows the code as written instead of a stub that throws.
    const code = built.describe().evaluationCode;
    expect(code.evaluators.positive).toContain('actual.total > 0');
    expect(code.pass).toContain('positive === 1');
    expect(() =>
      executeEvaluator(built.evaluation, 'missing', { actual: {}, expected: {} })
    ).toThrow('Unknown evaluator');
  });

  test.each([
    ['an invalid name', (t: any) => t.defineEvaluator('1st', () => 1)],
    ['a reserved name', (t: any) => t.defineEvaluator('constructor', () => 1)],
    ['a duplicate', (t: any) => t.defineEvaluator('a', () => 1).defineEvaluator('a', () => 1)],
    [
      'a 33rd evaluator',
      (t: any) => {
        let chain = t;
        for (let i = 0; i < 33; i++) chain = chain.defineEvaluator(`e${i}`, () => 1);
        return chain;
      },
    ],
    ['an async callback', (t: any) => t.defineEvaluator('a', async () => 1)],
    ['an invalid evaluator', (t: any) => t.defineEvaluator('a', { kind: 'nope' })],
    [
      'weights naming an unknown evaluator',
      (t: any) =>
        t
          .defineEvaluator('a', () => 1)
          .defineEvalPass({ kind: 'weighted', weights: { b: 1 }, threshold: 1 }),
    ],
    [
      'a threshold above 1',
      (t: any) =>
        t
          .defineEvaluator('a', () => 1)
          .defineEvalPass({ kind: 'weighted', weights: { a: 1 }, threshold: 2 }),
    ],
    [
      'an invalid pass',
      (t: any) => t.defineEvaluator('a', () => 1).defineEvalPass({ kind: 'nope' }),
    ],
  ])('%s fails the same way for both kinds', (_label, chain) => {
    both((target) => {
      chain(target);
      throw new Error('no error');
    });
  });

  test('each step returns a new frozen workflow; the pass closes registration', () => {
    const base = flow();
    const one = base.defineEvaluator('a', () => 1);
    const closed = one.defineEvalPass(({ a }) => a === 1);
    expect(base).not.toHaveProperty('evaluation');
    expect(base.describe()).not.toHaveProperty('evaluation');
    expect(base).not.toHaveProperty('defineEvalPass');
    expect(Object.keys((one as any).evaluation.evaluators)).toEqual(['a']);
    expect(Object.isFrozen(one)).toBe(true);
    expect(Object.isFrozen((one as any).evaluation.evaluators)).toBe(true);
    expect(closed).not.toHaveProperty('defineEvaluator');
    expect(closed).not.toHaveProperty('defineEvalPass');
    // The chain keeps the workflow itself: same steps, same run.
    expect(closed.describe().outline).toEqual(base.describe().outline);
  });

  test('a workflow whose evaluators have no pass rule cannot be described', () => {
    const open = flow().defineEvaluator('a', () => 1);
    expect(() => open.describe()).toThrow('Evaluation registration must end with defineEvalPass');
    // The message carries the fix with the evaluator names.
    expect(() => open.describe()).toThrow(
      'add .defineEvalPass(weightedScore({ weights: { "a": 1 }, threshold: 1 }))'
    );
    expect(() => compileAgent(agent().defineEvaluator('a', () => 1) as never)).toThrow(
      'Evaluation registration must end with defineEvalPass'
    );
  });

  test('the evaluation option is gone, with a pointer to the chain', () => {
    expect(() =>
      createWorkflow({ inputSchema: z.object({}), evaluation: { evaluators: [] } } as never)
    ).toThrow('Chain evaluators after .output(...)');
  });

  test('a loop body cannot define evaluators', () => {
    expect(() =>
      createWorkflow({ inputSchema: z.object({ items: z.array(z.string()) }) })
        .forEach({
          id: 'each',
          items: ({ input }) => input.items,
          do: (body, item) => body.output(() => item).defineEvaluator('a', () => 1) as never,
        })
        .output(() => null)
    ).toThrow('Evaluators score the whole workflow');
  });
});
