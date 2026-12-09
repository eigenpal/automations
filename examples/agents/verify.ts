import type { ResourceFile } from '@eigenpal/automations';
import { compileAgent, projectFile } from '@eigenpal/automations/compiler';
import { Glob, plugin } from 'bun';
import { dirname, relative } from 'node:path';

// Verification harness only: `eigenpal check` and the deployment compiler capture imported files for
// real runs. Here an import of a .md, .docx or SKILL.md becomes the same reference, with its bytes.
const root = import.meta.dir;
async function captured(path: string): Promise<ResourceFile> {
  const file = Bun.file(path);
  return /\.(md|txt|csv|json|py|js|ts)$/.test(path)
    ? await file.text()
    : { encoding: 'base64', content: Buffer.from(await file.arrayBuffer()).toString('base64') };
}
plugin({
  name: 'project-files',
  setup(build) {
    build.onLoad({ filter: /\.(docx|xlsx|pdf|md|txt|csv)$/ }, async ({ path }) => {
      const skill = path.endsWith('/SKILL.md');
      const reference = skill
        ? { kind: 'skill' as const, path: relative(root, dirname(path)) }
        : { kind: 'file' as const, path: relative(root, path) };
      const files: Record<string, ResourceFile> = {};
      if (skill)
        for await (const name of new Glob('**/*').scan({ cwd: dirname(path), onlyFiles: true }))
          files[name] = await captured(`${dirname(path)}/${name}`);
      else files[reference.path.split('/').pop()!] = await captured(path);
      return { exports: { default: projectFile(reference, files) }, loader: 'object' };
    });
  },
});

const { default: empty } = await import('./agents/invoice/variants/empty.ts');
const evaluatedModule = await import('./agents/invoice/variants/evaluated.ts');
const { default: functional } = await import('./agents/invoice/variants/functional.ts');
const { default: projectRoot } = await import('./agents/invoice/variants/project-root.ts');
const { default: repository } = await import('./agents/invoice/variants/repository.ts');

const definitions = [
  functional,
  repository,
  projectRoot,
  empty,
  evaluatedModule.default,
  evaluatedModule.customPass,
  evaluatedModule.filesystemEvaluated,
].map((definition) => compileAgent(definition));
function check(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}
check(definitions[0]!.manifest.filesystem === false, 'Functional agent must not require a sandbox');
check(definitions[1]!.manifest.filesystem === true, 'Repository agent must opt into a sandbox');
check(definitions[1]!.manifest.workspace?.cwd === undefined, 'Default cwd must remain omitted');
check(
  Object.keys(definitions[1]!.resources ?? {}).length === 3 &&
    Object.keys(definitions[1]!.resources?.files?.files ?? {}).length === 2,
  'Its files (two documents, a template and a skill) must survive compilation'
);
check(
  definitions[0]!.manifest.instructions?.endsWith(
    'Use a concise factual summary and preserve the currency.'
  ) === true,
  'Instructions must join their text and the style file in order'
);
check(
  definitions[2]!.manifest.workspace?.cwd === '.',
  'Project root override must survive compilation'
);
check(definitions[3]!.manifest.workspace?.cwd === null, 'Empty workspace must remain explicit');
check(definitions[4]!.evaluation?.pass.kind === 'weighted', 'Weighted decision must compile');
check(definitions[5]!.evaluation?.pass.kind === 'callback', 'Custom decision must compile');
check(
  definitions[6]!.manifest.filesystem === true,
  'Evaluated agent must gain sandbox capabilities'
);
check(
  JSON.stringify(definitions[6]!.evaluation) === JSON.stringify(definitions[4]!.evaluation),
  'Filesystem variant must retain all evaluators and its pass rule'
);
console.log(
  'PASS: seven agent definitions, imported files and a skill, filesystem modes and both evaluation decisions. No agents or model calls were executed.'
);
