import { colorDistance, hexToRgb, type TargetMaterial } from './colors';
import type { TargetHead } from './threeMf';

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

function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function linearToSrgb(c: number): number {
  const clamped = Math.max(0, Math.min(1, c));
  return clamped <= 0.0031308 ? clamped * 12.92 : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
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
    const [pr, pg, pb] = hexToRgb(part.color).map(srgbToLinear);
    r += Math.log(Math.max(floor, pr)) * part.ratio;
    g += Math.log(Math.max(floor, pg)) * part.ratio;
    b += Math.log(Math.max(floor, pb)) * part.ratio;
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
  const positive = components
    .filter((component) => component.ratio > 0 && stableHead(component.head))
    .map((component) => ({ head: component.head, ratio: component.ratio }))
    .sort((a, b) => a.head - b.head);
  const total = positive.reduce((sum, component) => sum + component.ratio, 0);
  if (total <= 0) return [];
  return positive.map((component) => ({ head: component.head, ratio: component.ratio / total }));
}

function stableHead(value: number): boolean {
  return Number.isInteger(value) && value >= 0 && value < 4;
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
  const material = heads[normalized[0]?.head]?.material ?? 'PLA';
  const available =
    normalized.length >= 2 &&
    normalized.every((component) => heads[component.head]?.material === material);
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

/**
 * Finds the weight distribution of the selected 2-3 components that comes
 * closest to the requested target colour (5 % steps).
 */
export function closestMixedWeights(
  targetColor: string,
  heads: readonly TargetHead[],
  selectedHeads: readonly number[],
): number[] {
  const sorted = [...selectedHeads].sort((a, b) => a - b);
  if (sorted.length <= 1) return [1];
  let bestWeights = sorted.map(() => 1 / sorted.length);
  let bestDistance = Number.POSITIVE_INFINITY;
  const consider = (weights: number[]) => {
    const color = blendColors(
      sorted.map((head, index) => ({ color: heads[head]?.color ?? '#8D8982', ratio: weights[index] })),
    );
    const distance = colorDistance(targetColor, color);
    if (distance < bestDistance) {
      bestDistance = distance;
      bestWeights = weights.slice();
    }
  };
  const step = 5;
  if (sorted.length === 2) {
    for (let a = step; a < 100; a += step) {
      consider([a / 100, (100 - a) / 100]);
    }
  } else {
    for (let a = step; a <= 90; a += step) {
      for (let b = step; b <= 95 - a; b += step) {
        const c = 100 - a - b;
        if (c >= step) consider([a / 100, b / 100, c / 100]);
      }
    }
  }
  return bestWeights;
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
