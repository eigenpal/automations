// These intentionally invalid examples must remain TypeScript errors.
// Remove an @ts-expect-error comment to inspect the diagnostic in your IDE.
import { createAgent, llmJudge, weightedScore } from '@eigenpal/automations';
import { z } from 'zod';

const agent = createAgent({
  title: 'Typing examples',
  instructions: 'Return an invoice total.',
  outputSchema: z.strictObject({ total: z.number(), summary: z.string() }),
});

const evaluated = agent
  .defineEvaluator('accuracy', ({ actual, expected }) => {
    // Hover actual.total: number; expected?.total: number | undefined.
    // @ts-expect-error Output properties come from the agent schema.
    void actual.misspelled;
    // @ts-expect-error Dataset expectations may be absent or partial.
    void expected.total;
    return expected?.total === actual.total ? 1 : 0;
  })
  .defineEvaluator(
    'meaning',
    llmJudge({
      prompt: 'Does the summary preserve the expected facts?',
      select: ({ actual, expected }) => ({
        actual: actual.summary,
        expected: expected?.summary,
        // @ts-expect-error Judge selectors infer the agent output too.
        invalid: actual.unknownField,
      }),
    })
  );

const filesystemEvaluated = evaluated.withFilesystem({ cwd: null });
filesystemEvaluated.defineEvalPass(({ accuracy, meaning }) => accuracy === 1 || meaning >= 0.9);
const completed = filesystemEvaluated.defineEvalPass(() => true).withFilesystem();
// @ts-expect-error Final pass still closes evaluator registration.
completed.defineEvaluator('extra', () => 1);

// The authoring program excludes host and browser ambient APIs.
agent.defineEvaluator('isolated', () => {
  // @ts-expect-error Node process is unavailable in callbacks.
  void process;
  // @ts-expect-error Network fetch is unavailable in callbacks.
  void fetch;
  // @ts-expect-error Browser window is unavailable in callbacks.
  void window;
  return 1;
});

evaluated.defineEvalPass(({ accuracy, meaning }) => accuracy === 1 || meaning >= 0.9);
evaluated.defineEvalPass((scores) => {
  // @ts-expect-error Only registered evaluator names are available.
  return scores.typo >= 0.9;
});

evaluated.defineEvalPass(
  weightedScore({
    weights: { accuracy: 2, meaning: 1 },
    threshold: 0.9,
  })
);

import policy from './policies/tax-policy.md';
import checks from './skills/invoice-checks/SKILL.md';
// Always read: instructions (text and text files). Looked up when needed: files (documents and skills).
createAgent({ title: 'Portable', instructions: ['Check every invoice.', policy] });
createAgent({ title: 'Filesystem', files: [policy, checks] }).withFilesystem();
// @ts-expect-error A skill is a folder the agent looks up, never instructions.
createAgent({ title: 'Invalid', instructions: [checks] });
// @ts-expect-error Skills are files of the agent, not a filesystem option.
createAgent({ title: 'Invalid' }).withFilesystem({ skills: { checks } });
// @ts-expect-error Project files are imports, never unchecked version strings.
createAgent({ title: 'Invalid', dependencies: { 'workspace:resources.knowledge.typo': '1.0.0' } });
