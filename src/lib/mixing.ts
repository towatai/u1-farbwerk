import { hexToRgb, labOf, linearToSrgb, srgbToLinear, type TargetMaterial } from './colors';
import type { TargetHead } from './threeMf';

export const MAX_MIX_COMPONENTS = 3;
export const MIX_STEP = 1;
/** OrcaSlicer limits every active component of a mixed filament to 10–90 %. */
export const MIX_MIN_PERCENT = 10;
/** Coarse search grid for colour matching before refining on the 1 % grid. */
export const MIX_COARSE_STEP = 10;
export const MAX_MIX_HEADS = 32;
export const MAX_MIXES = 64;

export interface MixedComponent {
  /** 0-based physical printhead / filament index. */
  head: number;
  /** Share of layers printed with this component, 0..1. */
  ratio: number;
}

export interface MixedPaletteEntry {
  /** Stable identifier of the recipe, independent of the current colours. */
  key: string;
  /** Approximate blended colour shown in the UI and stored in the project. */
  color: string;
  material: TargetMaterial;
  components: MixedComponent[];
  /** False when components are missing, fewer than two, or use different materials. */
  available: boolean;
}

/**
 * Subtractive approximation of mixed-filament colours: weighted geometric
 * mean of linear light. This makes CMY mixtures behave like filters
 * (cyan + yellow -> green) instead of additive light averaging.
 */
export function blendColors(parts: readonly { color: string; ratio: number }[]): string {
  let r = 0;
  let g = 0;
  let b = 0;
  let total = 0;
  const floor = 1e-4;
  for (const part of parts) {
    const [rr, gg, bb] = hexToRgb(part.color);
    r += Math.log(Math.max(floor, srgbToLinear(rr))) * part.ratio;
    g += Math.log(Math.max(floor, srgbToLinear(gg))) * part.ratio;
    b += Math.log(Math.max(floor, srgbToLinear(bb))) * part.ratio;
    total += part.ratio;
  }
  if (total <= 0) return '#8D8982';
  const toHex = (value: number) =>
    Math.max(0, Math.min(255, Math.round(linearToSrgb(Math.exp(value / total)) * 255)))
      .toString(16)
      .padStart(2, '0')
      .toUpperCase();
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

export function normalizeMixedComponents(components: readonly MixedComponent[]): MixedComponent[] {
  if (!Array.isArray(components)) return [];
  const byHead = new Map<number, number>();
  for (const component of components) {
    if (
      !component ||
      typeof component.ratio !== 'number' ||
      !Number.isFinite(component.ratio) ||
      component.ratio <= 0 ||
      !stableHead(component.head)
    ) {
      continue;
    }
    byHead.set(component.head, (byHead.get(component.head) ?? 0) + component.ratio);
  }
  const merged = [...byHead.entries()]
    .map(([head, ratio]) => ({ head, ratio }))
    .sort((a, b) => a.head - b.head)
    .slice(0, MAX_MIX_COMPONENTS);
  const total = merged.reduce((sum, component) => sum + component.ratio, 0);
  if (!Number.isFinite(total) || total <= 0) return [];
  return merged.map((component) => ({ head: component.head, ratio: component.ratio / total }));
}

function stableHead(value: number): boolean {
  return Number.isInteger(value) && value >= 0 && value < MAX_MIX_HEADS;
}

export function mixedRecipeKey(components: readonly MixedComponent[]): string {
  return normalizeMixedComponents(components)
    .map((component) => `${component.head}:${component.ratio.toFixed(4)}`)
    .join(',');
}

export function buildMixedEntry(
  heads: readonly TargetHead[],
  components: readonly MixedComponent[],
  key?: string,
): MixedPaletteEntry {
  const normalized = normalizeMixedComponents(components);
  const firstHead = normalized[0] ? heads[normalized[0].head] : undefined;
  const material = firstHead?.material ?? 'PLA';
  const available =
    normalized.length >= 2 &&
    normalized.every((component) => {
      const head = heads[component.head];
      return Boolean(head) && head.material === material;
    });
  return {
    key: key ?? mixedRecipeKey(normalized),
    color: blendColors(
      normalized.map((component) => ({
        color: heads[component.head]?.color ?? '#8D8982',
        ratio: component.ratio,
      })),
    ),
    material,
    components: normalized,
    available,
  };
}

const compositionCache = new Map<string, number[][]>();

function validPercent(value: number, allowZero: boolean): boolean {
  return (allowZero && value === 0) || value >= MIX_MIN_PERCENT;
}

function compositions(count: number, allowZero: boolean, step = MIX_STEP): number[][] {
  const cacheKey = `${count}:${allowZero ? 'z' : 'n'}:${step}`;
  const cached = compositionCache.get(cacheKey);
  if (cached) return cached;
  const result: number[][] = [];
  if (count <= 1) {
    result.push([1]);
  } else if (count === 2) {
    for (let a = 0; a <= 100; a += step) {
      const b = 100 - a;
      if (!validPercent(a, allowZero) || !validPercent(b, allowZero)) continue;
      result.push([a / 100, b / 100]);
    }
  } else {
    for (let a = 0; a <= 100; a += step) {
      if (!validPercent(a, allowZero)) continue;
      for (let b = 0; b <= 100 - a; b += step) {
        if (!validPercent(b, allowZero)) continue;
        const c = 100 - a - b;
        if (!validPercent(c, allowZero)) continue;
        result.push([a / 100, b / 100, c / 100]);
      }
    }
  }
  compositionCache.set(cacheKey, result);
  return result;
}

/**
 * Snaps arbitrary picker weights to the 1 % grid. Active components must be
 * at least 10 % (OrcaSlicer limit); 0 % removes a component and 100 % remains
 * a pure printhead colour.
 */
export function snapMixedWeights(weights: readonly number[]): number[] {
  const count = weights.length;
  if (count <= 1) return [1];
  const safe = weights.map((w) => (Number.isFinite(w) && w > 0 ? w : 0));
  const total = safe.reduce((sum, w) => sum + w, 0);
  if (total <= 0) return safe.map(() => 1 / count);
  const normalized = safe.map((w) => w / total);
  const candidates = compositions(count, true);
  let best = candidates[0];
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const candidate of candidates) {
    let distance = 0;
    for (let i = 0; i < count; i++) {
      const delta = normalized[i] - candidate[i];
      distance += delta * delta;
    }
    if (distance < bestDistance) {
      bestDistance = distance;
      best = candidate;
    }
  }
  return best.slice();
}

const closestCache = new Map<string, number[]>();
const CLOSEST_CACHE_LIMIT = 2048;

/**
 * Finds the 1 % weight distribution of the selected 2-3 components that comes
 * closest to the requested colour. A 10 % coarse grid narrows the search and
 * a ±10 % neighbourhood is then evaluated on the 1 % grid.
 */
export function closestMixedWeights(
  targetColor: string,
  heads: readonly TargetHead[],
  selectedHeads: readonly number[],
): number[] {
  const sorted = [...selectedHeads].sort((a, b) => a - b);
  if (sorted.length <= 1) return [1];
  if (sorted.length > MAX_MIX_COMPONENTS) return sorted.slice(0, MAX_MIX_COMPONENTS).map(() => 1 / MAX_MIX_COMPONENTS);
  const cacheKey = `${targetColor}|${sorted.map((head) => heads[head]?.color ?? '#8D8982').join(',')}`;
  const cached = closestCache.get(cacheKey);
  if (cached) return cached.slice();

  const targetLab = labOf(targetColor);
  const floor = 1e-4;
  const logs = sorted.map((head) => {
    const [r, g, b] = hexToRgb(heads[head]?.color ?? '#8D8982');
    return [
      Math.log(Math.max(floor, srgbToLinear(r))),
      Math.log(Math.max(floor, srgbToLinear(g))),
      Math.log(Math.max(floor, srgbToLinear(b))),
    ] as const;
  });
  let bestWeights = sorted.map(() => 1 / sorted.length);
  let bestDistance = Number.POSITIVE_INFINITY;
  const evaluate = (weights: readonly number[]) => {
    let lr = 0;
    let lg = 0;
    let lb = 0;
    for (let i = 0; i < logs.length; i++) {
      lr += logs[i][0] * weights[i];
      lg += logs[i][1] * weights[i];
      lb += logs[i][2] * weights[i];
    }
    const toHex = (value: number) =>
      Math.max(0, Math.min(255, Math.round(linearToSrgb(Math.exp(value)) * 255)))
        .toString(16)
        .padStart(2, '0');
    const hex = `#${toHex(lr)}${toHex(lg)}${toHex(lb)}`.toUpperCase();
    const lab = labOf(hex);
    const distance = Math.hypot(
      targetLab[0] - lab[0],
      targetLab[1] - lab[1],
      targetLab[2] - lab[2],
    );
    if (distance < bestDistance) {
      bestDistance = distance;
      bestWeights = weights.slice();
    }
  };

  for (const weights of compositions(sorted.length, false, MIX_COARSE_STEP)) evaluate(weights);

  const [bestA, bestB] = bestWeights.map((weight) => Math.round(weight * 100));
  if (sorted.length === 2) {
    const from = Math.max(MIX_MIN_PERCENT, bestA - MIX_COARSE_STEP);
    const to = Math.min(100 - MIX_MIN_PERCENT, bestA + MIX_COARSE_STEP);
    for (let a = from; a <= to; a++) evaluate([a / 100, (100 - a) / 100]);
  } else {
    const aFrom = Math.max(MIX_MIN_PERCENT, bestA - MIX_COARSE_STEP);
    const aTo = Math.min(100 - 2 * MIX_MIN_PERCENT, bestA + MIX_COARSE_STEP);
    for (let a = aFrom; a <= aTo; a++) {
      const bFrom = Math.max(MIX_MIN_PERCENT, bestB - MIX_COARSE_STEP);
      const bTo = Math.min(100 - MIX_MIN_PERCENT - a, bestB + MIX_COARSE_STEP);
      for (let b = bFrom; b <= bTo; b++) {
        const c = 100 - a - b;
        if (c < MIX_MIN_PERCENT) continue;
        evaluate([a / 100, b / 100, c / 100]);
      }
    }
  }

  if (closestCache.size >= CLOSEST_CACHE_LIMIT) {
    const first = closestCache.keys().next().value;
    if (first !== undefined) closestCache.delete(first);
  }
  closestCache.set(cacheKey, bestWeights);
  return bestWeights.slice();
}

/** Short colour code used for quick-selection buttons, e.g. C, M, Y, K. */
export function colorCode(hex: string): string {
  const [r, g, b] = hexToRgb(hex);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  if (max < 0.16) return 'K';
  if (delta < 0.12) return max > 0.75 ? 'W' : 'G';
  let hue: number;
  if (max === r) hue = ((g - b) / delta + (g < b ? 6 : 0)) * 60;
  else if (max === g) hue = ((b - r) / delta + 2) * 60;
  else hue = ((r - g) / delta + 4) * 60;
  const bands: [number, string][] = [
    [15, 'R'],
    [45, 'O'],
    [70, 'Y'],
    [160, 'G'],
    [200, 'C'],
    [255, 'B'],
    [290, 'V'],
    [330, 'M'],
    [361, 'R'],
  ];
  for (const [limit, code] of bands) if (hue < limit) return code;
  return 'R';
}

/** Formats components as a short human-readable mixture label. */
export function mixedComponentsLabel(components: readonly MixedComponent[]): string {
  const normalized = normalizeMixedComponents(components);
  if (!normalized.length) return '';
  if (normalized.length === 1) return `T${normalized[0].head + 1} 100 %`;
  return normalized
    .map((component) => `T${component.head + 1} ${Math.round(component.ratio * 100)} %`)
    .join(' + ');
}
