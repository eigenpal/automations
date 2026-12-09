import { expect, test } from 'bun:test';
import { compileAgent, projectFile } from './compiler';
import { createAgent } from './index';
import { AGENT_FILE_MESSAGES } from './resources';

// What the build makes of `import style from '../style.md'` and `import check from './check/SKILL.md'`:
// a reference, with the bytes the compiler captured beside it.
const style = projectFile(
  { kind: 'file', path: 'rules/style.md' },
  { 'style.md': 'Never invent amounts.\n' }
) as { kind: 'file'; path: string };
const tone = projectFile(
  { kind: 'file', path: 'rules/tone.txt' },
  { 'tone.txt': 'Write plainly.' }
) as { kind: 'file'; path: string };
const rates = projectFile(
  { kind: 'file', path: 'policies/rates.csv' },
  { 'rates.csv': 'rate\n0.2' }
) as { kind: 'file'; path: string };
const scan = projectFile(
  { kind: 'file', path: 'policies/scan.pdf' },
  { 'scan.pdf': { encoding: 'base64', content: 'JVBERg==' } }
) as { kind: 'file'; path: string };
const offer = projectFile(
  { kind: 'file', path: 'letters/offer-letter.docx' },
  { 'offer-letter.docx': { encoding: 'base64', content: 'UEsDBA==' } }
) as { kind: 'file'; path: string };
const check = projectFile(
  { kind: 'skill', path: 'skills/check' },
  {
    'SKILL.md': '---\nname: check\ndescription: Checks totals\n---\nRun scripts/check.py',
    'scripts/check.py': 'print(1)',
  }
) as { kind: 'skill'; path: string };

test("an agent's instructions join texts and text files in the order written, each file under its path", () => {
  const compiled = compileAgent(
    createAgent({ title: 'Invoice', instructions: [style, 'You review invoices.', tone] })
  );
  expect(compiled.manifest.instructions).toBe(
    '### rules/style.md\n\nNever invent amounts.\n\nYou review invoices.\n\n### rules/tone.txt\n\nWrite plainly.'
  );
  // Text only stays text, unlabeled; one file on its own is the file's text under its path.
  expect(
    compileAgent(createAgent({ title: 'x', instructions: 'Be brief.' })).manifest
  ).toMatchObject({ instructions: 'Be brief.' });
  expect(compileAgent(createAgent({ title: 'x', instructions: style })).manifest.instructions).toBe(
    '### rules/style.md\n\nNever invent amounts.'
  );
  // Instructions compile into the manifest, never into a resource.
  expect(compiled.resources).toBeUndefined();
});

test('instructions take text files only, and at most 200,000 characters', () => {
  expect(() => createAgent({ title: 'x', instructions: [scan] })).toThrow(
    AGENT_FILE_MESSAGES.instructionsNotText
  );
  expect(() => createAgent({ title: 'x', instructions: [] })).toThrow();
  // @ts-expect-error a skill is not instructions
  expect(() => createAgent({ title: 'x', instructions: check })).toThrow(
    AGENT_FILE_MESSAGES.instructionsSkill
  );
  // @ts-expect-error a skill is not instructions
  expect(() => createAgent({ title: 'x', instructions: ['Check.', check] })).toThrow(
    AGENT_FILE_MESSAGES.instructionsSkill
  );
  const huge = projectFile(
    { kind: 'file', path: 'rules/huge.md' },
    { 'huge.md': 'x'.repeat(199_990) }
  ) as { kind: 'file'; path: string };
  expect(() =>
    compileAgent(createAgent({ title: 'x', instructions: ['Eleven words of text.', huge] }))
  ).toThrow(AGENT_FILE_MESSAGES.instructionsTooLong);
  expect(() => createAgent({ title: 'x', instructions: 'x'.repeat(200_001) })).toThrow();
});

test("an agent's files: documents by project path, Word and Excel fillable, skills with their folder", () => {
  const compiled = compileAgent(
    createAgent({ title: 'Invoice', files: [rates, scan, offer, check] }).withFilesystem({
      cwd: null,
    })
  );
  expect(compiled.resources?.files).toEqual({
    kind: 'knowledge',
    name: "the agent's files",
    content: "Read and search the agent's 2 files.",
    files: {
      'policies/rates.csv': 'rate\n0.2',
      'policies/scan.pdf': { encoding: 'base64', content: 'JVBERg==' },
    },
  });
  expect(compiled.resources?.['offer-letter']).toEqual({
    kind: 'template',
    name: 'letters/offer-letter.docx',
    content: 'Read, inspect or fill letters/offer-letter.docx.',
    entry: 'letters/offer-letter.docx',
    files: { 'letters/offer-letter.docx': { encoding: 'base64', content: 'UEsDBA==' } },
  });
  const skill = compiled.resources?.check;
  expect(skill?.kind).toBe('skill');
  expect(skill?.name).toBe('skills/check');
  expect(skill?.entry).toBe('SKILL.md');
  expect(skill?.description).toBe('Checks totals');
  expect(skill?.files?.['scripts/check.py']).toBe('print(1)');
  expect(Object.keys(compiled.tools ?? {}).sort()).toEqual([
    'resource_list',
    'resource_read',
    'resource_search',
    'template_fill',
    'template_inspect',
  ]);
});

test('a skill needs the agent filesystem, said clearly', () => {
  expect(() => compileAgent(createAgent({ title: 'No sandbox', files: [check] }))).toThrow(
    AGENT_FILE_MESSAGES.skillNeedsFilesystem
  );
});

test('the wrong file, a duplicate or too many files fail clearly', () => {
  expect(() => createAgent({ title: 'x', files: [{ kind: 'file', path: 'a.ts' }] })).toThrow(
    AGENT_FILE_MESSAGES.filesType
  );
  expect(() => createAgent({ title: 'x', files: [rates, rates] })).toThrow(
    AGENT_FILE_MESSAGES.filesTwice
  );
  // agent.ts and AGENT.md count toward the 128 source files: files take 126.
  const file = (n: number, ext = 'md') => ({
    kind: 'file' as const,
    path: `policies/doc-${n}.${ext}`,
  });
  expect(
    createAgent({ title: 'x', files: Array.from({ length: 126 }, (_, n) => file(n)) }).files
  ).toHaveLength(126);
  expect(() =>
    createAgent({ title: 'x', files: Array.from({ length: 127 }, (_, n) => file(n)) })
  ).toThrow(AGENT_FILE_MESSAGES.filesTooMany);
  // Each Word or Excel file and each skill is a resource of its own: 31 of them, beside the documents.
  expect(
    createAgent({
      title: 'x',
      files: [...Array.from({ length: 31 }, (_, n) => file(n, 'docx')), rates],
    }).files
  ).toHaveLength(32);
  expect(() =>
    createAgent({
      title: 'x',
      files: [...Array.from({ length: 30 }, (_, n) => file(n, 'xlsx')), check, offer],
    })
  ).toThrow(AGENT_FILE_MESSAGES.filesTooManyResources);
});

test('a file the compiler did not capture is refused, not read from disk', () => {
  const agent = createAgent({
    title: 'Uncaptured',
    files: [{ kind: 'file', path: 'policies/other.md' }],
  });
  expect(() => compileAgent(agent)).toThrow('Run eigenpal check');
});

test('templates and skills named alike get distinct resource ids', () => {
  const a = projectFile(
    { kind: 'file', path: 'a/offer.docx' },
    { 'offer.docx': { encoding: 'base64', content: 'UEsDBA==' } }
  ) as { kind: 'file'; path: string };
  const b = projectFile(
    { kind: 'file', path: 'b/offer.xlsx' },
    { 'offer.xlsx': { encoding: 'base64', content: 'UEsDBA==' } }
  ) as { kind: 'file'; path: string };
  const compiled = compileAgent(createAgent({ title: 'x', files: [a, b] }));
  expect(compiled.resources?.offer?.name).toBe('a/offer.docx');
  expect(compiled.resources?.['offer-2']?.name).toBe('b/offer.xlsx');
});
