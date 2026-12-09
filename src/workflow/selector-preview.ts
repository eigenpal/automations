/**
 * What a selector reads, for the outline only. A step written `input: ({ steps }) => ({ text: steps.parse.text })`
 * has no plain settings, so Studio would show nothing for it. `previewSelector` calls the selector once, while
 * the file is loaded, with stand-ins for `input`, `steps`, `env` and `runId` that record what it touches, and
 * gives back the settings with each read written as a template (`{{ steps.parse.output.text }}`), the form the
 * builder already draws. Selectors are synchronous and pure (`eigenpal check` refuses I/O in them), so nothing
 * runs. Display only: a run calls the selector on real values.
 *
 * It only shows what it can show truthfully. A selector that decides (`? :`, `&&`, `||`, `!`, `==`, `if`,
 * `typeof`, also inside a template string's `${...}`), computes with a read (arithmetic, comparison), spreads one, or touches more than {@link BUDGET} values gives
 * no preview at all, rather than one arm or a made-up value. `eigenpal check` (`computed-input`) asks authors to
 * move that logic into a code step, so the input of a platform step stays something Studio can draw.
 */
const PATH = Symbol('eigenpal.selectorPath');
/** Stand-in reads one preview may make: a selector that loops on a stand-in (`while (s.includes(' '))`) ends. */
const BUDGET = 2_000;

class Unfollowable extends Error {}

let spent = 0;
let previewing = false;
/** Whether a selector is being previewed: a loop body's `item` and `index` are stand-ins then. */
export const isPreviewing = (): boolean => previewing;

function spend(): void {
  spent += 1;
  if (spent > BUDGET) throw new Unfollowable('budget');
}

/** `a.b` for a plain name, `a[0]` and `a["my-field"]` otherwise, as the builder's templates read. */
const child = (path: string, key: string): string =>
  /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key)
    ? `${path}.${key}`
    : /^\d+$/.test(key)
      ? `${path}[${key}]`
      : `${path}[${JSON.stringify(key)}]`;

/**
 * A stand-in for a value the selector reads at `path`. Reading a field goes one level down; calling a method
 * (`.map`, `.join`, `.filter`) stands for "computed from" the value it was called on. Used as a string (a
 * template literal) it is its template; used as a number, compared or spread, the preview stops.
 */
export function standIn(path: string): unknown {
  const template = `{{ ${path} }}`;
  const parent = path.replace(/(\.[A-Za-z_$][A-Za-z0-9_$]*|\[[^\]]*\])$/, '') || path;
  return new Proxy(function standInValue() {}, {
    get(_target, key) {
      spend();
      if (key === PATH) return path;
      if (key === Symbol.toPrimitive)
        return (hint: string) => {
          if (hint === 'string') return template;
          throw new Unfollowable('computed');
        };
      if (key === 'toString' || key === 'toJSON') return () => template;
      if (key === 'valueOf' || key === Symbol.iterator) throw new Unfollowable('computed');
      if (typeof key === 'symbol' || key === 'then') return undefined;
      return standIn(child(path, key));
    },
    apply() {
      spend();
      return standIn(parent);
    },
    ownKeys() {
      throw new Unfollowable('spread');
    },
    has() {
      throw new Unfollowable('computed');
    },
  });
}

const isStandIn = (value: unknown): value is { [PATH]: string } =>
  typeof value === 'function' && typeof (value as { [PATH]?: unknown })[PATH] === 'string';

/** `steps.<id>` is that step's output; the builder writes it `steps.<id>.output`. */
const stepsStandIn = new Proxy(Object.freeze({}), {
  get: (_target, key) => {
    spend();
    return typeof key === 'string' ? standIn(`steps.${key}.output`) : undefined;
  },
  ownKeys: () => {
    throw new Unfollowable('spread');
  },
});
const envStandIn = new Proxy(Object.freeze({}), {
  get: (_target, key) => (typeof key === 'string' ? `{{ env.${key} }}` : undefined),
  ownKeys: () => {
    throw new Unfollowable('spread');
  },
});

/** Stand-ins replaced by their templates; anything else kept as written. */
function settle(value: unknown, depth = 0): unknown {
  if (depth > 32) throw new Unfollowable('deep');
  if (isStandIn(value)) return `{{ ${value[PATH]} }}`;
  if (typeof value === 'number' && !Number.isFinite(value)) throw new Unfollowable('computed');
  if (Array.isArray(value)) return value.map((item) => settle(item, depth + 1));
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype)
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, settle(v, depth + 1)]));
  return value;
}

/**
 * A selector that decides gives no preview: a stand-in is always truthy, so it would show one arm as fact.
 * `!x` and `x === y` never reach a stand-in's traps either (a stand-in is a function, never equal to a value),
 * so negation and equality decide too.
 */
const DECIDES = /((?<!\?)\?(?![.?])|&&|\|\||!|==|\bif\s*\(|\btypeof\b|\bswitch\s*\()/;

/**
 * The selector's code with the text of its string literals blanked, so `?` or `!` written in a string does not
 * count. The `${...}` parts of a template string are code and stay, nested templates included.
 */
function codeOf(source: string): string {
  let out = '';
  // What each open `{` or template belongs to: a template's text, a `${` inside one, or a plain block.
  const open: Array<'template' | 'substitution' | 'block'> = [];
  for (let i = 0; i < source.length; i += 1) {
    const c = source[i]!;
    if (open[open.length - 1] === 'template') {
      if (c === '\\') i += 1;
      else if (c === '`') {
        open.pop();
        out += '""';
      } else if (c === '$' && source[i + 1] === '{') {
        open.push('substitution');
        out += ' ';
        i += 1;
      }
      continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < source.length && source[j] !== c) j += source[j] === '\\' ? 2 : 1;
      out += '""';
      i = j;
    } else if (c === '`') open.push('template');
    else if (c === '{') {
      open.push('block');
      out += c;
    } else if (c === '}' && open[open.length - 1] === 'substitution') {
      open.pop();
      out += ' ';
    } else {
      if (c === '}') open.pop();
      out += c;
    }
  }
  return out;
}

const decides = (selector: unknown): boolean => {
  try {
    // Arrows (`=>`) are not comparisons.
    return DECIDES.test(codeOf(String(selector)).replace(/=>/g, ' '));
  } catch {
    return true;
  }
};

/** The value a selector gives, with what it read written as templates; undefined when it cannot be followed. */
export function previewSelector(selector: (ctx: unknown) => unknown): unknown {
  if (previewing || decides(selector)) return undefined;
  previewing = true;
  spent = 0;
  // A log in a selector would interleave with the manifest of a build session; nothing is printed here.
  const log = { log: console.log, info: console.info, warn: console.warn, debug: console.debug };
  console.log = console.info = console.warn = console.debug = () => {};
  try {
    const out = selector(
      Object.freeze({
        input: standIn('input'),
        steps: stepsStandIn,
        env: envStandIn,
        runId: '{{ run.id }}',
      })
    );
    if (out && typeof (out as { then?: unknown }).then === 'function') return undefined;
    return settle(out);
  } catch {
    return undefined;
  } finally {
    Object.assign(console, log);
    previewing = false;
  }
}
