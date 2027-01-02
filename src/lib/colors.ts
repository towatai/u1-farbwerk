export const TARGET_MATERIALS = ['PLA', 'PETG', 'ABS', 'TPU'] as const;
export type TargetMaterial = (typeof TARGET_MATERIALS)[number];

export const FALLBACK_COLOR = '#8A8F98';

export function normalizeHex(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const raw = input.trim();
  const match = raw.match(/^#?([0-9a-fA-F]{6})(?:[0-9a-fA-F]{2})?$/);
  if (match) return `#${match[1].toUpperCase()}`;
  const short = raw.match(/^#?([0-9a-fA-F]{3})$/);
  if (short) {
    const [r, g, b] = short[1].split('');
    return `#${r}${r}${g}${g}${b}${b}`.toUpperCase();
  }
  return null;
}

/** First usable RGB colour of a project filament entry, e.g. "#FF0000;#00FF00". */
export function firstFilamentColor(value: unknown): string | null {
  if (Array.isArray(value)) return firstFilamentColor(value[0]);
  if (typeof value !== 'string') return null;
  for (const part of value.split(';')) {
    const hex = normalizeHex(part);
    if (hex) return hex;
  }
  return null;
}

const RGB_CACHE = new Map<string, readonly [number, number, number]>();
const LAB_CACHE = new Map<string, readonly [number, number, number]>();
const CACHE_LIMIT = 2048;

function cachedRgb(hex: string): readonly [number, number, number] {
  const key = normalizeHex(hex) ?? FALLBACK_COLOR;
  const existing = RGB_CACHE.get(key);
  if (existing) return existing;
  const value: readonly [number, number, number] = [
    parseInt(key.slice(1, 3), 16) / 255,
    parseInt(key.slice(3, 5), 16) / 255,
    parseInt(key.slice(5, 7), 16) / 255,
  ];
  if (RGB_CACHE.size >= CACHE_LIMIT) {
    const first = RGB_CACHE.keys().next().value;
    if (first !== undefined) RGB_CACHE.delete(first);
  }
  RGB_CACHE.set(key, value);
  return value;
}

export function hexToRgb(hex: string): [number, number, number] {
  const [r, g, b] = cachedRgb(hex);
  return [r, g, b];
}

export function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

export function linearToSrgb(c: number): number {
  const clamped = Math.max(0, Math.min(1, c));
  return clamped <= 0.0031308 ? clamped * 12.92 : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
}

function cachedLab(hex: string): readonly [number, number, number] {
  const key = normalizeHex(hex) ?? FALLBACK_COLOR;
  const existing = LAB_CACHE.get(key);
  if (existing) return existing;
  const [r8, g8, b8] = cachedRgb(key);
  const r = srgbToLinear(r8);
  const g = srgbToLinear(g8);
  const b = srgbToLinear(b8);
  const x = (r * 0.4124564 + g * 0.3575761 + b * 0.1804375) / 0.95047;
  const y = r * 0.2126729 + g * 0.7151522 + b * 0.072175;
  const z = (r * 0.0193339 + g * 0.119192 + b * 0.9503041) / 1.08883;
  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f(x);
  const fy = f(y);
  const fz = f(z);
  const value: readonly [number, number, number] = [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
  if (LAB_CACHE.size >= CACHE_LIMIT) {
    const first = LAB_CACHE.keys().next().value;
    if (first !== undefined) LAB_CACHE.delete(first);
  }
  LAB_CACHE.set(key, value);
  return value;
}

export function labOf(hex: string): readonly [number, number, number] {
  return cachedLab(hex);
}

export function colorDistance(a: string, b: string): number {
  const labA = cachedLab(a);
  const labB = cachedLab(b);
  return Math.hypot(labA[0] - labB[0], labA[1] - labB[1], labA[2] - labB[2]);
}

export function nearestIndex(color: string, palette: readonly string[]): number {
  let best = 0;
  let bestDistance = Infinity;
  const lab = cachedLab(color);
  for (let index = 0; index < palette.length; index++) {
    const candidate = cachedLab(palette[index]);
    const distance = Math.hypot(lab[0] - candidate[0], lab[1] - candidate[1], lab[2] - candidate[2]);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = index;
    }
  }
  return best;
}

export function materialFromType(type: string | undefined | null): TargetMaterial {
  const value = (type ?? '').toUpperCase();
  if (value.includes('PETG')) return 'PETG';
  if (value.includes('ABS') || value.includes('ASA')) return 'ABS';
  if (value.includes('TPU') || value.includes('TPE')) return 'TPU';
  return 'PLA';
}

export function readableTextOn(hex: string): '#12100D' | '#F8F5EF' {
  const [r8, g8, b8] = cachedRgb(hex);
  const r = srgbToLinear(r8);
  const g = srgbToLinear(g8);
  const b = srgbToLinear(b8);
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return luminance > 0.38 ? '#12100D' : '#F8F5EF';
}
