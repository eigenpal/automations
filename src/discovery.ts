/**
 * Which files of a project are its automations: a copy of `discoverAutomations` in `@eigenpal/types`
 * (`git-source/discovery.ts`), which the compiler and the platform use. The SDK is published without
 * `@eigenpal/types`; schema-parity.test.ts holds the two together.
 *
 * Any `workflow.ts` is a workflow and any `agent.ts` an agent, in a folder of its own anywhere in the
 * project; the folder's name is the automation's name. Skipped: `node_modules`, dot folders and the
 * top-level `legacy/`.
 *
 * A `parser.ts`, `extractor.ts` or `queue.ts` is a parser, an extractor or a queue when its default export is
 * made with the SDK's function for it; any other file of that name is a helper. Only its text tells, so they
 * are found only with `read`.
 */
import { parse, tokTypes } from '@babel/parser';
const ENTRY_FILES = { 'workflow.ts': 'workflow', 'agent.ts': 'agent' } as const;
const DEFINITION_FILES = {
  'parser.ts': { kind: 'parser', create: 'createParser' },
  'extractor.ts': { kind: 'extractor', create: 'createExtractor' },
  'queue.ts': { kind: 'queue', create: 'createQueue' },
} as const;
const NAME = /^[a-z0-9][a-z0-9_-]*$/;

export interface FoundAutomation {
  kind: 'workflow' | 'agent' | 'parser' | 'extractor' | 'queue';
  name: string;
  /** The automation's folder, project-relative. */
  dir: string;
  /** The entry file, project-relative. */
  entry: string;
}

/** Only a value default export can be a definition. Inspect identifier tokens too, so
 * imported aliases and local bindings work without mistaking literal examples for SDK calls.
 * Keep this in sync between the compiler and the published testing helpers. */
function isDefinitionSource(text: string, create: string): boolean {
  let file;
  try {
    file = parse(text, {
      sourceType: 'module',
      plugins: ['typescript', 'decorators-legacy'],
      tokens: true,
      errorRecovery: true,
    });
  } catch {
    // A broken entry must reach the compiler for a diagnostic instead of silently disappearing.
    return /\bexport\b/.test(text) && /\bcreate(?:Parser|Extractor|Queue)\b/.test(text);
  }

  const exported = file.program.body.find(
    (node) =>
      (node.type === 'ExportDefaultDeclaration' &&
        !['TSInterfaceDeclaration', 'TSDeclareFunction'].includes(node.declaration.type)) ||
      (node.type === 'ExportNamedDeclaration' &&
        node.exportKind !== 'type' &&
        node.specifiers.some(
          (specifier) =>
            specifier.type === 'ExportSpecifier' &&
            specifier.exportKind !== 'type' &&
            (specifier.exported.type === 'Identifier'
              ? specifier.exported.name
              : specifier.exported.value) === 'default'
        ))
  );
  if (!exported) return false;
  // Include a direct call to the wrong factory so the compiler can explain the mismatch.
  if (
    exported.type === 'ExportDefaultDeclaration' &&
    exported.declaration.type === 'CallExpression'
  ) {
    const { callee } = exported.declaration;
    if (callee.type === 'Identifier' && /^create(?:Parser|Extractor|Queue)$/.test(callee.name))
      return true;
  }
  return (
    file.tokens?.some((token) => token.type === tokTypes.name && token.value === create) ?? false
  );
}

/**
 * The definitions among `paths` (project-relative), and what is wrong with the others. `read` gives a file's
 * text; without it only workflows and agents are found.
 */
export function findAutomations(
  paths: Iterable<string>,
  read?: (path: string) => string | undefined
): {
  automations: FoundAutomation[];
  problems: string[];
} {
  const problems: string[] = [];
  const byDir = new Map<string, FoundAutomation[]>();
  for (const raw of paths) {
    const path = raw.replace(/^\.\//, '').replace(/\\/g, '/');
    const parts = path.split('/');
    const definition = DEFINITION_FILES[parts.at(-1) as keyof typeof DEFINITION_FILES];
    const kind = ENTRY_FILES[parts.at(-1) as keyof typeof ENTRY_FILES] ?? definition?.kind;
    if (!kind) continue;
    const dirs = parts.slice(0, -1);
    if (dirs[0] === 'legacy' || dirs.some((d) => d === 'node_modules' || d.startsWith('.')))
      continue;
    if (definition && !isDefinitionSource(read?.(path) ?? '', definition.create)) continue;
    if (!dirs.length) {
      problems.push(
        `${path} is not in a folder of its own; the folder that holds a ${kind} names it`
      );
      continue;
    }
    if (!dirs.every((d) => NAME.test(d))) {
      problems.push(`"${dirs.join('/')}" is not a valid ${kind} folder`);
      continue;
    }
    const dir = dirs.join('/');
    byDir.set(dir, [...(byDir.get(dir) ?? []), { kind, name: dirs.at(-1)!, dir, entry: path }]);
  }
  const automations: FoundAutomation[] = [];
  for (const [dir, found] of byDir) {
    if (found.length > 1)
      problems.push(
        `${dir} holds ${found.map((a) => a.entry.slice(dir.length + 1)).join(' and ')}; a folder is one definition`
      );
    else automations.push(found[0]!);
  }
  const byName = new Map<string, FoundAutomation[]>();
  for (const a of automations) byName.set(a.name, [...(byName.get(a.name) ?? []), a]);
  const duplicates = new Set<string>();
  for (const [name, found] of byName)
    if (found.length > 1) {
      duplicates.add(name);
      problems.push(
        `"${name}" names more than one definition (${found
          .map((a) => a.entry)
          .sort()
          .join(', ')})`
      );
    }
  return {
    automations: automations
      .filter((a) => !duplicates.has(a.name))
      .sort((a, b) => a.entry.localeCompare(b.entry)),
    problems,
  };
}
