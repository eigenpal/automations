import { describe, expect, test } from 'bun:test';
import { chunkTextWith as chunkText } from './chunk-text';

describe('chunkText — raw string input', () => {
  test('empty input → no chunks', () => {
    const out = chunkText({
      input: '',
      maxChars: 1000,
      overlap: 0,
      maxChunks: 16,
      preserveHeader: 0,
      minChunkChars: 0,
    });
    expect(out.chunks).toEqual([]);
    expect(out.summary.inputChars).toBe(0);
    expect(out.summary.totalChunks).toBe(0);
  });

  test('input shorter than maxChars → exactly one chunk', () => {
    const out = chunkText({
      input: 'hello world',
      maxChars: 1000,
      overlap: 0,
      maxChunks: 16,
      preserveHeader: 0,
      minChunkChars: 0,
    });
    expect(out.chunks).toHaveLength(1);
    expect(out.chunks[0].text).toBe('hello world');
    expect(out.chunks[0].pages).toEqual([]); // raw string → no page provenance
    expect(out.chunks[0].startOffset).toBe(0);
    expect(out.chunks[0].endOffset).toBe(11);
  });

  test('long input chunked at paragraph boundary', () => {
    const para = 'a'.repeat(800);
    const input = `${para}\n\n${para}\n\n${para}`;
    const out = chunkText({
      input,
      maxChars: 1000,
      overlap: 0,
      splitOn: ['\\n\\n+'],
      maxChunks: 16,
      preserveHeader: 0,
      minChunkChars: 0,
    });
    expect(out.chunks.length).toBeGreaterThan(1);
    // Cumulative coverage should match the input length (no gaps; overlap=0).
    const totalCovered = out.chunks.reduce((acc, c) => acc + (c.endOffset - c.startOffset), 0);
    expect(totalCovered).toBe(input.length);
  });

  test('all splitOn miss → falls back to char-cut at maxChars', () => {
    const input = 'x'.repeat(2500);
    const out = chunkText({
      input,
      maxChars: 1000,
      overlap: 0,
      splitOn: ['\\n\\n+'],
      maxChunks: 16,
      preserveHeader: 0,
      minChunkChars: 0,
    });
    expect(out.chunks).toHaveLength(3);
    expect(out.chunks[0].endOffset).toBe(1000);
    expect(out.chunks[1].endOffset).toBe(2000);
    expect(out.chunks[2].endOffset).toBe(2500);
  });

  test('overlap >= maxChars / 2 → throws (would loop)', () => {
    expect(() =>
      chunkText({
        input: 'x'.repeat(2000),
        maxChars: 1000,
        overlap: 600,
        maxChunks: 16,
        preserveHeader: 0,
        minChunkChars: 0,
      })
    ).toThrow(/overlap/i);
  });

  test('preserveHeader prepends to each chunk except the first', () => {
    const HEADER = 'CONTRACT 123 - HEADER';
    const body = 'x'.repeat(1500);
    const input = `${HEADER}\n${body}`;
    const out = chunkText({
      input,
      maxChars: 800,
      overlap: 0,
      maxChunks: 16,
      preserveHeader: HEADER.length,
      minChunkChars: 0,
    });
    expect(out.chunks.length).toBeGreaterThanOrEqual(2);
    expect(out.chunks[0].text.startsWith(HEADER)).toBe(true);
    for (let i = 1; i < out.chunks.length; i++) {
      expect(out.chunks[i].text.startsWith(HEADER)).toBe(true);
    }
  });

  test('maxChunks cap → truncated=true and only N chunks emitted', () => {
    const input = 'x'.repeat(10_000);
    const out = chunkText({
      input,
      maxChars: 1000,
      overlap: 0,
      maxChunks: 3,
      preserveHeader: 0,
      minChunkChars: 0,
    });
    expect(out.chunks).toHaveLength(3);
    expect(out.summary.truncated).toBe(true);
  });

  test('invalid regex in splitOn → throws with field index', () => {
    expect(() =>
      chunkText({
        input: 'x'.repeat(500),
        maxChars: 200,
        overlap: 0,
        splitOn: ['(unclosed'],
        maxChunks: 16,
        preserveHeader: 0,
        minChunkChars: 0,
      })
    ).toThrow(/splitOn\[0\]/);
  });

  test('minChunkChars merges a tiny trailing chunk into its predecessor', () => {
    const input = 'a'.repeat(1000) + 'b'.repeat(50);
    const out = chunkText({
      input,
      maxChars: 1000,
      overlap: 0,
      maxChunks: 16,
      preserveHeader: 0,
      minChunkChars: 100,
    });
    expect(out.chunks).toHaveLength(1);
    expect(out.chunks[0].text.length).toBe(1050);
  });
});

describe('chunkText — pages input', () => {
  test('chunks carry source page indexes', () => {
    const pages = [
      { pageIndex: 0, text: 'a'.repeat(800) },
      { pageIndex: 1, text: 'b'.repeat(800) },
      { pageIndex: 2, text: 'c'.repeat(800) },
    ];
    const out = chunkText({
      input: { pages },
      maxChars: 1000,
      overlap: 0,
      maxChunks: 16,
      preserveHeader: 0,
      minChunkChars: 0,
    });
    expect(out.chunks.length).toBeGreaterThan(1);
    // Every chunk references at least one page.
    for (const c of out.chunks) {
      expect(c.pages.length).toBeGreaterThan(0);
    }
    // Union of all chunks' pages covers every input page.
    const seen = new Set(out.chunks.flatMap((c) => c.pages));
    expect([...seen].sort()).toEqual([0, 1, 2]);
  });

  test('chunks straddling a page boundary list both pages in order', () => {
    const pages = [
      { pageIndex: 5, text: 'short page' },
      { pageIndex: 6, text: 'second short page' },
    ];
    const out = chunkText({
      input: { pages },
      maxChars: 1000,
      overlap: 0,
      maxChunks: 16,
      preserveHeader: 0,
      minChunkChars: 0,
    });
    expect(out.chunks).toHaveLength(1);
    expect(out.chunks[0].pages).toEqual([5, 6]);
  });

  test('Slovak diacritics survive chunk boundaries', () => {
    const pages = [
      { pageIndex: 0, text: 'PRÍLOHA Č. 2 — ODKLADACIE PODMIENKY' },
      { pageIndex: 1, text: 'Ďalšie ustanovenia' },
    ];
    const out = chunkText({
      input: { pages },
      maxChars: 1000,
      overlap: 0,
      maxChunks: 16,
      preserveHeader: 0,
      minChunkChars: 0,
    });
    expect(out.chunks[0].text).toContain('PRÍLOHA');
    expect(out.chunks[0].text).toContain('Ďalšie');
  });
});
