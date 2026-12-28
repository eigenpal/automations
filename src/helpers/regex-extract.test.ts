import { describe, expect, test } from 'bun:test';
import { regexExtractWith as regexExtract } from './regex-extract';

describe('regexExtract — basics', () => {
  test('single-field match (max=1 default)', () => {
    const out = regexExtract({
      input: 'Zmluva o financovaní č. 20/ZF/2026 zo dňa 15.1.2026',
      fields: {
        contractNumber: { pattern: 'č\\.\\s*(\\d+/\\w+/\\d+)' },
      },
    });
    expect(out.contractNumber).toBe('20/ZF/2026');
    expect(out._unmatched).toEqual([]);
  });

  test('unmatched field with default fills in', () => {
    const out = regexExtract({
      input: 'no currency mentioned',
      fields: {
        currency: { pattern: '\\b(EUR|USD)\\b', default: 'EUR' },
      },
    });
    expect(out.currency).toBe('EUR');
    expect(out._unmatched).toEqual([]);
  });

  test('unmatched field with no default → listed in _unmatched', () => {
    const out = regexExtract({
      input: 'nothing here',
      fields: {
        contractNumber: { pattern: '(\\d+/ZF/\\d+)' },
      },
    });
    expect(out.contractNumber).toBeUndefined();
    expect(out._unmatched).toEqual(['contractNumber']);
  });

  test('exclude filters out known wrong matches', () => {
    const out = regexExtract({
      input: 'IČO 31320155 then later IČO 35929111',
      fields: {
        ico: {
          pattern: 'IČO\\s+(\\d+)',
          max: 'all',
          select: 'first',
          exclude: ['31320155'],
        },
      },
    });
    expect(out.ico).toBe('35929111');
  });
});

describe('regexExtract — formats and normalizers', () => {
  test('iso_date with 3-group DD/MM/YYYY pattern', () => {
    const out = regexExtract({
      input: 'uzavretá dňa 15.1.2026 medzi',
      fields: {
        date: {
          pattern: 'uzavretá\\s+dňa\\s+(\\d{1,2})\\.(\\d{1,2})\\.(\\d{4})',
          format: 'iso_date',
        },
      },
    });
    expect(out.date).toBe('2026-01-15');
  });

  test('iso_date with single capture group containing the full date', () => {
    const out = regexExtract({
      input: 'splatnosť: 31.12.2030',
      fields: {
        date: { pattern: 'splatnosť:\\s+(\\d{1,2}\\.\\d{1,2}\\.\\d{4})', format: 'iso_date' },
      },
    });
    expect(out.date).toBe('2030-12-31');
  });

  test('iso_date with out-of-range value → unmatched (not garbage)', () => {
    const out = regexExtract({
      input: 'fake date 99.13.1850',
      fields: {
        date: { pattern: '(\\d{1,2}\\.\\d{1,2}\\.\\d{4})', format: 'iso_date' },
      },
    });
    expect(out.date).toBeUndefined();
    expect(out._unmatched).toEqual(['date']);
  });

  test('strip_spaces normalizer', () => {
    const out = regexExtract({
      input: 'IČO: 35 929 111',
      fields: {
        ico: { pattern: 'IČO:\\s*(\\d{2}\\s?\\d{3}\\s?\\d{3})', normalize: 'strip_spaces' },
      },
    });
    expect(out.ico).toBe('35929111');
  });
});

describe('regexExtract — select', () => {
  test('select: max picks the lexicographically max value (works for iso_date)', () => {
    const out = regexExtract({
      input: 'first 31.12.2030 second 30.06.2031',
      fields: {
        latest: {
          pattern: '(\\d{1,2}\\.\\d{1,2}\\.\\d{4})',
          format: 'iso_date',
          max: 'all',
          select: 'max',
        },
      },
    });
    expect(out.latest).toBe('2031-06-30');
  });

  test("select: 'all' returns full array of matches plus parallel evidence", () => {
    const out = regexExtract({
      input: 'amount 12.50 then 99.99 then 1000.00',
      fields: {
        amounts: {
          pattern: '(\\d+\\.\\d{2})',
          max: 'all',
          select: 'all',
        },
      },
    });
    expect(out.amounts).toEqual(['12.50', '99.99', '1000.00']);
    const ev = out._evidence as Record<string, unknown>;
    expect(Array.isArray(ev.amounts)).toBe(true);
    expect((ev.amounts as unknown[]).length).toBe(3);
  });

  test("select: 'all' with no matches and a default emits a single-element array", () => {
    const out = regexExtract({
      input: 'no numbers',
      fields: {
        amounts: { pattern: '(\\d+\\.\\d{2})', max: 'all', select: 'all', default: '0.00' },
      },
    });
    expect(out.amounts).toEqual(['0.00']);
  });
});

describe('regexExtract — pages input + page provenance', () => {
  test('matches carry pageIndex from the source page', () => {
    const out = regexExtract({
      input: {
        pages: [
          { pageIndex: 0, text: 'header page' },
          { pageIndex: 1, text: 'IČO 35929111 hidden on page 1' },
          { pageIndex: 2, text: 'date 15.1.2026 on page 2' },
        ],
      },
      fields: {
        ico: { pattern: 'IČO\\s+(\\d+)' },
        date: {
          pattern: '(\\d{1,2}\\.\\d{1,2}\\.\\d{4})',
          format: 'iso_date',
        },
      },
    });
    expect(out.ico).toBe('35929111');
    expect(out.date).toBe('2026-01-15');
    const ev = out._evidence as Record<string, { pageIndex: number | null }>;
    expect(ev.ico.pageIndex).toBe(1);
    expect(ev.date.pageIndex).toBe(2);
  });

  test('raw string input → pageIndex is null', () => {
    const out = regexExtract({
      input: 'just a string with IČO 12345678',
      fields: {
        ico: { pattern: 'IČO\\s+(\\d+)' },
      },
    });
    const ev = out._evidence as Record<string, { pageIndex: number | null }>;
    expect(ev.ico.pageIndex).toBeNull();
  });
});

describe('regexExtract — context windows', () => {
  test('contextChars > 0 → evidence carries surrounding text', () => {
    const out = regexExtract({
      input: 'preamble text here IČO 35929111 trailing text after',
      fields: {
        ico: { pattern: 'IČO\\s+(\\d+)', contextChars: 10 },
      },
    });
    const ev = (out._evidence as Record<string, { contextBefore?: string; contextAfter?: string }>)
      .ico;
    expect(ev.contextBefore).toBe('text here ');
    expect(ev.contextAfter).toBe(' trailing ');
  });

  test('contextChars omitted → no context fields in evidence', () => {
    const out = regexExtract({
      input: 'IČO 35929111',
      fields: { ico: { pattern: 'IČO\\s+(\\d+)' } },
    });
    const ev = (out._evidence as Record<string, { contextBefore?: string; contextAfter?: string }>)
      .ico;
    expect(ev.contextBefore).toBeUndefined();
    expect(ev.contextAfter).toBeUndefined();
  });
});

describe('regexExtract — validation', () => {
  test('reserved field name "_evidence" → throws', () => {
    expect(() =>
      regexExtract({
        input: 'whatever',
        fields: {
          _evidence: { pattern: '(.)' },
        },
      })
    ).toThrow(/_evidence/);
  });

  test('invalid regex → throws naming the field', () => {
    // Caught by the Zod schema's pattern refine at parse time — fails before
    // the worker's runtime regex compile, so users see the bad pattern at
    // `eigenpal check` / build time rather than at execution.
    expect(() =>
      regexExtract({
        input: 'whatever',
        fields: {
          bad: { pattern: '(unclosed' },
        },
      })
    ).toThrow(/[Ii]nvalid regex/);
  });

  test('invalid flag string → throws', () => {
    expect(() =>
      regexExtract({
        input: 'whatever',
        fields: {
          x: { pattern: '(.)', flags: 'qz' },
        },
      })
    ).toThrow(/gimsuy/);
  });

  test('omitted max defaults to 1 (single match returned)', () => {
    const out = regexExtract({
      input: 'first 1.50 second 2.50 third 3.50',
      fields: { amount: { pattern: '(\\d+\\.\\d{2})' } },
    });
    // No `max` specified → schema default applies, only the first match returned.
    expect(out.amount).toBe('1.50');
  });

  test("select: 'all' with default max → schema rejects (footgun guard)", () => {
    expect(() =>
      regexExtract({
        input: 'whatever 1.50 then 2.50',
        fields: { amounts: { pattern: '(\\d+\\.\\d{2})', select: 'all' } },
      })
    ).toThrow();
  });

  test('searchWindow trims input before scanning', () => {
    // Pad to clear the schema's 100-char min on searchWindow.
    const head = 'preamble '.repeat(11) + 'first IČO 12345678 ';
    const tail = ' later IČO 99999999';
    const out = regexExtract({
      input: head + tail,
      fields: { ico: { pattern: 'IČO\\s+(\\d+)' } },
      searchWindow: head.length,
    });
    expect(out.ico).toBe('12345678');
  });
});

describe('regexExtract: iso_number', () => {
  const read = (text: string) =>
    regexExtract({ input: text, fields: { x: { pattern: '([^]+)', format: 'iso_number' } } }).x;

  test.each([
    ['1303.5', '1303.5'],
    ['1303,50', '1303.5'],
    ['1,303.50', '1303.5'],
    ['1.303,50', '1303.5'],
    ['1 303,50', '1303.5'],
    ['1\u00a0303,50', '1303.5'],
    ["Fr. 1'303.50", '1303.5'],
    ['12.345.678,90', '12345678.9'],
    ['12,345,678.90', '12345678.9'],
    ['1.303.500', '1303500'],
    ['1303,500', '1303.5'],
    ['0,125', '0.125'],
    ['1.303,-', '1303'],
    ['-1.303,50 EUR', '-1303.5'],
    ['\u22121303.5', '-1303.5'],
    ['1.303,50-', '-1303.5'],
    ['(1.303,50)', '-1303.5'],
    // One separator before three digits has two readings. These are the fixed ones.
    ['1.303', '1.303'],
    ['1,303', '1303'],
    ['(US$1,303.50)', '-1303.5'],
    ['(1.303,50 kr)', '-1303.5'],
    ['1.303,50\u2212', '-1303.5'],
    ['1.303.500.-', '1303500'],
    ['Fr.1 303.50', '1303.5'],
    ['15.- bis 20.-', '15'],
    // Read as before: no sign, no thousands.
    ['1303.50 - paid', '1303.5'],
    ['(net 1303.50)', '1303.5'],
    ['(12.50 %)', '12.5'],
    ['1.10-A', '1.1'],
    ['VAT (20.00)', '20'],
    ['(12.50, 13.50)', '12.5'],
    ['(12.10.24)', '12.1'],
    ['USD.50', '0.5'],
    ['0.125,-', '0.125'],
    ['12.500, -', '12.5'],
    ['(15)', '15'],
    ['2024-01', '2024'],
    ['1303.5.', '1303.5'],
    // Two amounts are not one: this was 12.501.
    ['12.50 100', '12.5'],
    ['1.303,50 12,00', '1303.5'],
    ['12.50 EUR 100', '12.5'],
    ['12.50 / 100', '12.5'],
    ['12.50, 100', '12.5'],
    ['12.50 (3 items)', '12.5'],
    ['1.303,50 EUR 20 %', '1303.5'],
    ['21,00 % 1303,50', '21'],
    ['1.303, 50', '1303.5'],
    ['1.303\u200e,50', '1303.5'],
    ['1.303\u00ad,50 EUR', '1303.5'],
  ])('%s is %s', (text, number) => {
    expect(read(text)).toBe(number);
  });

  test('min and max compare the numbers, not their text', () => {
    const pick = (select: 'min' | 'max') =>
      regexExtract({
        input: 'a 1.303,50 b 9 c 100',
        fields: { x: { pattern: '\\w (\\d[\\d.,]*)', format: 'iso_number', max: 'all', select } },
      }).x;
    expect([pick('min'), pick('max')]).toEqual(['9', '1303.5']);
  });
});
