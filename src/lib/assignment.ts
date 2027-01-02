import type { MessageKey } from '../i18n/messages';
import {
  FALLBACK_COLOR,
  TARGET_MATERIALS,
  colorDistance,
  normalizeHex,
  type TargetMaterial,
} from './colors';
import { MAX_PRINTER_HEADS } from './printer';
import {
  MAX_MIXES,
  MAX_MIX_COMPONENTS,
  MIX_MIN_PERCENT,
  buildMixedEntry,
  closestMixedWeights,
  mixedRecipeKey,
  normalizeMixedComponents,
  type MixedComponent,
} from './mixing';
import {
  UNASSIGNED,
  defaultMapping,
  normalizeMappingForFilaments,
  type ParsedProject,
  type SourceFilament,
  type TargetHead,
} from './threeMf';

export interface CustomMix {
  key: string;
  components: MixedComponent[];
}

export interface FavoriteMix {
  key: string;
  components: MixedComponent[];
}

export interface AssignmentState {
  baseMapping: number[];
  heads: TargetHead[];
  customMixes: CustomMix[];
  perPlate: boolean;
  plateMappings: Record<number, number[]>;
}

export type PreviewMode = 'blend' | 'layers';
export type ExportPreset = 'standard' | 'minimal' | 'custom';

export interface ExportSettings {
  preset: ExportPreset;
  onlyUsedPlates: boolean;
  thumbnails: boolean;
  transparentThumbnails: boolean;
  stripCreatorMetadata: boolean;
}

export type AutoStrategy = 'fidelity' | 'minimal';

export interface MappingExportFile {
  app: 'U1 Farbwerk';
  version: 1;
  headCount: number;
  baseMapping: number[];
  heads: TargetHead[];
  customMixes: CustomMix[];
  perPlate: boolean;
  plateMappings: Record<string, number[]>;
  preservePrinterProfile: boolean;
  printerProfileName: string;
}

export class MappingImportError extends Error {
  code: 'format' | 'version' | 'mapping' | 'project';
  constructor(code: MappingImportError['code'], message: string) {
    super(message);
    this.name = 'MappingImportError';
    this.code = code;
  }
}

const MAX_MAPPING_FILE_CHARS = 512 * 1024;
const MAX_FAVORITES = 32;
const MAX_RECOMMENDED_MIXES = 12;
const HEAD_PENALTY = 28;

export const DEFAULT_HEADS: TargetHead[] = [
  { color: '#C45B2C', material: 'PLA' },
  { color: '#2C6E78', material: 'PLA' },
  { color: '#D7B33F', material: 'PLA' },
  { color: '#6F7D57', material: 'PLA' },
];

export function createDefaultHeads(count: number): TargetHead[] {
  const total = clampHeadCount(count);
  return Array.from({ length: total }, (_, index) => ({
    ...DEFAULT_HEADS[index % DEFAULT_HEADS.length],
  }));
}

export function clampHeadCount(value: number): number {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n)) return 4;
  return Math.max(4, Math.min(MAX_PRINTER_HEADS, n));
}

export function cloneAssignment(state: AssignmentState): AssignmentState {
  return {
    baseMapping: [...state.baseMapping],
    heads: state.heads.map((head) => ({ color: head.color, material: head.material })),
    customMixes: state.customMixes.map((mix) => ({
      key: mix.key,
      components: mix.components.map((component) => ({ head: component.head, ratio: component.ratio })),
    })),
    perPlate: state.perPlate,
    plateMappings: Object.fromEntries(
      Object.entries(state.plateMappings).map(([plateId, mapping]) => [plateId, [...mapping]]),
    ),
  };
}

export function activeMappingFor(
  assignment: AssignmentState,
  perPlate: boolean,
  plateId: number | null,
): number[] {
  if (!perPlate || plateId === null) return assignment.baseMapping;
  return assignment.plateMappings[plateId] ?? assignment.baseMapping;
}

export function ensurePlateMappings(
  plateMappings: Record<number, number[]>,
  plateIds: readonly number[],
  fallback: readonly number[],
  count: number,
  maxTarget: number,
): Record<number, number[]> {
  const next: Record<number, number[]> = {};
  for (const plateId of plateIds) {
    const current = plateMappings[plateId];
    next[plateId] = Array.isArray(current) && current.length === count
      ? normalizeMappingForFilaments(current, count, maxTarget)
      : normalizeMappingForFilaments(fallback, count, maxTarget);
  }
  return next;
}

export function mappingMaxTarget(headCount: number, mixCount: number): number {
  return Math.max(0, headCount - 1 + mixCount);
}

function mixEntryAvailableForHeads(
  heads: readonly TargetHead[],
  components: readonly MixedComponent[],
  disabledHeads: readonly number[],
): boolean {
  const disabled = new Set(disabledHeads);
  return components.every(
    (component) => Boolean(heads[component.head]) && !disabled.has(component.head),
  );
}

function addOrReuseMix(mixes: CustomMix[], components: readonly MixedComponent[]): number {
  const normalized = normalizeMixedComponents(components);
  const key = mixedRecipeKey(normalized);
  const existing = mixes.findIndex((mix) => mix.key === key);
  if (existing >= 0) return existing;
  if (mixes.length >= MAX_MIXES) return -1;
  mixes.push({ key, components: normalized });
  return mixes.length - 1;
}

interface MixCandidate {
  components: MixedComponent[];
  color: string;
  distance: number;
  existingIndex: number;
}

/**
 * Assigns used source colours automatically. Fidelity also considers existing
 * and favourite mixtures plus generated 2-3 head mixtures; minimal heads only
 * maps to physical heads and prefers using as few heads as possible.
 */
export function autoAssignProject(args: {
  filaments: readonly SourceFilament[];
  heads: readonly TargetHead[];
  customMixes: readonly CustomMix[];
  favorites: readonly FavoriteMix[];
  disabledHeads: readonly number[];
  strategy: AutoStrategy;
}): { mapping: number[]; customMixes: CustomMix[] } {
  const { filaments, heads, customMixes, favorites, disabledHeads, strategy } = args;
  const headCount = heads.length;
  const disabled = new Set(disabledHeads);
  const available = Array.from({ length: headCount }, (_, index) => index).filter((index) => !disabled.has(index));
  const mapping = new Array<number>(filaments.length).fill(UNASSIGNED);
  const used = filaments.filter((filament) => filament.used);
  if (!used.length || !available.length) {
    return { mapping, customMixes: customMixes.map((mix) => ({ key: mix.key, components: [...mix.components] })) };
  }

  if (strategy === 'minimal') {
    const sourceColors = used.map((source) => source.color);
    const nearestCache = new Map<string, number>();
    const dist = (color: string, head: number): number => {
      const key = `${color}|${head}`;
      const cached = nearestCache.get(key);
      if (cached !== undefined) return cached;
      const value = colorDistance(color, heads[head]?.color ?? FALLBACK_COLOR);
      nearestCache.set(key, value);
      return value;
    };
    // Restrict the exact search to a bounded candidate set.
    let candidates = available;
    if (available.length > 8) {
      const picked = new Set<number>();
      for (const color of sourceColors) {
        const sorted = [...available].sort((a, b) => dist(color, a) - dist(color, b));
        sorted.slice(0, 2).forEach((head) => picked.add(head));
      }
      available.slice(0, 4).forEach((head) => picked.add(head));
      candidates = [...picked].sort((a, b) => a - b).slice(0, 8);
    }
    let bestSubset: number[] = [candidates[0]];
    let bestCost = Number.POSITIVE_INFINITY;
    const maxSize = Math.min(4, candidates.length);
    const evaluate = (subset: number[], totalCost: number) => {
      const cost = totalCost + subset.length * HEAD_PENALTY;
      if (cost < bestCost - 1e-9) {
        bestCost = cost;
        bestSubset = [...subset];
      }
    };
    const buildSubset = (start: number, subset: number[]) => {
      if (subset.length) {
        let total = 0;
        for (const color of sourceColors) {
          let min = Infinity;
          for (const head of subset) {
            const d = dist(color, head);
            if (d < min) min = d;
          }
          total += min;
        }
        evaluate(subset, total);
      }
      if (subset.length >= maxSize) return;
      for (let i = start; i < candidates.length; i++) {
        subset.push(candidates[i]);
        buildSubset(i + 1, subset);
        subset.pop();
      }
    };
    buildSubset(0, []);
    for (const source of used) {
      let bestHead = bestSubset[0];
      let bestDistance = Number.POSITIVE_INFINITY;
      for (const head of bestSubset) {
        const d = dist(source.color, head);
        if (d < bestDistance) {
          bestDistance = d;
          bestHead = head;
        }
      }
      mapping[source.index] = bestHead;
    }
    return { mapping, customMixes: customMixes.map((mix) => ({ key: mix.key, components: [...mix.components] })) };
  }

  const workingMixes: CustomMix[] = customMixes.map((mix) => ({ key: mix.key, components: [...mix.components] }));
  const favoriteMixCandidates = favorites
    .map((favorite) => ({ favorite, components: normalizeMixedComponents(favorite.components) }))
    .filter(
      ({ components }) =>
        components.length >= 2 &&
        components.every((component) => Boolean(heads[component.head])) &&
        mixEntryAvailableForHeads(heads, components, disabledHeads),
    )
    .map(({ components }) => {
      const entry = buildMixedEntry(heads, components);
      return { components: entry.components, entry };
    })
    .filter(({ entry }) => entry.available);

  const mixCombos: number[][] = [];
  const comboHeads = available
    .slice()
    .sort((a, b) => (heads[a]?.material ?? '').localeCompare(heads[b]?.material ?? '') || a - b);
  // Bound the number of available heads used for automatic mixture search.
  const searchHeads: number[] = [];
  const perMaterial = new Map<string, number>();
  for (const head of comboHeads) {
    const material = heads[head]?.material ?? 'PLA';
    const count = perMaterial.get(material) ?? 0;
    if (count < 5) {
      searchHeads.push(head);
      perMaterial.set(material, count + 1);
    }
    if (searchHeads.length >= 6) break;
  }
  for (let i = 0; i < searchHeads.length; i++) {
    for (let j = i + 1; j < searchHeads.length; j++) {
      if (heads[searchHeads[i]]?.material !== heads[searchHeads[j]]?.material) continue;
      mixCombos.push([searchHeads[i], searchHeads[j]]);
      for (let k = j + 1; k < searchHeads.length; k++) {
        if (heads[searchHeads[i]]?.material !== heads[searchHeads[k]]?.material) continue;
        mixCombos.push([searchHeads[i], searchHeads[j], searchHeads[k]]);
      }
    }
  }

  for (const source of used) {
    let bestHead = available[0];
    let bestDistance = Number.POSITIVE_INFINITY;
    for (const head of available) {
      const d = colorDistance(source.color, heads[head]?.color ?? FALLBACK_COLOR);
      if (d < bestDistance - 1e-9) {
        bestDistance = d;
        bestHead = head;
      }
    }
    let bestMix: MixCandidate | null = null;
    const considerMix = (components: MixedComponent[], color: string, existingIndex: number) => {
      const entry = buildMixedEntry(heads, components);
      if (!entry.available || entry.material !== source.material) return;
      if (!mixEntryAvailableForHeads(heads, entry.components, disabledHeads)) return;
      const distance = colorDistance(source.color, entry.color);
      if (distance < bestDistance - 1e-9 && (!bestMix || distance < bestMix.distance - 1e-9)) {
        bestDistance = distance;
        bestMix = { components: entry.components, color: entry.color, distance, existingIndex };
      }
    };
    workingMixes.forEach((mix, index) => {
      if (mix.components.some((component) => component.head >= headCount)) return;
      considerMix(mix.components, '', index);
    });
    for (const candidate of favoriteMixCandidates) {
      if (candidate.entry.material !== source.material) continue;
      considerMix(candidate.components, candidate.entry.color, -1);
    }
    for (const combo of mixCombos) {
      if (heads[combo[0]]?.material !== source.material) continue;
      const weights = closestMixedWeights(source.color, heads, combo);
      const components = normalizeMixedComponents(
        combo.map((head, index) => ({ head, ratio: weights[index] ?? 0 })).filter((component) => component.ratio > 0),
      );
      if (components.length < 2) continue;
      considerMix(components, '', -1);
    }
    if (bestMix) {
      const found = bestMix as MixCandidate;
      let index = found.existingIndex;
      if (index < 0) index = addOrReuseMix(workingMixes, found.components);
      if (index >= 0) {
        mapping[source.index] = headCount + index;
        continue;
      }
    }
    mapping[source.index] = bestHead;
  }
  return { mapping, customMixes: workingMixes };
}

const EXPORT_PRESETS: Record<Exclude<ExportPreset, 'custom'>, ExportSettings> = {
  standard: {
    preset: 'standard',
    onlyUsedPlates: false,
    thumbnails: true,
    transparentThumbnails: false,
    stripCreatorMetadata: true,
  },
  minimal: {
    preset: 'minimal',
    onlyUsedPlates: true,
    thumbnails: false,
    transparentThumbnails: false,
    stripCreatorMetadata: true,
  },
};

export function exportPresetSettings(preset: Exclude<ExportPreset, 'custom'>): ExportSettings {
  return { ...EXPORT_PRESETS[preset] };
}

export function defaultExportSettings(): ExportSettings {
  return exportPresetSettings('standard');
}

export function sanitizeExportSettings(raw: unknown): ExportSettings {
  if (!raw || typeof raw !== 'object') return defaultExportSettings();
  const value = raw as Record<string, unknown>;
  const preset =
    value.preset === 'standard' || value.preset === 'minimal' || value.preset === 'custom'
      ? value.preset
      : 'standard';
  return {
    preset,
    onlyUsedPlates: Boolean(value.onlyUsedPlates),
    thumbnails: value.thumbnails === undefined ? true : Boolean(value.thumbnails),
    transparentThumbnails: Boolean(value.transparentThumbnails),
    stripCreatorMetadata: value.stripCreatorMetadata === undefined ? true : Boolean(value.stripCreatorMetadata),
  };
}

export function sanitizeFavoriteList(raw: unknown): FavoriteMix[] {
  if (!Array.isArray(raw)) return [];
  const result: FavoriteMix[] = [];
  const seen = new Set<string>();
  for (const item of raw.slice(0, MAX_FAVORITES * 2)) {
    if (!item || typeof item !== 'object') continue;
    const components = normalizeMixedComponents(
      Array.isArray((item as { components?: unknown }).components)
        ? ((item as { components: MixedComponent[] }).components)
        : [],
    );
    if (components.length < 2 || components.length > MAX_MIX_COMPONENTS) continue;
    if (components.some((component) => component.head >= MAX_PRINTER_HEADS)) continue;
    const key = mixedRecipeKey(components);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    result.push({ key, components });
    if (result.length >= MAX_FAVORITES) break;
  }
  return result;
}

export function buildMappingExportFile(args: {
  heads: readonly TargetHead[];
  baseMapping: readonly number[];
  customMixes: readonly CustomMix[];
  perPlate: boolean;
  plateMappings: Record<number, number[]>;
  preservePrinterProfile: boolean;
  printerProfileName: string;
}): string {
  const file: MappingExportFile = {
    app: 'U1 Farbwerk',
    version: 1,
    headCount: args.heads.length,
    baseMapping: [...args.baseMapping],
    heads: args.heads.map((head) => ({ color: head.color, material: head.material })),
    customMixes: args.customMixes.map((mix) => ({
      key: mix.key,
      components: mix.components.map((component) => ({ head: component.head, ratio: component.ratio })),
    })),
    perPlate: args.perPlate,
    plateMappings: Object.fromEntries(
      Object.entries(args.plateMappings).map(([plateId, mapping]) => [plateId, [...mapping]]),
    ),
    preservePrinterProfile: args.preservePrinterProfile,
    printerProfileName: args.printerProfileName.trim(),
  };
  return JSON.stringify(file, null, 2);
}

function sanitizeMappingArray(
  value: unknown,
  sourceCount: number,
  maxTarget: number,
  code: MappingImportError['code'],
): number[] {
  if (!Array.isArray(value) || value.length !== sourceCount) {
    throw new MappingImportError(code, 'Mapping does not match the loaded project.');
  }
  return value.map((entry) => {
    if (!Number.isInteger(entry) || entry < UNASSIGNED || entry > maxTarget) {
      throw new MappingImportError(code, 'Mapping contains an invalid target.');
    }
    return entry as number;
  });
}

export function parseMappingImport(
  text: string,
  project: ParsedProject,
  plateIds: readonly number[],
): {
  assignment: AssignmentState;
  preservePrinterProfile: boolean;
  printerProfileName: string;
} {
  if (typeof text !== 'string' || text.length === 0 || text.length > MAX_MAPPING_FILE_CHARS) {
    throw new MappingImportError('format', 'Mapping file is empty or too large.');
  }
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new MappingImportError('format', 'Mapping file is not valid JSON.');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new MappingImportError('format', 'Mapping file has an unexpected format.');
  }
  const record = data as Record<string, unknown>;
  if (record.version !== 1) {
    throw new MappingImportError('version', 'Unsupported mapping file version.');
  }
  const headCount = clampHeadCount(Number(record.headCount));
  if (!Array.isArray(record.heads) || record.heads.length !== headCount) {
    throw new MappingImportError('format', 'Mapping file does not contain valid printheads.');
  }
  const heads: TargetHead[] = record.heads.map((rawHead) => {
    if (!rawHead || typeof rawHead !== 'object') {
      throw new MappingImportError('format', 'Mapping file does not contain valid printheads.');
    }
    const head = rawHead as Record<string, unknown>;
    const color = normalizeHex(head.color) ?? FALLBACK_COLOR;
    const material =
      typeof head.material === 'string' && (TARGET_MATERIALS as readonly string[]).includes(head.material)
        ? (head.material as TargetMaterial)
        : 'PLA';
    return { color, material };
  });
  const customMixes: CustomMix[] = [];
  if (Array.isArray(record.customMixes)) {
    for (const rawMix of record.customMixes.slice(0, MAX_MIXES * 2)) {
      if (customMixes.length >= MAX_MIXES) break;
      if (!rawMix || typeof rawMix !== 'object') continue;
      const rawComponents = (rawMix as { components?: unknown }).components;
      if (!Array.isArray(rawComponents)) continue;
      const components = normalizeMixedComponents(rawComponents as MixedComponent[]);
      if (components.length < 2 || components.length > MAX_MIX_COMPONENTS) continue;
      if (components.some((component) => component.head >= headCount)) continue;
      const key = mixedRecipeKey(components);
      if (!key || customMixes.some((mix) => mix.key === key)) continue;
      customMixes.push({ key, components });
    }
  }
  const sourceCount = project.filaments.length;
  const maxTarget = headCount - 1 + customMixes.length;
  const baseMapping = sanitizeMappingArray(record.baseMapping, sourceCount, maxTarget, 'mapping');
  const perPlate = Boolean(record.perPlate);
  const plateMappings: Record<number, number[]> = {};
  if (record.plateMappings && typeof record.plateMappings === 'object' && !Array.isArray(record.plateMappings)) {
    for (const plateId of plateIds) {
      const raw = (record.plateMappings as Record<string, unknown>)[String(plateId)];
      if (raw === undefined) continue;
      plateMappings[plateId] = sanitizeMappingArray(raw, sourceCount, maxTarget, 'mapping');
    }
  }
  if (perPlate) {
    for (const plateId of plateIds) {
      if (!plateMappings[plateId]) plateMappings[plateId] = [...baseMapping];
    }
  }
  return {
    assignment: {
      baseMapping,
      heads,
      customMixes,
      perPlate: perPlate && plateIds.length > 1,
      plateMappings,
    },
    preservePrinterProfile: record.preservePrinterProfile === undefined ? true : Boolean(record.preservePrinterProfile),
    printerProfileName:
      typeof record.printerProfileName === 'string' ? record.printerProfileName.trim().slice(0, 200) : '',
  };
}

export interface ValidationIssue {
  id: string;
  severity: 'error' | 'warn' | 'info';
  key: MessageKey;
  params?: Record<string, string | number>;
}

export function validateSetup(args: {
  project: ParsedProject | null;
  heads: readonly TargetHead[];
  mapping: readonly number[];
  plateMappings?: readonly { plateId: number; mapping: readonly number[] }[];
  customMixes: readonly CustomMix[];
  disabledHeads: readonly number[];
  previewOutOfBed: boolean;
  printerProfileName: string;
  preservePrinterProfile: boolean;
  perPlateExport: boolean;
}): ValidationIssue[] {
  const {
    project,
    heads,
    mapping,
    customMixes,
    disabledHeads,
    previewOutOfBed,
    printerProfileName,
    preservePrinterProfile,
    perPlateExport,
  } = args;
  if (!project) return [];
  const issues: ValidationIssue[] = [];
  const headCount = heads.length;
  const disabled = new Set(disabledHeads);
  const used = project.filaments.filter((filament) => filament.used);
  const mappingEntries =
    args.plateMappings && args.plateMappings.length
      ? args.plateMappings.map((entry) => ({ plateId: entry.plateId as number | null, mapping: entry.mapping }))
      : [{ plateId: null as number | null, mapping }];

  const usedMixes = new Set<number>();
  const unassignedLabels: string[] = [];
  const invalidMixLabels: string[] = [];
  const smallMixLabels = new Set<string>();
  const disabledMixLabels = new Set<string>();
  const disabledTargets = new Set<number>();
  const conflicts = new Set<string>();
  const prefix = (plateId: number | null) => (plateId === null ? '' : `P${plateId}:`);

  for (const entry of mappingEntries) {
    const label = (source: SourceFilament) => `${prefix(entry.plateId)}F${source.id}`;
    const targetSources = new Map<number, SourceFilament[]>();
    for (const source of used) {
      const target = entry.mapping[source.index] ?? UNASSIGNED;
      if (target < 0) {
        unassignedLabels.push(label(source));
        continue;
      }
      const list = targetSources.get(target) ?? [];
      list.push(source);
      targetSources.set(target, list);
      if (target >= headCount) {
        const mix = customMixes[target - headCount];
        if (!mix) {
          invalidMixLabels.push(label(source));
          continue;
        }
        usedMixes.add(target - headCount);
        const mixComponents = normalizeMixedComponents(mix.components);
        const entryInfo = buildMixedEntry(heads, mixComponents);
        const hasDisabledHead = mixComponents.some((component) => disabled.has(component.head));
        if (!entryInfo.available) invalidMixLabels.push(label(source));
        if (hasDisabledHead) disabledMixLabels.add(label(source));
        if (entryInfo.components.some((component) => component.ratio * 100 < MIX_MIN_PERCENT - 1e-6)) {
          smallMixLabels.add(label(source));
        }
      } else if (disabled.has(target)) {
        disabledTargets.add(target);
      }
    }
    for (const [target, sources] of targetSources) {
      if (sources.length < 2) continue;
      const distinctColors = new Set(sources.map((source) => source.color));
      if (distinctColors.size < 2) continue;
      const targetLabel = target < headCount ? `T${target + 1}` : `Mix ${target - headCount + 1}`;
      conflicts.add(`${prefix(entry.plateId)}${targetLabel}`);
    }
  }

  if (unassignedLabels.length) {
    issues.push({
      id: 'unassigned',
      severity: 'warn',
      key: 'validation.unassigned',
      params: { sources: unassignedLabels.join(', ') },
    });
  }
  if (invalidMixLabels.length) {
    issues.push({
      id: 'invalidMix',
      severity: 'error',
      key: 'validation.invalidMix',
      params: { sources: invalidMixLabels.join(', ') },
    });
  }
  if (disabledMixLabels.size) {
    issues.push({
      id: 'disabledMix',
      severity: 'warn',
      key: 'validation.disabledMix',
      params: { sources: [...disabledMixLabels].join(', ') },
    });
  }
  if (smallMixLabels.size) {
    issues.push({
      id: 'smallMix',
      severity: 'warn',
      key: 'validation.mixBelowMin',
      params: { sources: [...smallMixLabels].join(', ') },
    });
  }
  for (const head of [...disabledTargets].sort((a, b) => a - b)) {
    issues.push({
      id: `disabled-${head}`,
      severity: 'warn',
      key: 'validation.disabledHead',
      params: { head: head + 1 },
    });
  }
  if (usedMixes.size > MAX_RECOMMENDED_MIXES) {
    issues.push({
      id: 'tooManyMixes',
      severity: 'warn',
      key: 'validation.tooManyMixes',
      params: { count: usedMixes.size, max: MAX_RECOMMENDED_MIXES },
    });
  }

  const colorGroups = new Map<string, number[]>();
  heads.forEach((head, index) => {
    const key = normalizeHex(head.color) ?? head.color;
    const list = colorGroups.get(key) ?? [];
    list.push(index + 1);
    colorGroups.set(key, list);
  });
  const duplicates = [...colorGroups.values()].filter((list) => list.length > 1);
  if (duplicates.length) {
    issues.push({
      id: 'duplicateColors',
      severity: 'warn',
      key: 'validation.duplicateHeadColors',
      params: { heads: duplicates.map((list) => list.map((n) => `T${n}`).join('/')).join(', ') },
    });
  }

  if (conflicts.size) {
    issues.push({
      id: 'colorConflict',
      severity: 'warn',
      key: 'validation.colorConflict',
      params: { targets: [...conflicts].join(', ') },
    });
  }
  if (previewOutOfBed) {
    issues.push({ id: 'outOfBed', severity: 'warn', key: 'validation.outOfBed' });
  }
  if (headCount > 4 && !(preservePrinterProfile && printerProfileName.trim())) {
    issues.push({
      id: 'customProfile',
      severity: 'warn',
      key: 'validation.customProfileNeeded',
      params: { count: headCount },
    });
  }
  if (perPlateExport) {
    issues.push({ id: 'perPlateExport', severity: 'info', key: 'validation.perPlateZip' });
  }
  return issues;
}
