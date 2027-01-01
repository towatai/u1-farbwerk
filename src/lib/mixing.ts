import { hexToRgb, type TargetMaterial } from './colors';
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
  /** False when the components use different materials and cannot be mixed. */
  available: boolean;
}

const PAIR_RATIOS: readonly (readonly [number, number])[] = [
  [0.25, 0.75],
  [0.5, 0.5],
  [0.75, 0.25],
];

const TRIPLE_RATIOS: readonly (readonly [number, number, number])[] = [
  [1 / 3, 1 / 3, 1 / 3],
];

function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function linearToSrgb(c: number): number {
  const clamped = Math.max(0, Math.min(1, c));
  return clamped <= 0.0031308 ? clamped * 12.92 : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
}

/**
 * Blends colours in linear light. The slicer prints the components in
 * alternating thin sublayers, so the viewed colour is roughly an additive
 * mixture of the reflected component colours.
 */
export function blendColors(parts: readonly { color: string; ratio: number }[]): string {
  let r = 0;
  let g = 0;
  let b = 0;
  let total = 0;
  for (const part of parts) {
    const [pr, pg, pb] = hexToRgb(part.color).map(srgbToLinear);
    r += pr * part.ratio;
    g += pg * part.ratio;
    b += pb * part.ratio;
    total += part.ratio;
  }
  if (total <= 0) return '#8D8982';
  const toHex = (value: number) =>
    Math.max(0, Math.min(255, Math.round(linearToSrgb(value / total) * 255)))
      .toString(16)
      .padStart(2, '0')
      .toUpperCase();
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

/**
 * Builds all mixed filament candidates from the four loaded base colours.
 * Every pair of heads gets three ratios and every triple gets an equal
 * mixture. The order is deterministic so palette indices remain stable when
 * only a colour changes.
 */
export function generateMixedPalette(heads: readonly TargetHead[]): MixedPaletteEntry[] {
  const palette: MixedPaletteEntry[] = [];
  const count = Math.min(4, heads.length);
  for (let i = 0; i < count; i++) {
    for (let j = i + 1; j < count; j++) {
      for (const [a, b] of PAIR_RATIOS) {
        const components: MixedComponent[] = [
          { head: i, ratio: a },
          { head: j, ratio: b },
        ];
        palette.push(buildEntry(heads, components, `p-${i}-${j}-${a}-${b}`));
      }
    }
  }
  for (let i = 0; i < count; i++) {
    for (let j = i + 1; j < count; j++) {
      for (let k = j + 1; k < count; k++) {
        const [a, b, c] = TRIPLE_RATIOS[0];
        const components: MixedComponent[] = [
          { head: i, ratio: a },
          { head: j, ratio: b },
          { head: k, ratio: c },
        ];
        palette.push(buildEntry(heads, components, `t-${i}-${j}-${k}`));
      }
    }
  }
  return palette;
}

function buildEntry(heads: readonly TargetHead[], components: MixedComponent[], key: string): MixedPaletteEntry {
  const material = heads[components[0].head]?.material ?? 'PLA';
  const available = components.every((component) => heads[component.head]?.material === material);
  return {
    key,
    color: blendColors(
      components.map((component) => ({
        color: heads[component.head]?.color ?? '#8D8982',
        ratio: component.ratio,
      })),
    ),
    material,
    components,
    available,
  };
}
