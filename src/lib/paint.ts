/**
 * Bambu/Orca paint trees.
 *
 * A paint_color value is a triangle subdivision tree written as hex nibbles,
 * read from right to left. A nibble's low two bits are the split count
 * (0 = leaf). A leaf's high bits are the filament number (0 = inherited),
 * with state 3 starting a base-15 extension. Split nodes keep one digit and
 * have split + 1 children.
 */

const MAX_DEPTH = 48;
const MAX_EXTENSIONS = 32;
const SCAN_CACHE_LIMIT = 4096;
const EXPAND_CACHE_LIMIT = 1024;

export interface PaintScan {
  valid: boolean;
  /** Number of leaves per filament (1-based, index 0 = inherited). */
  counts: Map<number, number>;
}

function hexValue(code: number): number {
  if (code >= 48 && code <= 57) return code - 48;
  if (code >= 65 && code <= 70) return code - 65 + 10;
  if (code >= 97 && code <= 102) return code - 97 + 10;
  return -1;
}

const scanCache = new Map<string, PaintScan>();
const expandCache = new Map<string, PaintPiece[] | null>();

function remember<K, V>(cache: Map<K, V>, key: K, value: V, limit: number): V {
  if (cache.size >= limit) {
    const first = cache.keys().next().value;
    if (first !== undefined) cache.delete(first);
  }
  cache.set(key, value);
  return value;
}

export function scanPaintCode(code: string): PaintScan {
  if (code.length > 2048) {
    return { valid: false, counts: new Map() };
  }
  const cached = scanCache.get(code);
  if (cached) return cached;
  let at = code.length - 1;
  const counts = new Map<number, number>();
  let valid = true;

  const next = (): number => {
    if (at < 0) {
      valid = false;
      return -1;
    }
    const d = hexValue(code.charCodeAt(at--));
    if (d < 0) valid = false;
    return d;
  };

  const walk = (depth: number): void => {
    if (!valid) return;
    const node = next();
    if (!valid) return;
    const split = node & 3;
    if (split === 0) {
      let filament = node >> 2;
      if (filament === 3) {
        let chained = 0;
        let digit = next();
        while (valid && digit === 15) {
          if (++chained > MAX_EXTENSIONS) {
            valid = false;
            return;
          }
          digit = next();
        }
        if (!valid || digit < 0) {
          valid = false;
          return;
        }
        filament = chained * 15 + digit + 3;
      }
      counts.set(filament, (counts.get(filament) ?? 0) + 1);
      return;
    }
    if (depth >= MAX_DEPTH) {
      valid = false;
      return;
    }
    for (let i = 0; i < split + 1; i++) walk(depth + 1);
  };

  walk(0);
  if (at >= 0) valid = false;
  return remember(scanCache, code, { valid, counts }, SCAN_CACHE_LIMIT);
}

function pushLeaf(out: number[], filament: number): void {
  if (filament === 0) {
    out.push(0);
    return;
  }
  if (filament === 1) {
    out.push(4);
    return;
  }
  if (filament === 2) {
    out.push(8);
    return;
  }
  if (filament >= 3) {
    out.push(12);
    let rest = filament - 3;
    while (rest >= 15) {
      out.push(15);
      rest -= 15;
    }
    out.push(rest);
  }
}

/**
 * Rewrites every painted leaf through `mapping` (source filament number,
 * 1-based, to target filament number, 1-based). Inherited leaves stay
 * inherited. Unresolved references are mapped to `fallbackFilament` (default
 * 1) so exported projects never contain out-of-range filament numbers.
 */
export function remapPaintCode(
  code: string,
  mapping: readonly number[],
  fallbackFilament = 1,
): string | null {
  const traversal: number[] = [];
  let at = code.length - 1;
  let valid = true;

  const next = (): number => {
    if (at < 0) {
      valid = false;
      return -1;
    }
    const d = hexValue(code.charCodeAt(at--));
    if (d < 0) valid = false;
    return d;
  };

  const walk = (depth: number): void => {
    if (!valid) return;
    const node = next();
    if (!valid) return;
    const split = node & 3;
    if (split === 0) {
      let filament = node >> 2;
      if (filament === 3) {
        let chained = 0;
        let digit = next();
        while (valid && digit === 15) {
          if (++chained > MAX_EXTENSIONS) {
            valid = false;
            return;
          }
          digit = next();
        }
        if (!valid || digit < 0) {
          valid = false;
          return;
        }
        filament = chained * 15 + digit + 3;
      }
      if (filament === 0) {
        pushLeaf(traversal, 0);
      } else {
        const target = mapping[filament - 1];
        pushLeaf(traversal, Number.isInteger(target) && target > 0 ? target : Math.max(1, fallbackFilament));
      }
      return;
    }
    if (depth >= MAX_DEPTH) {
      valid = false;
      return;
    }
    traversal.push(node);
    for (let i = 0; i < split + 1; i++) walk(depth + 1);
  };

  walk(0);
  if (at >= 0) valid = false;
  if (!valid) return null;
  return traversal.reverse().map((n) => n.toString(16).toUpperCase()).join('');
}

/** Returns the set of explicitly painted source filaments in a value. */
export function paintedFilaments(code: string): Set<number> {
  const result = new Set<number>();
  const scan = scanPaintCode(code);
  for (const fil of scan.counts.keys()) if (fil > 0) result.add(fil);
  return result;
}

/**
 * One visible triangle produced by a paint tree, in barycentric coordinates
 * of the original triangle: points = [u1, v1, u2, v2, u3, v3].
 * A point at (u, v) is v0 + u * (v1 - v0) + v * (v2 - v0).
 */
export interface PaintPiece {
  points: [number, number, number, number, number, number];
  filament: number;
}

const MAX_PIECES = 4096;

type Bary = readonly [number, number];
type BaryTriangle = readonly [Bary, Bary, Bary];

function midpoint(a: Bary, b: Bary): Bary {
  return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
}

/**
 * Expands a paint_color tree into colored sub-triangles so the 3D preview can
 * follow painted boundaries inside a source face. Returns null for malformed
 * trees or trees above the preview budget; callers then fall back to the
 * source-face color.
 */
export function expandPaintCode(code: string, maxPieces = MAX_PIECES): PaintPiece[] | null {
  if (!code || code.length > 2048) return null;
  const cacheKey = `${maxPieces}:${code}`;
  if (expandCache.has(cacheKey)) return expandCache.get(cacheKey) ?? null;
  let at = code.length - 1;
  let valid = true;
  const pieces: PaintPiece[] = [];

  const next = (): number => {
    if (at < 0) {
      valid = false;
      return -1;
    }
    const d = hexValue(code.charCodeAt(at--));
    if (d < 0) valid = false;
    return d;
  };

  const walk = (tri: BaryTriangle, depth: number): void => {
    if (!valid) return;
    if (pieces.length >= maxPieces) {
      valid = false;
      return;
    }
    const node = next();
    if (!valid) return;
    const split = node & 3;
    if (split === 0) {
      let filament = node >> 2;
      if (filament === 3) {
        let chained = 0;
        let digit = next();
        while (valid && digit === 15) {
          if (++chained > MAX_EXTENSIONS) {
            valid = false;
            return;
          }
          digit = next();
        }
        if (!valid || digit < 0) {
          valid = false;
          return;
        }
        filament = chained * 15 + digit + 3;
      }
      pieces.push({
        points: [tri[0][0], tri[0][1], tri[1][0], tri[1][1], tri[2][0], tri[2][1]],
        filament,
      });
      return;
    }
    if (depth >= MAX_DEPTH) {
      valid = false;
      return;
    }
    const special = (node >> 2) % 3;
    const v0 = tri[special];
    const v1 = tri[(special + 1) % 3];
    const v2 = tri[(special + 2) % 3];
    if (split === 1) {
      const m12 = midpoint(v1, v2);
      walk([m12, v2, v0], depth + 1);
      walk([v0, v1, m12], depth + 1);
      return;
    }
    const m01 = midpoint(v0, v1);
    const m02 = midpoint(v0, v2);
    if (split === 2) {
      walk([v1, v2, m02], depth + 1);
      walk([m01, v1, m02], depth + 1);
      walk([v0, m01, m02], depth + 1);
      return;
    }
    const m12 = midpoint(v1, v2);
    walk([m01, m12, m02], depth + 1);
    walk([m12, v2, m02], depth + 1);
    walk([m01, v1, m12], depth + 1);
    walk([v0, m01, m02], depth + 1);
  };

  walk(
    [
      [0, 0],
      [1, 0],
      [0, 1],
    ],
    0,
  );
  if (at >= 0) valid = false;
  return remember(expandCache, cacheKey, valid ? pieces : null, EXPAND_CACHE_LIMIT);
}
