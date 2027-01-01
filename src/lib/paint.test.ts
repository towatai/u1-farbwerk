import { describe, expect, it } from 'vitest';
import { expandPaintCode, remapPaintCode, scanPaintCode } from './paint';

function barycentricArea(points: number[]): number {
  const [u1, v1, u2, v2, u3, v3] = points;
  return Math.abs((u2 - u1) * (v3 - v1) - (u3 - u1) * (v2 - v1)) / 2;
}

describe('paint trees', () => {
  it('decodes the documented leaf codes', () => {
    expect(scanPaintCode('4').firstPainted).toBe(1);
    expect(scanPaintCode('8').firstPainted).toBe(2);
    expect(scanPaintCode('0C').firstPainted).toBe(3);
    expect(scanPaintCode('1C').firstPainted).toBe(4);
    expect(scanPaintCode('0FC').firstPainted).toBe(18);
    expect(scanPaintCode('0').firstPainted).toBe(0);
  });

  it('rewrites leaf states and keeps the tree structure', () => {
    expect(remapPaintCode('4', [3])).toBe('0C');
    expect(remapPaintCode('0C', [1, 2, 1])).toBe('4');
    expect(remapPaintCode('1C', [1, 2, 3, 1])).toBe('4');
    expect(remapPaintCode('0FC', Array.from({ length: 18 }, (_, i) => (i === 17 ? 4 : i + 1)))).toBe('1C');
    expect(remapPaintCode('0', [1])).toBe('0');
    // 481 = split into two sides with filament 2 and filament 1.
    const mapped = remapPaintCode('481', [3, 1]);
    expect(mapped).not.toBeNull();
    const before = scanPaintCode('481');
    const after = scanPaintCode(mapped!);
    expect(before.valid && after.valid).toBe(true);
    expect(after.counts.get(1)).toBe(before.counts.get(2));
    expect(after.counts.get(3)).toBe(before.counts.get(1));
  });

  it('keeps identity mappings stable', () => {
    for (const code of ['4', '8', '0C', '1C', '481', '0FC']) {
      expect(remapPaintCode(code, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18])).toBe(code);
    }
  });

  it('rejects truncated or invalid values', () => {
    expect(remapPaintCode('', [1])).toBeNull();
    expect(remapPaintCode('ZZ', [1])).toBeNull();
    expect(scanPaintCode('4812').valid).toBe(false);
  });

  it('leaves unknown source filaments untouched', () => {
    expect(remapPaintCode('1C', [1, 2, 3])).toBe('1C');
  });

  it('expands a single leaf into the original triangle', () => {
    const pieces = expandPaintCode('4');
    expect(pieces).toEqual([{ points: [0, 0, 1, 0, 0, 1], filament: 1 }]);
  });

  it('splits a two-colour tree into sub-triangles covering the whole face', () => {
    const pieces = expandPaintCode('481');
    expect(pieces).not.toBeNull();
    expect(pieces).toHaveLength(2);
    expect(pieces!.map((piece) => piece.filament).sort()).toEqual([1, 2]);
    expect(pieces!.reduce((sum, piece) => sum + barycentricArea(piece.points), 0)).toBeCloseTo(0.5, 10);
  });

  it('covers a three-way split face without gaps', () => {
    // Root: split 2 sides, special vertex 0. Three leaf children with filaments 1, 2 and 3.
    // Reading right-to-left: "A" (split 2), then leaves C (3), 8 (2), 4 (1).
    const code = buildSplit2Tree();
    const pieces = expandPaintCode(code);
    expect(pieces).not.toBeNull();
    expect(pieces!.map((piece) => piece.filament).sort()).toEqual([1, 2, 3]);
    const area = pieces!.reduce((sum, piece) => sum + barycentricArea(piece.points), 0);
    expect(area).toBeCloseTo(0.5, 10);
  });

  it('returns null for malformed trees', () => {
    expect(expandPaintCode('')).toBeNull();
    expect(expandPaintCode('ZZ')).toBeNull();
    expect(expandPaintCode('1')).toBeNull();
  });
});

function buildSplit2Tree(): string {
  // Node "A" = 1010: split two sides, special corner 0. Traversal order is
  // node, then child (v1,v2,m02), then (m01,v1,m02), then (v0,m01,m02).
  // Reversed nibble order of [A, leaf3 (0C), leaf2 (8), leaf1 (4)] gives the code string.
  const traversal = [0xa, 12, 0, 8, 4];
  return traversal
    .reverse()
    .map((n) => n.toString(16).toUpperCase())
    .join('');
}
