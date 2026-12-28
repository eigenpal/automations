/**
 * Deterministic field extraction by named regex patterns, moved from the worker's transform.regex-extract
 * processor (same code, same results). `regexExtract(document, options)` is the helper for code steps;
 * `regexExtractWith(config)` takes today's full config and is what the worker's tests run.
 */
import type { z } from 'zod';
import { normalizePagesInput, type PageOffset } from './pages.js';
import {
  RegexExtractConfigSchema as TransformRegexExtractConfigSchema,
  type RegexExtractOutput as TransformRegexExtractOutput,
} from './schemas.js';

/**
 * Worker accepts the pre-validation shape (max optional, etc.) and runs the
 * Zod parse internally so callers can pass the same shape they'd write in
 * YAML. The dispatcher already validates upstream — re-parsing here is
 * idempotent and keeps the function safe to call from tests with raw inputs.
 */
type RegexExtractInput = z.input<typeof TransformRegexExtractConfigSchema>;

function pageForOffset(pages: PageOffset[] | null, offset: number): number | null {
  if (!pages) return null;
  for (const p of pages) {
    if (offset >= p.startOffset && offset < p.endOffset) return p.pageIndex;
  }
  // Offset on a separator → attribute to the closest preceding page.
  for (let i = pages.length - 1; i >= 0; i--) {
    if (pages[i].endOffset <= offset) return pages[i].pageIndex;
  }
  return null;
}

const VALID_FLAG_CHARS = /^[gimsuy]*$/;

function validateFlags(flags: string | undefined, label: string): string {
  if (!flags) return '';
  if (!VALID_FLAG_CHARS.test(flags))
    throw new Error(`${label}: invalid regex flag string "${flags}"`);
  if (new Set(flags).size !== flags.length) {
    throw new Error(`${label}: duplicate regex flags in "${flags}"`);
  }
  return flags;
}

function ensureGlobal(flags: string): string {
  return flags.includes('g') ? flags : flags + 'g';
}

function compileFieldRegex(name: string, src: string, flags: string): RegExp {
  try {
    return new RegExp(src, flags);
  } catch (err) {
    throw new Error(
      `field "${name}": invalid regex: ${err instanceof Error ? err.message : String(err)}`
    );
  }
}

function applyNormalize(value: string, normalize: string | undefined): string {
  switch (normalize) {
    case 'strip_spaces':
      return value.replace(/\s+/g, '');
    case 'strip_punct':
      return value.replace(/[^\p{L}\p{N}\s]/gu, '');
    case 'collapse_whitespace':
      return value.replace(/\s+/g, ' ').trim();
    case 'lower':
      return value.toLowerCase();
    case 'upper':
      return value.toUpperCase();
    case 'trim':
      return value.trim();
    default:
      return value;
  }
}

/**
 * iso_date with one capture group → parse "DD.MM.YYYY" (Slovak/Czech/German
 * format covers our uses). Three groups → [DD, MM, YYYY] composed. Returns
 * null when the resulting date is out of plausible range — caller treats
 * null as "not matched" rather than emitting garbage.
 */
function applyIsoDate(match: RegExpMatchArray): string | null {
  const groups = match.slice(1).filter((g): g is string => typeof g === 'string');
  let dd: string, mm: string, yyyy: string;
  if (groups.length === 3) {
    [dd, mm, yyyy] = groups;
  } else if (groups.length === 1) {
    const m = /(\d{1,2})[./-](\d{1,2})[./-](\d{4})/.exec(groups[0]);
    if (!m) return null;
    [, dd, mm, yyyy] = m;
  } else {
    return null;
  }
  const d = parseInt(dd, 10);
  const mo = parseInt(mm, 10);
  const y = parseInt(yyyy, 10);
  if (!(y >= 1900 && y <= 2099 && mo >= 1 && mo <= 12 && d >= 1 && d <= 31)) return null;
  return `${y.toString().padStart(4, '0')}-${mo.toString().padStart(2, '0')}-${d.toString().padStart(2, '0')}`;
}

const CURRENCY =
  /(?<!\p{L})(?:EUR|USD|GBP|CHF|CZK|PLN|HUF|RON|BGN|RSD|UAH|TRY|SEK|NOK|DKK|CAD|AUD|JPY|CNY|INR|Euro|Kč|zł|Ft|kr|[Ll]ei|(?:US|R)(?=\$))(?!\p{L})|\p{Sc}/gu;

/**
 * `(1.303,50)` and `1.303,50-` are how accounting prints a negative amount. Only a currency may stand
 * beside it: the brackets of `(net 1303.50)` and the dash of `1303.50 - paid` are no sign.
 */
function isAccountingNegative(raw: string): boolean {
  const amount = raw
    .replace(CURRENCY, '')
    .trim()
    .replace(/['’]|\s(?!-)/g, '');
  return /^(?:\((?:\d+|\d{1,3}(?:[.,]\d{3})+)[.,]\d{2}\)|(?:\d+|\d{1,3}(?:[.,]\d{3})+)[.,]\d{2}-)$/.test(
    amount
  );
}

/**
 * The first number of the match, written the way documents print it: `1303.5`, `1,303.50`, `1.303,50`,
 * `1 303,50`, `1'303.50`. A separator splits thousands only when the text can mean nothing else, and `1.303`
 * and `1,303` have fixed readings: 1.303 (a point is the decimal point) and 1303.
 */
function readNumber(raw: string): number {
  const text = raw
    .replace(/\p{Cf}/gu, '') // Text of a PDF can hold characters that nobody sees.
    .replace(/\u2212/g, '-') // The minus sign of typesetting.
    // The point of `Fr.` or `Rs.500` belongs to the word, the one of `USD.50` to the number.
    .replace(/\p{L}[.,]+(?!\d{1,2}(?![\d.,'’]|\s\d))/gu, ' ');
  // `1.303,-` is an amount without cents, and ends there.
  const noCents = /(?<=\d)[.,][-–—]{1,2}(?!\s?\d)/.exec(text);
  const number = /^-?[\d.,]*/
    .exec(
      text
        .slice(0, noCents?.index)
        // The number ends after its decimals: `12.50 100` and `12.50 EUR 100` are two numbers.
        .replace(/([.,]\d{1,2})[.,'’]\s+\d[^]*$/, '$1')
        .replace(/([.,]\d+)(?:\s+\d|\s*[^\s\d.,'’-])[^]*$/, '$1')
        .replace(/[^\d.,-]/g, '')
    )![0]
    .replace(/(\d)[.,]+$/, '$1');
  const digits = number.replace('-', '');
  let plain = number.replace(/,(?=\d{3}(?:\D|$))/g, '').replace(',', '.');
  if (
    /^[1-9]\d{0,2}(?:(?:\.\d{3})+,\d+|(?:\.\d{3}){2,})$/.test(digits) ||
    (noCents && /^[1-9]\d{0,2}(?:\.\d{3})+$/.test(digits))
  ) {
    plain = number.replace(/\./g, '').replace(',', '.');
  } else if (/^\d*,\d+$/.test(digits) && !/^[1-9]\d{0,2},\d{3}$/.test(digits)) {
    plain = number.replace(',', '.');
  }
  return parseFloat(plain) * (isAccountingNegative(text) ? -1 : 1);
}

function applyFormat(
  match: RegExpMatchArray,
  raw: string,
  format: string | undefined
): string | null {
  switch (format) {
    case 'iso_date':
      return applyIsoDate(match);
    case 'iso_number': {
      const n = readNumber(raw);
      return Number.isFinite(n) ? String(n) : null;
    }
    case 'lower':
      return raw.toLowerCase();
    case 'upper':
      return raw.toUpperCase();
    case 'trim':
      return raw.trim();
    default:
      return raw;
  }
}

interface MatchHit {
  value: string;
  pageIndex: number | null;
  matchOffset: number;
  raw: string;
  contextBefore?: string;
  contextAfter?: string;
}

function selectHit(
  hits: MatchHit[],
  select: string | undefined,
  numeric: boolean
): MatchHit | null {
  if (hits.length === 0) return null;
  if (hits.length === 1) return hits[0];
  // As text `9` is more than `100`.
  const atMost = (a: MatchHit, b: MatchHit) =>
    numeric ? Number(a.value) <= Number(b.value) : a.value <= b.value;
  switch (select) {
    case 'last':
      return hits[hits.length - 1];
    case 'min':
      return hits.reduce((a, b) => (atMost(a, b) ? a : b));
    case 'max':
      return hits.reduce((a, b) => (atMost(b, a) ? a : b));
    case 'first':
    default:
      return hits[0];
  }
}

/** Strip `value` from a MatchHit; the rest is the evidence shape. */
function evidenceFromHit({ value: _value, ...evidence }: MatchHit) {
  return evidence;
}

export function regexExtractWith(rawConfig: RegexExtractInput): TransformRegexExtractOutput {
  const config = TransformRegexExtractConfigSchema.parse(rawConfig);
  // Reserved-name collision check.
  for (const k of Object.keys(config.fields)) {
    if (k === '_evidence' || k === '_unmatched') {
      throw new Error(`field name "${k}" is reserved`);
    }
  }

  const stepFlags = validateFlags(config.flags, 'step.flags');
  const { text: fullText, pages } = normalizePagesInput(config.input);
  const text =
    typeof config.searchWindow === 'number' && config.searchWindow < fullText.length
      ? fullText.slice(0, config.searchWindow)
      : fullText;

  const result: Record<string, unknown> = {};
  const evidence: Record<string, unknown> = {};
  const unmatched: string[] = [];

  for (const [name, field] of Object.entries(config.fields)) {
    const fieldFlags = ensureGlobal(
      validateFlags(field.flags ?? stepFlags, `field "${name}".flags`)
    );
    const rx = compileFieldRegex(name, field.pattern, fieldFlags);
    const ctxChars = field.contextChars ?? 0;

    const hits: MatchHit[] = [];
    rx.lastIndex = 0;
    let m: RegExpExecArray | null;
    let safety = 0;
    while ((m = rx.exec(text)) !== null) {
      if (safety++ > 10_000) break;
      // Pattern must capture something — empty/no-capture matches mean the
      // user wrote a regex that can't surface a value.
      const captured = m.slice(1).find((g): g is string => typeof g === 'string' && g.length > 0);
      if (!captured) {
        if (m.index === rx.lastIndex) rx.lastIndex += 1;
        continue;
      }
      const formatted = applyFormat(m, captured, field.format);
      if (formatted == null) {
        if (m.index === rx.lastIndex) rx.lastIndex += 1;
        continue;
      }
      const normalized = applyNormalize(formatted, field.normalize);
      if (field.exclude && field.exclude.includes(normalized)) {
        if (m.index === rx.lastIndex) rx.lastIndex += 1;
        continue;
      }
      const matchEnd = m.index + m[0].length;
      const hit: MatchHit = {
        value: normalized,
        pageIndex: pageForOffset(pages, m.index),
        matchOffset: m.index,
        raw: captured,
      };
      if (ctxChars > 0) {
        hit.contextBefore = text.slice(Math.max(0, m.index - ctxChars), m.index);
        hit.contextAfter = text.slice(matchEnd, Math.min(text.length, matchEnd + ctxChars));
      }
      hits.push(hit);
      if (field.max === 1) break;
      if (typeof field.max === 'number' && hits.length >= field.max) break;
      if (m.index === rx.lastIndex) rx.lastIndex += 1;
    }

    if (field.select === 'all') {
      if (hits.length === 0) {
        if (typeof field.default === 'string') {
          result[name] = [field.default];
        } else {
          unmatched.push(name);
        }
        continue;
      }
      result[name] = hits.map((h) => h.value);
      evidence[name] = hits.map(evidenceFromHit);
      continue;
    }

    const winner = selectHit(hits, field.select, field.format === 'iso_number');
    if (winner) {
      result[name] = winner.value;
      evidence[name] = evidenceFromHit(winner);
    } else if (typeof field.default === 'string') {
      result[name] = field.default;
    } else {
      unmatched.push(name);
    }
  }

  result._evidence = evidence;
  result._unmatched = unmatched;
  return result;
}

/** What regexExtract reads: text, or a parsed document (its pages give each match its page). */
export type RegexInput =
  string | { readonly pages: readonly { readonly pageIndex: number; readonly text: string }[] };
/** The options of regexExtract: today's settings of transform.regex-extract without `input`. */
export type RegexOptions = Omit<RegexExtractInput, 'input'>;
/**
 * Pull fields out of a text with named regexes (was the transform.regex-extract step). Gives the fields, plus
 * `_evidence` and `_unmatched`: `execute: ({ steps }) => regexExtract(steps.parse, { fields: { iban: { pattern: 'IBAN[: ]+([A-Z0-9 ]+)' } } })`.
 */
export function regexExtract(
  input: RegexInput,
  options: RegexOptions
): TransformRegexExtractOutput {
  const doc =
    typeof input === 'string'
      ? input
      : { pages: input.pages.map((p) => ({ pageIndex: p.pageIndex, text: p.text })) };
  return regexExtractWith({ ...options, input: doc } as RegexExtractInput);
}
