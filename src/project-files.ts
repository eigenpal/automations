/**
 * Imported project files outside the build. The build turns `import offerLetter from './offer-letter.docx'`
 * into `{ kind: 'file', path }` (a `SKILL.md` into `{ kind: 'skill', path }` of its folder), the path relative to
 * the project folder; an import `with { type: 'text' }` stays the file's text. A unit test imports the same
 * workflow with Vitest, Node or Bun, none of which knows such a file; the loaders here give it the same import:
 *
 * - Vitest: `eigenpalFiles()` from `@eigenpal/automations/vitest` in `vitest.config.ts`.
 * - Node and Bun: `loadProject()` registers them itself; a test that imports a workflow without it preloads
 *   `@eigenpal/automations/register` (`node --import`, Bun's `preload`).
 *
 * Only an import from a file of a project changes: the project is the importer's (the nearest folder with
 * `eigenpal.config.ts`, else the deepest project folder the loaders were given), and a file outside it, or an
 * import from outside every project or from node_modules, keeps what the runner makes of it.
 */
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** The extensions an import turns into a reference: `PROJECT_FILE_EXTENSIONS` of the build (a test holds them together). */
export const PROJECT_FILE_EXTENSIONS = ['docx', 'xlsx', 'pdf', 'md', 'txt', 'csv'] as const;
const PROJECT_FILE = new RegExp(`\\.(${PROJECT_FILE_EXTENSIONS.join('|')})$`, 'i');
const ROOT_CONFIG_FILE = 'eigenpal.config.ts';

/** A path as the loaders see it: absolute, symbolic links resolved (macOS `/tmp` is `/private/tmp`). */
function realPath(path: string): string {
  const absolute = resolve(path);
  try {
    return realpathSync(absolute);
  } catch {
    return absolute;
  }
}

/** The project folder of a file: the nearest folder with `eigenpal.config.ts`, else the deepest known root holding it. */
const configRoots = new Map<string, string | null>();
function projectRootOf(file: string, roots: Iterable<string>): string | undefined {
  const seen: string[] = [];
  let found: string | null | undefined;
  for (let dir = dirname(file); found === undefined; ) {
    if (configRoots.has(dir)) found = configRoots.get(dir);
    else if (existsSync(`${dir}${sep}${ROOT_CONFIG_FILE}`)) found = dir;
    else {
      seen.push(dir);
      const parent = dirname(dir);
      if (parent === dir) found = null;
      else dir = parent;
    }
  }
  for (const dir of seen) configRoots.set(dir, found);
  if (found) return found;
  let best: string | undefined;
  for (const root of roots)
    if (file.startsWith(`${root}${sep}`) && (!best || root.length > best.length)) best = root;
  return best;
}

/** `path`, relative to `root` with `/`, when it lies in the project and outside node_modules. */
function inProject(root: string, path: string): string | undefined {
  const inside = relative(root, path).split(sep).join('/');
  if (!inside || inside.startsWith('../') || isAbsolute(inside)) return undefined;
  if (inside.split('/').includes('node_modules')) return undefined;
  return inside;
}

/** The module of an imported project file, by its project-relative path. */
function referenceModule(path: string): string {
  const reference =
    path.split('/').pop() === 'SKILL.md'
      ? { kind: 'skill', path: path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '.' }
      : { kind: 'file', path };
  return `export default Object.freeze(${JSON.stringify(reference)});\n`;
}

/**
 * The project-relative path of the project file at `file` that `importer` imports (both absolute, symbolic
 * links resolved), or undefined when it is not one: another extension, an importer outside every project or in
 * node_modules, a file outside the importer's project. `roots` are project folders to fall back on when no
 * `eigenpal.config.ts` is found above the importer.
 */
export function projectFilePath(
  file: string,
  importer: string,
  roots: Iterable<string> = []
): string | undefined {
  if (!PROJECT_FILE.test(file)) return undefined;
  const root = projectRootOf(resolve(importer), roots);
  if (!root || inProject(root, resolve(importer)) === undefined) return undefined;
  return inProject(root, resolve(file));
}

/** The module an import of a project file gives: `projectFilePath` as the build's reference, or undefined. */
export function projectFileModule(
  file: string,
  importer: string,
  roots: Iterable<string> = []
): string | undefined {
  const path = projectFilePath(file, importer, roots);
  return path === undefined ? undefined : referenceModule(path);
}

/** Watch mode: an `eigenpal.config.ts` may have come or gone. */
function forgetProjectRoots(): void {
  configRoots.clear();
}

/**
 * `import text from './style.md' with { type: 'text' }` (in `code`) with `suffix` added to the specifier, or
 * undefined when the code has none. Vite and Bun hand a plugin no import attributes, so the loaders mark a text
 * import in the importer's source before it is resolved: Vite reads `?raw` as the file's text, Bun keeps the
 * attribute for a specifier the project file loader does not take.
 */
const TEXT_IMPORT =
  /(\b(?:from|import)\s*)(['"])([^'"?\n]+)\2(\s*with\s*\{\s*type\s*:\s*(['"])text\5\s*,?\s*\})/g;
export function markTextImports(code: string, suffix: string): string | undefined {
  if (!/\btext\b/.test(code)) return undefined;
  const marked = code.replace(
    TEXT_IMPORT,
    (_all, keyword: string, quote: string, specifier: string, attributes: string) =>
      `${keyword}${quote}${specifier}${suffix}${quote}${attributes}`
  );
  return marked === code ? undefined : marked;
}

/** The parts of a Vite plugin `eigenpalFiles()` uses; typed here so the package does not depend on Vite. */
export interface ProjectFilesVitePlugin {
  name: string;
  enforce: 'pre';
  configResolved(config: { root: string }): void;
  watchChange(): void;
  resolveId(
    this: {
      resolve(
        source: string,
        importer: string,
        options: { skipSelf: boolean }
      ): Promise<{ id: string; external?: boolean | string } | null>;
    },
    source: string,
    importer: string | undefined
  ): Promise<string | undefined>;
  load(id: string): string | undefined;
  transform(code: string, id: string): { code: string; map: null } | undefined;
}

const VIRTUAL = '\0eigenpal-file:';
const SCRIPT = /\.(?:[cm]?[jt]s|[jt]sx)$/;

/**
 * The Vitest (Vite) plugin: an imported project file is the reference the build gives it, and an import
 * `with { type: 'text' }` its text, so a test can import any workflow or agent of the project. Add it to
 * `vitest.config.ts`: `plugins: [eigenpalFiles()]`.
 */
export function eigenpalFiles(): ProjectFilesVitePlugin {
  let root = realPath(process.cwd());
  return {
    name: 'eigenpal-files',
    enforce: 'pre',
    configResolved(config) {
      root = realPath(config.root);
    },
    watchChange: forgetProjectRoots,
    async resolveId(source, importer) {
      // `?raw`, `?url` and other queries keep Vite's meaning (a text import is `?raw` by now).
      if (!importer || source.includes('?') || !PROJECT_FILE.test(source)) return undefined;
      if (importer.startsWith('\0') || importer.includes('?')) return undefined;
      const resolved = await this.resolve(source, importer, { skipSelf: true });
      if (!resolved || resolved.external || resolved.id.includes('?')) return undefined;
      const path = projectFilePath(realPath(resolved.id), realPath(importer), [root]);
      return path === undefined ? undefined : `${VIRTUAL}${path}`;
    },
    load(id) {
      return id.startsWith(VIRTUAL) ? referenceModule(id.slice(VIRTUAL.length)) : undefined;
    },
    transform(code, id) {
      if (id.startsWith('\0') || id.includes('?') || !SCRIPT.test(id)) return undefined;
      if (id.split(/[\\/]/).includes('node_modules')) return undefined;
      const marked = markTextImports(code, '?raw');
      return marked === undefined ? undefined : { code: marked, map: null };
    },
  };
}

/** Project folders `loadProject()` was given: where to look for a file's project without `eigenpal.config.ts`. */
const knownRoots = new Set<string>();
const escapeRegExp = (text: string) => text.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');

/**
 * Teach the running Node or Bun to import a project the way the build does: an imported project file is its
 * reference, an import `with { type: 'text' }` its text, and (Node) a relative `./x.js` import from a `.ts`
 * file finds `x.ts`. Once per process; `root` is remembered as a project folder.
 */
let registered: Promise<void> | undefined;
export function registerProjectLoaders(root?: string): Promise<void> {
  const folder = realPath(root ?? process.cwd());
  const bun = (globalThis as { Bun?: { plugin(plugin: BunPlugin): unknown } }).Bun;
  if (bun && !knownRoots.has(folder)) registerBunTextImports(bun, folder);
  knownRoots.add(folder);
  registered ??= (async () => {
    if (bun) {
      bun.plugin({
        name: 'eigenpal-files',
        setup(build) {
          // Bun hands a runtime plugin the specifier and its importer, never the import attributes: the
          // project's own scripts mark their text imports (`registerBunTextImports`) so they skip this filter.
          build.onResolve({ filter: PROJECT_FILE }, (args) => {
            if (!args.importer || !/^\.{0,2}\//.test(args.path)) return undefined;
            const file = resolve(dirname(args.importer), args.path);
            if (!existsSync(file)) return undefined;
            const path = projectFilePath(realPath(file), realPath(args.importer), knownRoots);
            return path === undefined ? undefined : { path, namespace: 'eigenpal-file' };
          });
          build.onLoad({ filter: /.*/, namespace: 'eigenpal-file' }, (args) => ({
            contents: referenceModule(args.path),
            loader: 'js',
          }));
        },
      });
      return;
    }
    // Node 22.15 added registerHooks and 22.18 loads TypeScript without a flag; typed here because
    // @types/node may be older than the Node that runs.
    const { registerHooks } = (await import('node:module')) as unknown as {
      registerHooks?: (hooks: { resolve: ResolveHook; load: LoadHook }) => unknown;
    };
    if (!registerHooks)
      throw new Error(
        `Loading an EigenPal project in tests needs Node.js 22.18 or later (this is ${process.versions.node}). Upgrade Node.js, or run the tests with Bun.`
      );
    registerHooks({ resolve: resolveProjectImport, load: loadProjectImport });
  })();
  return registered;
}

/**
 * Bun: a script of the project under `root` (outside node_modules) loads with each `with { type: 'text' }`
 * specifier marked, so that Bun reads that file as text. The plugin answers every file its filter matches,
 * so the filter is anchored to the project folder.
 */
function registerBunTextImports(bun: { plugin(plugin: BunPlugin): unknown }, root: string): void {
  const filter = new RegExp(`^${escapeRegExp(root)}[\\\\/].*\\.(?:m?[jt]s|[jt]sx)$`);
  bun.plugin({
    name: `eigenpal-text-imports:${root}`,
    setup(build) {
      build.onLoad({ filter }, async (args) => {
        const source = await readFile(args.path, 'utf8');
        const loader = args.path.endsWith('x')
          ? args.path.endsWith('tsx')
            ? 'tsx'
            : 'jsx'
          : args.path.endsWith('ts')
            ? 'ts'
            : 'js';
        const inside = inProject(root, args.path) !== undefined;
        return { contents: (inside && markTextImports(source, '?text')) || source, loader };
      });
    },
  });
}

interface BunPlugin {
  name: string;
  setup(build: {
    onResolve(
      options: { filter: RegExp },
      callback: (args: {
        path: string;
        importer: string;
      }) => { path: string; namespace: string } | undefined
    ): void;
    onLoad(
      options: { filter: RegExp; namespace?: string },
      callback: (args: {
        path: string;
      }) =>
        | { contents: string; loader: 'js' | 'jsx' | 'ts' | 'tsx' }
        | Promise<{ contents: string; loader: 'js' | 'jsx' | 'ts' | 'tsx' }>
    ): void;
  }): void;
}

type ImportAttributes = { type?: string };
type ResolveContext = { parentURL?: string; importAttributes?: ImportAttributes };
type ResolveResult = { url: string; format?: string | null; shortCircuit?: boolean };
type ResolveHook = (
  specifier: string,
  context: ResolveContext,
  next: (specifier: string, context: ResolveContext) => ResolveResult
) => ResolveResult;
type LoadContext = { importAttributes?: ImportAttributes };
type LoadHook = (
  url: string,
  context: LoadContext,
  next: (url: string, context: LoadContext) => unknown
) => unknown;

/** Marks a project file's URL with its project, which only the resolve hook (it knows the importer) can tell. */
const ROOT_PARAM = 'eigenpal-project';

/**
 * Node: an imported project file resolves to its URL marked with the importer's project, which the load hook
 * turns into its reference. And a project written for `"moduleResolution": "NodeNext"` imports its own
 * TypeScript files as `./policy.js`: Bun and bundlers find `policy.ts` for that, Node looks for `policy.js`
 * only, so a relative `.js` import from a `.ts` file that finds nothing is tried as `.ts`.
 */
const resolveProjectImport: ResolveHook = (specifier, context, next) => {
  const resolved = tsFallback(specifier, context, next);
  const parent = context.parentURL;
  if (context.importAttributes?.type || !parent?.startsWith('file:')) return resolved;
  if (!resolved.url.startsWith('file:') || !PROJECT_FILE.test(new URL(resolved.url).pathname))
    return resolved;
  const importer = fileURLToPath(parent);
  const file = fileURLToPath(resolved.url);
  if (projectFilePath(file, importer, knownRoots) === undefined) return resolved;
  const url = new URL(pathToFileURL(file).href);
  url.searchParams.set(ROOT_PARAM, projectRootOf(importer, knownRoots) ?? '');
  return { url: url.href, format: 'module', shortCircuit: true };
};

function tsFallback(
  specifier: string,
  context: ResolveContext,
  next: (specifier: string, context: ResolveContext) => ResolveResult
): ResolveResult {
  try {
    return next(specifier, context);
  } catch (error) {
    const relativeJs = /^\.{1,2}\/.*\.[cm]?js$/.test(specifier);
    const fromTs = /\.[cm]?tsx?$/.test(context.parentURL ?? '');
    if ((error as { code?: string }).code !== 'ERR_MODULE_NOT_FOUND' || !relativeJs || !fromTs)
      throw error;
    return next(specifier.replace(/\.([cm]?)js$/, '.$1ts'), context);
  }
}

/**
 * Node: a project file marked by the resolve hook is its reference. An import `with { type: 'text' }` of a
 * project file extension is the file's text, as in the build (Node has no text imports of its own).
 */
const loadProjectImport: LoadHook = (url, context, next) => {
  if (!url.startsWith('file:')) return next(url, context);
  const parsed = new URL(url);
  const root = parsed.searchParams.get(ROOT_PARAM);
  if (root) {
    parsed.search = '';
    const path = inProject(root, fileURLToPath(parsed.href));
    if (path !== undefined)
      return { format: 'module', source: referenceModule(path), shortCircuit: true };
  }
  if (context.importAttributes?.type === 'text' && PROJECT_FILE.test(parsed.pathname)) {
    const text = readFileSync(fileURLToPath(parsed.href), 'utf8');
    return {
      format: 'module',
      source: `export default ${JSON.stringify(text)};\n`,
      shortCircuit: true,
    };
  }
  return next(url, context);
};
