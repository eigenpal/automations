/**
 * Which files of a project are its automations: a copy of `discoverAutomations` in `@eigenpal/types`
 * (`git-source/discovery.ts`), which the compiler and the platform use. The SDK is published without
 * `@eigenpal/types`; schema-parity.test.ts holds the two together.
 *
 * Any `workflow.ts` is a workflow and any `agent.ts` an agent, in a folder of its own anywhere in the
 * project; the folder's name is the automation's name. Skipped: `node_modules`, dot folders and the
 * top-level `legacy/`. Pure: it never reads files.
 */
const ENTRY_FILES = { 'workflow.ts': 'workflow', 'agent.ts': 'agent' } as const;
const NAME = /^[a-z0-9][a-z0-9_-]*$/;

export interface FoundAutomation {
  kind: 'workflow' | 'agent';
  name: string;
  /** The automation's folder, project-relative. */
  dir: string;
  /** The entry file, project-relative. */
  entry: string;
}

/** The automations among `paths` (project-relative), and what is wrong with the others. */
export function findAutomations(paths: Iterable<string>): {
  automations: FoundAutomation[];
  problems: string[];
} {
  const problems: string[] = [];
  const byDir = new Map<string, FoundAutomation[]>();
  for (const raw of paths) {
    const path = raw.replace(/^\.\//, '').replace(/\\/g, '/');
    const parts = path.split('/');
    const kind = ENTRY_FILES[parts.at(-1) as keyof typeof ENTRY_FILES];
    if (!kind) continue;
    const dirs = parts.slice(0, -1);
    if (dirs[0] === 'legacy' || dirs.some((d) => d === 'node_modules' || d.startsWith('.')))
      continue;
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
    if (found.length > 1) problems.push(`${dir} holds both a workflow.ts and an agent.ts`);
    else automations.push(found[0]!);
  }
  const byName = new Map<string, FoundAutomation[]>();
  for (const a of automations) byName.set(a.name, [...(byName.get(a.name) ?? []), a]);
  const duplicates = new Set<string>();
  for (const [name, found] of byName)
    if (found.length > 1) {
      duplicates.add(name);
      problems.push(
        `"${name}" names more than one automation (${found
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
