import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(import.meta.dir, '..');
const temporary = mkdtempSync(join(tmpdir(), 'eigenpal-authoring-pack-'));
function run(command: string[], cwd = root): string {
  const result = Bun.spawnSync(command, { cwd, stdout: 'pipe', stderr: 'pipe' });
  if (result.exitCode !== 0)
    throw new Error(`${command[0]} failed: ${result.stderr.toString()}${result.stdout.toString()}`);
  return result.stdout.toString();
}

try {
  rmSync(join(root, 'dist'), { recursive: true, force: true });
  run(['bun', 'run', 'build']);
  // npm 10 prints an array of packs, npm 11 an object keyed by package name.
  const packed = JSON.parse(
    run(['npm', 'pack', '--json', '--ignore-scripts', '--pack-destination', temporary])
  ) as unknown;
  const [pack] = (Array.isArray(packed) ? packed : Object.values(packed as object)) as {
    filename: string;
    files: { path: string }[];
  }[];
  for (const { path } of pack.files as { path: string }[]) {
    const allowed =
      [
        'package.json',
        'files.d.ts',
        'README.md',
        'AUTHORING.md',
        'LICENSE',
        'CHANGELOG.md',
      ].includes(path) ||
      (path.startsWith('dist/') && !/\.test\./.test(path));
    if (!allowed || path.startsWith('dist/migration.'))
      throw new Error(`Unexpected package file: ${path}`);
  }
  const destination = join(temporary, 'node_modules/@eigenpal/automations');
  mkdirSync(destination, { recursive: true });
  run(['tar', '-xzf', join(temporary, pack.filename), '--strip-components=1', '-C', destination]);
  symlinkSync(
    dirname(fileURLToPath(import.meta.resolve('zod/package.json'))),
    join(temporary, 'node_modules/zod'),
    'dir'
  );
  writeFileSync(join(temporary, 'package.json'), JSON.stringify({ type: 'module' }));
  writeFileSync(
    join(temporary, 'consumer.ts'),
    `
import { z } from 'zod';
import { createAgent, createTool, exactDiff, llmJudge, weightedScore, type EigenPalConfig, type InferInput } from '@eigenpal/automations';
import { compileAgent } from '@eigenpal/automations/compiler';
const agent = createAgent({ title: 'Consumer', inputSchema: z.object({ text: z.string() }) });
const input: InferInput<typeof agent> = { text: 'hello' };
const config = {} satisfies EigenPalConfig;
void config;
// @ts-expect-error the folder names an agent: createAgent takes no id
createAgent({id:'consumer',title:'Consumer'});
// @ts-expect-error published declarations must preserve required input fields
const invalid: InferInput<typeof agent> = {};
compileAgent(agent);
void input;
void invalid;
const tool=createTool({description:'Total',inputSchema:z.object({subtotal:z.number()}),outputSchema:z.object({total:z.number()}),execute:({ input: {subtotal} })=>({total:subtotal*1.2})});
// @ts-expect-error tool input is inferred from its schema
void tool.execute({input:{subtotal:'100'}});
// @ts-expect-error tools preserve their output shape
const wrong:string=tool.execute({input:{subtotal:100}}).total;
createAgent({title:'Typed',instructions:'Compute totals',maxTurns:5,timeout:10000,maxCredits:20,tools:{total:tool}}).withFilesystem({cwd:'agents/invoice',files:{'tax.txt':'0.2'},packages:{python:{numpy:'2.3.3'}}});
const variant=agent.withFilesystem({cwd:null,files:{'invoice.txt':'100'}});
const variantInput:InferInput<typeof variant>={text:'kept'};
// @ts-expect-error fluent variants retain the required input contract
const invalidVariant:InferInput<typeof variant>={};
// @ts-expect-error filesystem is a method, not a duplicate createAgent option
createAgent({title:'Old spelling',filesystem:true});
void variantInput;void invalidVariant;
void wrong;
const evaluated=createAgent({title:'Evaluated',outputSchema:z.object({total:z.number(),summary:z.string()})}).withFilesystem({cwd:null})
.defineEvaluator('fields',exactDiff({select:o=>({total:o.total})}))
.defineEvaluator('judge',llmJudge({prompt:'Check the summary facts.',select:({actual,expected})=>({actual:actual.summary,expected:expected?.summary})}));
compileAgent(evaluated.defineEvalPass(weightedScore({weights:{fields:2,judge:1},threshold:.8})));
// @ts-expect-error known output field names are enforced through llmJudge
createAgent({title:'Bad',outputSchema:z.object({total:z.number()})}).defineEvaluator('judge',llmJudge({prompt:'Check the summary facts.',select:({actual})=>actual.typo}));
// @ts-expect-error score names are exact
 evaluated.defineEvalPass(weightedScore({weights:{typo:1},threshold:.8}));
const completed=evaluated.defineEvalPass(scores=>scores.fields===1).withFilesystem({cwd:null});
compileAgent(completed);
// @ts-expect-error filesystem composition must not reopen evaluator registration
completed.defineEvaluator('extra',()=>1);
// @ts-expect-error filesystem composition must not reopen pass registration
completed.defineEvalPass(()=>true);
import { createStep, createWorkflow, days, file } from '@eigenpal/automations';
import { chunkText } from '@eigenpal/automations/helpers';
import { mockServices, runWorkflow } from '@eigenpal/automations/testing';
const Invoice = z.object({ vendor: z.string(), total: z.number() });
const toCents = createStep({ name: 'toCents', inputSchema: z.object({ total: z.number() }), outputSchema: z.object({ cents: z.number() }), execute: async ({ input: { total } }) => ({ cents: total * 100 }) });
const flow = createWorkflow({ inputSchema: z.object({ file: file() }), outputSchema: z.object({ vendor: z.string(), cents: z.number() }) })
  .step({ id: 'parse', type: 'ai.parse', input: ({ input }) => ({ file: input.file }) })
  .step({ id: 'extract', type: 'ai.extract', input: ({ steps }) => ({ text: steps.parse.text, schema: Invoice }) })
  .step({ id: 'cents', type: toCents, input: ({ steps }) => ({ total: steps.extract.total }) })
  .step({ id: 'chunks', type: 'code', execute: ({ steps }) => chunkText(steps.parse.text, { maxChars: 500 }).chunks.length })
  .step({ id: 'later', type: 'wait', input: { duration: days(1) } })
  .output(({ steps }) => ({ vendor: steps.extract.vendor, cents: steps.cents.cents }));
// @ts-expect-error steps are typed: extract has no field vendr
createWorkflow({ inputSchema: z.object({}) }).step({ id: 'x', type: 'ai.extract', input: { text: 't', schema: Invoice } }).output(({ steps }) => steps.x.vendr);
void runWorkflow(flow, { input: { file: { fileId: 'f1' } }, services: mockServices({}) });

`
  );
  run(
    [
      'node',
      fileURLToPath(import.meta.resolve('typescript/bin/tsc')),
      '--noEmit',
      '--strict',
      '--skipLibCheck',
      '--target',
      'ES2022',
      '--module',
      'NodeNext',
      '--moduleResolution',
      'NodeNext',
      'consumer.ts',
    ],
    temporary
  );
  run(
    [
      'node',
      '--input-type=module',
      '-e',
      `
    import assert from 'node:assert/strict';
    import * as sdk from '@eigenpal/automations';
    import { createAgent,createTool } from '@eigenpal/automations';
    import {z} from 'zod';
    import { compileAgent } from '@eigenpal/automations/compiler';
    const compiled = compileAgent(createAgent({ title: 'Consumer' }));
    assert.deepEqual(compiled.manifest, { schemaVersion: 1, name: 'Consumer', filesystem: false });
    assert.equal('maxCostUsd' in sdk,false);
    for (const gone of ['EigenPal','defineEvalSuite','dataset','maxTurns','maxTimeMs','maxCredits','StepFailed'])
      assert.equal(gone in sdk,false,gone);
    assert.equal(typeof sdk.StepFailedError,'function');
    const reviewed=createAgent({title:'Reviewed',outputSchema:z.object({total:z.number()})})
      .defineEvaluator('valid',({actual})=>Number(actual.total>=0))
      .defineEvalPass(({valid})=>valid===1);
    const filesystem=reviewed.withFilesystem({cwd:null});
    assert.equal(compileAgent(reviewed).manifest.filesystem,false);
    assert.equal(compileAgent(filesystem).manifest.filesystem,true);
    assert.deepEqual(compileAgent(filesystem).evaluation,compileAgent(reviewed).evaluation);
    assert.equal('defineEvaluator' in filesystem,false);
    assert.equal('defineEvalPass' in filesystem,false);
    const typed=compileAgent(createAgent({title:'Typed',maxCredits:20,tools:{total:createTool({description:'Total',inputSchema:z.object({subtotal:z.number()}),outputSchema:z.object({total:z.number()}),execute:({ input: {subtotal} })=>({total:subtotal*1.2})})}}));
    assert.equal(typed.tools.total.outputSchema.properties.total.type,'number');
    assert.deepEqual(typed.manifest.guards,[{kind:'credits',value:20}]);
    const unconstrained = compileAgent(createAgent({title:'Unconstrained',inputSchema:{},outputSchema:{}}));
    assert.deepEqual(unconstrained.inputSchema,{});
    assert.deepEqual(unconstrained.outputSchema,{});
    await assert.rejects(import('@eigenpal/automations/migration'), { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' });
    const { createWorkflow, file } = sdk;
    const { mockServices, runWorkflow } = await import('@eigenpal/automations/testing');
    const { chunkText } = await import('@eigenpal/automations/helpers');
    const { STEP_REGISTRY, describeProject } = await import('@eigenpal/automations/runtime');
    await assert.rejects(import('@eigenpal/automations/compat'), { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' });
    assert.equal(STEP_REGISTRY['ai.parse'].today, 'ai.parse-v2');
    const flow = createWorkflow({ inputSchema: z.object({ file: file(), text: z.string() }) })
      .step({ id: 'kind', type: 'ai.classify', input: ({ input }) => ({ text: input.text, labels: ['a', 'b'] }) })
      .step({ id: 'chunks', type: 'code', execute: ({ input }) => chunkText(input.text, { maxChars: 100 }).summary.totalChunks })
      .output(({ steps }) => ({ label: steps.kind.label, chunks: steps.chunks }));
    const result = await runWorkflow(flow, { input: { file: { fileId: 'f1' }, text: 'hello' }, services: mockServices({ 'ai.classify': () => ({ label: 'b', confidence: 'high', reason: '' }) }) });
    assert.deepEqual(result, { state: 'succeeded', output: { label: 'b', chunks: 1 } });
    const described = describeProject({ demo: flow }).demo;
    assert.equal(described.schemaVersion, 1);
    assert.equal(described.outline.length, 2);
    const runtime = await import('@eigenpal/automations/runtime');
    assert.equal('FORMER_NAMES' in runtime, false);
    const { eigenpalFiles } = await import('@eigenpal/automations/vitest');
    assert.equal(eigenpalFiles().name, 'eigenpal-files');
    await import('@eigenpal/automations/register');
  `,
    ],
    temporary
  );
  // A test preloading the packed register imports project files the way the build does.
  writeFileSync(join(temporary, 'eigenpal.config.ts'), 'export default {};\n');
  writeFileSync(join(temporary, 'letter.docx'), 'PK');
  writeFileSync(join(temporary, 'style.md'), '# Style\n');
  writeFileSync(
    join(temporary, 'files.mjs'),
    `
import assert from 'node:assert/strict';
import letter from './letter.docx';
import style from './style.md' with { type: 'text' };
assert.deepEqual(letter, { kind: 'file', path: 'letter.docx' });
assert.equal(Object.isFrozen(letter), true);
assert.equal(style, '# Style\\n');
`
  );
  run(['node', '--import', '@eigenpal/automations/register', 'files.mjs'], temporary);
  const manifest = JSON.parse(readFileSync(join(destination, 'package.json'), 'utf8'));
  if (manifest.dependencies)
    throw new Error('Authoring package must not depend on platform packages');
  console.log('Packed package: Node ESM imports and standalone TypeScript consumer passed');
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
