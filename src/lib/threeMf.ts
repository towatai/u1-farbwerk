import { strFromU8, strToU8, unzipSync, zip } from 'fflate';
import { translator, type Locale } from '../i18n/messages';
import {
  FALLBACK_COLOR,
  firstFilamentColor,
  materialFromType,
  nearestIndex,
  normalizeHex,
  type TargetMaterial,
} from './colors';
import { remapPaintCode, scanPaintCode } from './paint';
import {
  decodeEntities,
  forEachElement,
  forEachOpenTag,
  parseAttrs,
  type XmlElement,
} from './xml';

export const U1_BED = { width: 270, depth: 270, height: 270.05, centerX: 135.5, centerY: 136 };
export const ORCA_TARGET = '2.5.5';

export const MAX_SOURCE_FILAMENTS = 256;
export const MAX_PROJECT_BYTES = 320 * 1024 * 1024;
const MAX_ZIP_ENTRIES = 2048;
const MAX_ENTRY_UNCOMPRESSED = 128 * 1024 * 1024;
const MAX_TOTAL_UNCOMPRESSED = 512 * 1024 * 1024;
const MAX_COMPRESSION_RATIO = 500;
const MAX_TRIANGLE_TAGS = 10_000_000;
const MAX_SETTINGS_ELEMENTS = 250_000;
const MAX_METADATA_ELEMENTS = 100_000;

export interface SourceUsage {
  paintedTriangles: number;
  objectRefs: number;
  paintedLeaves: number;
}

export interface SourceFilament {
  /** Filament position in the source project, 0-based. */
  index: number;
  /** Filament number in the model, 1-based. */
  id: number;
  color: string;
  type: string;
  material: TargetMaterial;
  name: string;
  vendor: string;
  used: boolean;
  usage: SourceUsage;
}

export interface SourcePart {
  id: number;
  name: string;
  extruder: number;
  effectiveExtruder: number;
  subtype: string;
}

export interface SourceObject {
  id: number;
  name: string;
  extruder: number;
  parts: SourcePart[];
}

export interface PlateInstance {
  objectId: number;
  instanceId: number;
}

export interface PlateInfo {
  id: number;
  name: string;
  instances: PlateInstance[];
  objectIds: number[];
}

export interface ParsedProject {
  fileName: string;
  size: number;
  /** Non-model archive payloads (textures, relationships, ...). */
  entries: Record<string, Uint8Array>;
  mainPath: string;
  modelFiles: string[];
  /** Decoded XML text of each model file, cached to avoid repeated decoding. */
  modelTexts: Record<string, string>;
  projectSettings: Record<string, unknown> | null;
  modelSettingsText: string;
  mainModelText: string;
  filaments: SourceFilament[];
  plates: PlateInfo[];
  objects: SourceObject[];
  sourcePrinter: string;
  warnings: string[];
  invalidPaintCount: number;
  totalTriangles: number;
}

export interface TargetHead {
  color: string;
  material: TargetMaterial;
}

export interface MixedTarget {
  color: string;
  material: TargetMaterial;
  /** 0-based physical head indices with their sublayer ratios. */
  components: { head: number; ratio: number }[];
}

export interface ConversionOptions {
  /** Source index -> target: 0..heads-1 physical heads, heads.. mixed targets, -1 unassigned. */
  mapping: number[];
  heads: TargetHead[];
  /** Mixed filament palette referenced by mapping values >= heads.length. */
  mixedTargets?: MixedTarget[];
  /** Keep a user-defined OrcaSlicer printer profile instead of the bundled stock profile. */
  preservePrinterProfile?: boolean;
  /** Exact OrcaSlicer printer profile name to embed (empty = remove reference). */
  printerProfileName?: string;
  thumbnails?: Record<number, { light: Uint8Array; dark?: Uint8Array }>;
  /** Original plate ids to export. Omit or leave empty to export every plate. */
  plateIds?: number[];
  /** Remove creator metadata (designer, title, description, ...) from the root model. */
  stripCreatorMetadata?: boolean;
}

export interface ConversionReport {
  fileName: string;
  size: number;
  usedHeads: number[];
  mergedSources: { head: number; sourceIds: number[] }[];
  mixedFilaments: {
    color: string;
    material: TargetMaterial;
    components: { head: number; ratio: number }[];
    sourceIds: number[];
  }[];
  warnings: string[];
  plateIds: number[];
  invalidPaintCount: number;
  outputName: string;
}

export class ThreeMfError extends Error {
  code: 'not_zip' | 'no_model' | 'no_settings' | 'bad_settings' | 'too_large';
  constructor(code: ThreeMfError['code'], message: string) {
    super(message);
    this.name = 'ThreeMfError';
    this.code = code;
  }
}

export function decodeXml(bytes: Uint8Array): string {
  return strFromU8(bytes).replace(/^\uFEFF/, '');
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : value == null ? '' : String(value);
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : value == null ? [] : [value];
}

function parseExtruderNumber(value: unknown): number {
  const n = Math.floor(Number(value ?? 0));
  if (!Number.isFinite(n) || n <= 0 || n > MAX_SOURCE_FILAMENTS) return 0;
  return n;
}

function metadataMap(xml: string): Record<string, string> {
  const map: Record<string, string> = {};
  forEachElement(
    xml,
    'metadata',
    (element) => {
      const attrs = parseAttrs(element.attrs);
      const key = attrs.key ?? attrs.name;
      if (!key) return;
      let value = attrs.value;
      if (value === undefined && element.body) {
        let inner = '';
        forEachElement(element.body, 'metadata_value', (valueElement) => {
          inner = decodeEntities(valueElement.body.trim());
          return false;
        }, 1);
        value = inner;
      }
      map[key] = value === undefined ? '' : decodeEntities(value);
    },
    MAX_METADATA_ELEMENTS,
  );
  return map;
}

function parseObjects(settingsXml: string, warnings: string[], t: ReturnType<typeof translator>): SourceObject[] {
  const objects: SourceObject[] = [];
  const iteration = forEachElement(
    settingsXml,
    'object',
    (element) => {
      const attrs = parseAttrs(element.attrs);
      const id = Number(attrs.id);
      if (!Number.isFinite(id)) return;
      const parts: SourcePart[] = [];
      const partRanges: [number, number][] = [];
      forEachElement(
        element.body,
        'part',
        (partElement) => {
          const partAttrs = parseAttrs(partElement.attrs);
          const partId = Number(partAttrs.id);
          if (!Number.isFinite(partId)) return;
          const meta = metadataMap(partElement.body);
          const extruder = parseExtruderNumber(meta.extruder);
          parts.push({
            id: partId,
            name: meta.name ?? '',
            extruder,
            effectiveExtruder: extruder,
            subtype: partAttrs.subtype ?? 'normal_part',
          });
          partRanges.push([partElement.start, partElement.end]);
        },
        MAX_SETTINGS_ELEMENTS,
      );
      let bodyWithoutParts = element.body;
      if (partRanges.length) {
        const kept: string[] = [];
        let cursor = 0;
        for (const [start, end] of partRanges) {
          kept.push(bodyWithoutParts.slice(cursor, start));
          cursor = end;
        }
        kept.push(bodyWithoutParts.slice(cursor));
        bodyWithoutParts = kept.join('');
      }
      const topMeta = metadataMap(bodyWithoutParts);
      const objectExtruder = parseExtruderNumber(topMeta.extruder);
      for (const part of parts) {
        if (!part.extruder) part.effectiveExtruder = objectExtruder;
      }
      objects.push({
        id,
        name: topMeta.name ?? '',
        extruder: objectExtruder,
        parts,
      });
    },
    MAX_SETTINGS_ELEMENTS,
  );
  if (iteration.truncated) warnings.push(t('lib.parse.tooManyElements'));
  return objects;
}

function parsePlates(
  settingsXml: string,
  locale: Locale,
  warnings: string[],
): PlateInfo[] {
  const plates: PlateInfo[] = [];
  const t = translator(locale);
  let order = 0;
  const iteration = forEachElement(
    settingsXml,
    'plate',
    (element) => {
      const nestedRanges: [number, number][] = [];
      const instances: PlateInstance[] = [];
      forEachElement(
        element.body,
        'model_instance',
        (instanceElement) => {
          nestedRanges.push([instanceElement.start, instanceElement.end]);
          const im = metadataMap(instanceElement.body);
          const objectId = Number(im.object_id);
          if (!Number.isFinite(objectId)) return;
          const instanceId = Math.floor(Number(im.instance_id ?? 0));
          instances.push({ objectId, instanceId: Number.isFinite(instanceId) ? instanceId : 0 });
        },
        MAX_SETTINGS_ELEMENTS,
      );
      let bodyWithoutInstances = element.body;
      if (nestedRanges.length) {
        const kept: string[] = [];
        let cursor = 0;
        for (const [start, end] of nestedRanges) {
          kept.push(bodyWithoutInstances.slice(cursor, start));
          cursor = end;
        }
        kept.push(bodyWithoutInstances.slice(cursor));
        bodyWithoutInstances = kept.join('');
      }
      const meta = metadataMap(bodyWithoutInstances);
      const explicit = Number(meta.plater_id);
      const id = Number.isFinite(explicit) && explicit > 0 ? Math.floor(explicit) : ++order;
      plates.push({
        id,
        name: meta.plater_name || t('lib.plateFallback', { id }),
        instances,
        objectIds: instances.map((inst) => inst.objectId),
      });
    },
    MAX_SETTINGS_ELEMENTS,
  );
  if (iteration.truncated) warnings.push(t('lib.parse.tooManyElements'));
  return plates;
}

function documentMetadata(mainXml: string): Record<string, string> {
  const resourcesAt = mainXml.indexOf('<resources');
  const head = resourcesAt >= 0 ? mainXml.slice(0, resourcesAt) : mainXml.slice(0, Math.min(mainXml.length, 2_000_000));
  return metadataMap(head);
}

function countPaintInXml(
  xml: string,
  painted: Map<number, { triangles: number; leaves: number }>,
): { triangles: number; invalid: number; truncated: boolean } {
  let triangles = 0;
  let invalid = 0;
  const iteration = forEachOpenTag(
    xml,
    'triangle',
    (attrText) => {
      triangles++;
      if (
        !attrText.includes('paint_color') &&
        !attrText.includes('mmu_segmentation')
      ) {
        return;
      }
      const attrs = parseAttrs(attrText);
      const code = attrs.paint_color ?? attrs['slic3rpe:mmu_segmentation'];
      if (!code) return;
      const scan = scanPaintCode(code);
      if (!scan.valid) {
        invalid++;
        return;
      }
      let counted = false;
      for (const [fil, count] of scan.counts) {
        if (fil <= 0) continue;
        if (fil > MAX_SOURCE_FILAMENTS) {
          invalid++;
          counted = true;
          break;
        }
        counted = true;
        const entry = painted.get(fil) ?? { triangles: 0, leaves: 0 };
        entry.triangles++;
        entry.leaves += count;
        painted.set(fil, entry);
      }
      void counted;
    },
    MAX_TRIANGLE_TAGS,
  );
  return { triangles, invalid, truncated: iteration.truncated };
}

/**
 * Reads a Bambu Studio / OrcaSlicer style project 3MF without converting it.
 * Geometry stays untouched; this gathers everything the UI needs.
 */
export function parseProject(bytes: Uint8Array, fileName: string, locale: Locale = 'de'): ParsedProject {
  const t = translator(locale);
  if (bytes.byteLength > MAX_PROJECT_BYTES) {
    throw new ThreeMfError('too_large', t('lib.parse.tooLarge'));
  }
  let entries: Record<string, Uint8Array>;
  let budgetExceeded = false;
  let entryCount = 0;
  let totalUncompressed = 0;
  try {
    entries = unzipSync(bytes, {
      filter: (file) => {
        entryCount++;
        if (entryCount > MAX_ZIP_ENTRIES) {
          budgetExceeded = true;
          return false;
        }
        const original = file.originalSize;
        const compressed = file.size;
        if (!Number.isFinite(original) || original < 0 || original > MAX_ENTRY_UNCOMPRESSED) {
          budgetExceeded = true;
          return false;
        }
        if (totalUncompressed + original > MAX_TOTAL_UNCOMPRESSED) {
          budgetExceeded = true;
          return false;
        }
        if (compressed > 0 && original / compressed > MAX_COMPRESSION_RATIO) {
          budgetExceeded = true;
          return false;
        }
        totalUncompressed += original;
        return true;
      },
    });
  } catch {
    if (budgetExceeded) throw new ThreeMfError('too_large', t('lib.parse.tooLarge'));
    throw new ThreeMfError('not_zip', t('lib.parse.notZip'));
  }
  if (budgetExceeded) throw new ThreeMfError('too_large', t('lib.parse.tooLarge'));
  const warnings: string[] = [];
  const zipPaths = Object.keys(entries);
  const mainPath = zipPaths.find((n) => n.toLowerCase() === '3d/3dmodel.model');
  if (!mainPath) throw new ThreeMfError('no_model', t('lib.parse.noModel'));

  const mainModelText = decodeXml(entries[mainPath]);
  const modelFiles = zipPaths.filter((n) => n.toLowerCase().endsWith('.model') && !n.includes('_rels'));
  const settingsEntry = zipPaths.find((n) => n.toLowerCase() === 'metadata/model_settings.config');
  const projectEntry = zipPaths.find((n) => n.toLowerCase() === 'metadata/project_settings.config');
  const modelSettingsText = settingsEntry ? decodeXml(entries[settingsEntry]) : '<config></config>';
  const projectSettingsText = projectEntry ? decodeXml(entries[projectEntry]) : null;

  let projectSettings: Record<string, unknown> | null = null;
  if (projectSettingsText) {
    try {
      const parsed = JSON.parse(projectSettingsText);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) projectSettings = parsed as Record<string, unknown>;
      else warnings.push(t('lib.parse.oddSettings'));
    } catch {
      warnings.push(t('lib.parse.unreadableSettings'));
    }
  }

  const objects = parseObjects(modelSettingsText, warnings, t);
  const plates = parsePlates(modelSettingsText, locale, warnings);
  const docMeta = documentMetadata(mainModelText);

  // Decode each model file once; geometry loading and export reuse these texts.
  const modelTexts: Record<string, string> = {};
  for (const file of modelFiles) {
    const entry = entries[file];
    if (!entry) continue;
    modelTexts[file] = file === mainPath ? mainModelText : decodeXml(entry);
  }
  const payloadEntries: Record<string, Uint8Array> = {};
  for (const [path, data] of Object.entries(entries)) {
    if (!modelTexts[path]) payloadEntries[path] = data;
  }

  // Paint usage and triangle counts across the root model and all part files.
  const painted = new Map<number, { triangles: number; leaves: number }>();
  let totalTriangles = 0;
  let invalidPaintCount = 0;
  for (const file of modelFiles) {
    const xml = modelTexts[file];
    if (!xml) continue;
    const res = countPaintInXml(xml, painted);
    if (res.truncated) throw new ThreeMfError('too_large', t('lib.parse.tooLarge'));
    totalTriangles += res.triangles;
    invalidPaintCount += res.invalid;
  }

  const objectRefs = new Map<number, number>();
  for (const object of objects) {
    if (object.parts.length) {
      for (const part of object.parts) {
        if (part.effectiveExtruder > 0) objectRefs.set(part.effectiveExtruder, (objectRefs.get(part.effectiveExtruder) ?? 0) + 1);
      }
    } else if (object.extruder > 0) {
      objectRefs.set(object.extruder, (objectRefs.get(object.extruder) ?? 0) + 1);
    }
  }

  // Any paint reference can point past the palette in a damaged file.
  let maxReferenced = 0;
  for (const fil of painted.keys()) maxReferenced = Math.max(maxReferenced, fil);
  for (const fil of objectRefs.keys()) maxReferenced = Math.max(maxReferenced, fil);
  maxReferenced = Math.min(maxReferenced, MAX_SOURCE_FILAMENTS);

  const colors = asArray(projectSettings?.filament_colour);
  const types = asArray(projectSettings?.filament_type);
  const names = asArray(projectSettings?.filament_settings_id);
  const vendors = asArray(projectSettings?.filament_vendor);
  const declared = Math.min(Math.max(colors.length, maxReferenced, 1), MAX_SOURCE_FILAMENTS);
  const filaments: SourceFilament[] = [];
  for (let i = 0; i < declared; i++) {
    const color = firstFilamentColor(colors[i]) ?? FALLBACK_COLOR;
    const type = asString(types[i] ?? types[0] ?? 'PLA') || 'PLA';
    const usagePaint = painted.get(i + 1);
    const refs = objectRefs.get(i + 1) ?? 0;
    const usage: SourceUsage = {
      paintedTriangles: usagePaint?.triangles ?? 0,
      paintedLeaves: usagePaint?.leaves ?? 0,
      objectRefs: refs,
    };
    const settingsName = asString(names[i]) || `Filament ${i + 1}`;
    filaments.push({
      index: i,
      id: i + 1,
      color,
      type,
      material: materialFromType(type),
      name: settingsName,
      vendor: asString(vendors[i]),
      used: usage.paintedTriangles > 0 || refs > 0,
      usage,
    });
  }

  if (invalidPaintCount > 0) {
    warnings.push(
      invalidPaintCount === 1
        ? t('lib.parse.invalidPaintOne')
        : t('lib.parse.invalidPaintMany', { count: invalidPaintCount }),
    );
  }
  if (!projectEntry) {
    warnings.push(t('lib.parse.noProject'));
  }
  if (!plates.length) {
    warnings.push(t('lib.parse.noPlates'));
  }

  return {
    fileName,
    size: bytes.byteLength,
    entries: payloadEntries,
    mainPath,
    modelFiles,
    modelTexts,
    projectSettings,
    modelSettingsText,
    mainModelText,
    filaments,
    plates,
    objects,
    sourcePrinter: asString(projectSettings?.printer_model) || 'Bambu Studio / OrcaSlicer',
    warnings,
    invalidPaintCount,
    totalTriangles,
  };
}

/** Inactive source slots are represented by -1. */
export const UNASSIGNED = -1;

/** Neutral placeholders for genuinely empty U1 heads (never used by geometry). */
export const EMPTY_HEAD_COLORS = ['#8D8982', '#8D8982', '#8D8982', '#8D8982'] as const;

/**
 * Suggests a head assignment for the used colours first; extras go to the
 * nearest colour. Source slots the model never uses stay unassigned (-1).
 */
export function defaultMapping(
  filaments: readonly SourceFilament[],
  headCount = 4,
): { mapping: number[]; heads: TargetHead[] } {
  const count = Math.max(1, Math.floor(headCount) || 4);
  const usedIndices = filaments.filter((filament) => filament.used).map((filament) => filament.index);
  const activeIndices = usedIndices.length ? usedIndices : filaments.length ? [filaments[0].index] : [];
  const order = activeIndices.sort((a, b) => {
    const fa = filaments[a];
    const fb = filaments[b];
    return (
      fb.usage.paintedTriangles + fb.usage.objectRefs - (fa.usage.paintedTriangles + fa.usage.objectRefs) || a - b
    );
  });
  const mapping = new Array<number>(filaments.length).fill(UNASSIGNED);
  const headColors: (string | null)[] = new Array<string | null>(count).fill(null);
  const headMaterial: (TargetMaterial | null)[] = new Array<TargetMaterial | null>(count).fill(null);
  let assigned = 0;
  for (const index of order) {
    const filament = filaments[index];
    let target = -1;
    if (assigned < count) {
      target = assigned++;
      headColors[target] = filament.color;
      headMaterial[target] = filament.material;
    } else {
      const palette = headColors.map((c) => c ?? FALLBACK_COLOR);
      target = palette.reduce(
        (best, _, i) =>
          colorGap(filament.color, palette[i]) < colorGap(filament.color, palette[best]) ? i : best,
        0,
      );
    }
    mapping[index] = target;
  }
  const heads: TargetHead[] = Array.from({ length: count }, (_, i) => ({
    color: headColors[i] ?? EMPTY_HEAD_COLORS[i % EMPTY_HEAD_COLORS.length],
    material: headMaterial[i] ?? 'PLA',
  }));
  return { mapping, heads };
  function colorGap(a: string, b: string): number {
    const pa = parseInt(a.slice(1), 16);
    const pb = parseInt(b.slice(1), 16);
    const dr = ((pa >> 16) & 255) - ((pb >> 16) & 255);
    const dg = ((pa >> 8) & 255) - ((pb >> 8) & 255);
    const db = (pa & 255) - (pb & 255);
    return dr * dr * 0.3 + dg * dg * 0.59 + db * db * 0.11;
  }
}

/** Keeps 0..maxTarget as targets and -1 for source slots that are not part of the project. */
export function normalizeMappingForFilaments(mapping: readonly number[], count: number, maxTarget = 3): number[] {
  return Array.from({ length: count }, (_, i) => {
    const value = mapping[i];
    return Number.isInteger(value) && value >= 0 && value <= maxTarget ? value : UNASSIGNED;
  });
}

/** Finds a free or nearest head for a source slot that is being included. */
export function suggestHeadForSource(
  sourceIndex: number,
  sourceColor: string,
  mapping: readonly number[],
  headColors: readonly string[],
): number {
  const headCount = headColors.length;
  const occupied = new Set(
    mapping.filter((target, index) => index !== sourceIndex && target >= 0 && target < headCount),
  );
  if (occupied.size < headCount) {
    for (let head = 0; head < headCount; head++) if (!occupied.has(head)) return head;
  }
  return nearestIndex(sourceColor, headColors);
}

function escapeXmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function remapExtruderMetadata(xml: string, mapping1: readonly number[]): string {
  return xml.replace(/<metadata\b[^>]*>/g, (tag) => {
    const attrs = parseAttrs(tag.slice(8, -1));
    const key = attrs.key ?? '';
    if (!(key === 'extruder' || key.endsWith('_extruder'))) return tag;
    const value = Number(attrs.value);
    if (!Number.isInteger(value) || value <= 0) return tag;
    const mapped = mapping1[value - 1];
    const target = Number.isInteger(mapped) && mapped > 0 ? mapped : 1;
    return tag.replace(/(\bvalue\s*=\s*)(["'])([^"']*)\2/, `$1"${target}"`);
  });
}

function remapPaintAttributes(xml: string, mapping1: readonly number[]): { xml: string; invalid: number } {
  let invalid = 0;
  const remapCache = new Map<string, string | null>();
  const re = /<triangle\b[^>]*>/g;
  const rewritten = xml.replace(re, (tag) => {
    return tag.replace(
      /(\b(?:paint_color|slic3rpe:mmu_segmentation)\s*=\s*)(["'])([^"]*)\2/g,
      (whole, prefix: string, quote: string, code: string) => {
        if (!code) return whole;
        let mapped = remapCache.get(code);
        if (mapped === undefined) {
          mapped = remapPaintCode(code, mapping1, 1);
          if (remapCache.size < 8192) remapCache.set(code, mapped);
        }
        if (mapped === null) {
          invalid++;
          return '';
        }
        return `${prefix}${quote}${mapped}${quote}`;
      },
    );
  });
  return { xml: rewritten, invalid };
}

const CREATOR_METADATA_NAMES = new Set([
  'Title',
  'Description',
  'Designer',
  'Copyright',
  'License',
  'CreationDate',
  'ModificationDate',
]);

function setApplicationMetadata(xml: string, stripCreatorMetadata: boolean): string {
  const application = `OrcaSlicer-${ORCA_TARGET}`;
  const resourcesAt = xml.indexOf('<resources');
  const head = resourcesAt >= 0 ? xml.slice(0, resourcesAt) : xml;
  const tail = resourcesAt >= 0 ? xml.slice(resourcesAt) : '';
  const modelElementEnd = (() => {
    let end = -1;
    forEachOpenTag(
      head,
      'model',
      (_attrs, _start, tagEnd) => {
        end = tagEnd;
        return false;
      },
      1,
    );
    return end;
  })();
  if (modelElementEnd < 0) return xml;

  const removeRanges: [number, number][] = [];
  const removeNames = new Set(['Application', 'OrcaSlicer']);
  if (stripCreatorMetadata) for (const name of CREATOR_METADATA_NAMES) removeNames.add(name);
  forEachElement(head, 'metadata', (element) => {
    const attrs = parseAttrs(element.attrs);
    if (attrs.name && removeNames.has(attrs.name)) {
      removeRanges.push([element.start, element.end]);
    }
  });
  let nextHead = head;
  if (removeRanges.length) {
    const kept: string[] = [];
    let cursor = 0;
    for (const [start, end] of removeRanges) {
      if (start < cursor) continue;
      kept.push(nextHead.slice(cursor, start));
      cursor = end;
    }
    kept.push(nextHead.slice(cursor));
    nextHead = kept.join('');
  }
  // Re-find the model tag end after removals (it is before any metadata).
  let insertAt = -1;
  forEachOpenTag(
    nextHead,
    'model',
    (_attrs, _start, tagEnd) => {
      insertAt = tagEnd;
      return false;
    },
    1,
  );
  if (insertAt < 0) return xml;
  const injected =
    `\n <metadata name="Application">${application}</metadata>\n <metadata name="OrcaSlicer">${ORCA_TARGET}</metadata>`;
  return `${nextHead.slice(0, insertAt)}${injected}${nextHead.slice(insertAt)}${tail}`;
}

function plateBlocks(settingsXml: string): { id: number; raw: string; start: number; end: number }[] {
  const blocks: { id: number; raw: string; start: number; end: number }[] = [];
  forEachElement(
    settingsXml,
    'plate',
    (element) => {
      const meta = metadataMap(element.body);
      const id = Number(meta.plater_id);
      if (!Number.isFinite(id)) return;
      blocks.push({
        id: Math.floor(id),
        raw: settingsXml.slice(element.start, element.end),
        start: element.start,
        end: element.end,
      });
    },
    2000,
  );
  return blocks;
}

function updatePlateThumbnails(
  settingsXml: string,
  plateIds: readonly number[],
  thumbnails: ConversionOptions['thumbnails'],
): string {
  let result = settingsXml;
  for (const block of plateBlocks(settingsXml).sort((a, b) => b.start - a.start)) {
    if (!plateIds.includes(block.id)) continue;
    const thumb = thumbnails?.[block.id];
    let raw = block.raw.replace(THUMBNAIL_METADATA_RE, '');
    if (thumb) {
      const lightPath = `Metadata/plate_${block.id}.png`;
      const darkPath = `Metadata/plate_${block.id}_no_light.png`;
      const setKey = (xml: string, key: string, value: string): string => {
        const re = new RegExp(`(<metadata\\s+key="${key}"\\s+value=")[^"]*("\\s*/>)`, 'g');
        if (re.test(xml)) return xml.replace(re, `$1${escapeXmlAttr(value)}$2`);
        return xml.replace(/<\/plate>/, `  <metadata key="${key}" value="${escapeXmlAttr(value)}"/>\n  </plate>`);
      };
      raw = setKey(raw, 'thumbnail_file', lightPath);
      raw = setKey(raw, 'thumbnail_no_light_file', darkPath);
    }
    result = result.slice(0, block.start) + raw + result.slice(block.end);
  }
  return result;
}

function buildContentTypes(): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
 <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
 <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>
 <Default Extension="png" ContentType="image/png"/>
 <Default Extension="jpg" ContentType="image/jpeg"/>
 <Default Extension="json" ContentType="application/json"/>
</Types>`;
}

function buildRootRels(thumbIds: number[]): string {
  const lines = [
    ' <Relationship Target="/3D/3dmodel.model" Id="rel-1" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>',
  ];
  thumbIds.forEach((id, i) => {
    lines.push(
      ` <Relationship Target="/Metadata/plate_${id}.png" Id="rel-${i + 2}" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/thumbnail"/>`,
    );
  });
  return `<?xml version="1.0" encoding="UTF-8"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">\n${lines.join('\n')}\n</Relationships>`;
}

const THUMBNAIL_METADATA_RE =
  /[ \t]*<metadata\s+key="(?:thumbnail_file|thumbnail_no_light_file|top_file|pick_file)"\s+value="[^"]*"\s*\/>\r?\n?/g;

interface PlateFilterResult {
  mainXml: string;
  settingsXml: string;
  keptOriginalIds: number[];
  idMap: Map<number, number>;
  filtered: boolean;
}

function removeRanges(xml: string, ranges: [number, number][]): string {
  if (!ranges.length) return xml;
  const sorted = [...ranges].sort((a, b) => a[0] - b[0]);
  const kept: string[] = [];
  let cursor = 0;
  for (const [start, end] of sorted) {
    if (start < cursor) continue;
    kept.push(xml.slice(cursor, start));
    cursor = end;
  }
  kept.push(xml.slice(cursor));
  return kept.join('');
}

function filterPlates(
  mainXml: string,
  settingsXml: string,
  allPlates: readonly PlateInfo[],
  selectedOption: readonly number[] | undefined,
): PlateFilterResult {
  const allIds = allPlates.map((plate) => plate.id);
  const idMap = new Map<number, number>();
  if (!allPlates.length || selectedOption === undefined || selectedOption.length === 0) {
    allIds.forEach((id) => idMap.set(id, id));
    return { mainXml, settingsXml, keptOriginalIds: allIds, idMap, filtered: false };
  }
  const selected = allIds.filter((id) => selectedOption.includes(id));
  if (!selected.length || selected.length === allIds.length) {
    allIds.forEach((id) => idMap.set(id, id));
    return { mainXml, settingsXml, keptOriginalIds: allIds, idMap, filtered: false };
  }

  const removedPlates = allPlates.filter((plate) => !selected.includes(plate.id));
  const keptObjectIds = new Set(allPlates.filter((plate) => selected.includes(plate.id)).flatMap((plate) => plate.objectIds));
  const removedObjectIds = new Set(removedPlates.flatMap((plate) => plate.objectIds).filter((id) => !keptObjectIds.has(id)));

  // Remove build items of objects that only exist on unselected plates.
  const nextMain = mainXml.replace(/<item\b[^>]*?\/?>(?:<\/item>)?/g, (tag) => {
    const attrs = parseAttrs(tag);
    const objectId = Number(attrs.objectid);
    return removedObjectIds.has(objectId) ? '' : tag;
  });

  // Keep only selected plates, renumber them 1..N like a freshly saved project,
  // and strip old thumbnails so the generated previews replace them cleanly.
  const blocks = plateBlocks(settingsXml).sort((a, b) => a.start - b.start);
  let nextSettings = '';
  let cursor = 0;
  let nextId = 0;
  for (const block of blocks) {
    nextSettings += settingsXml.slice(cursor, block.start);
    cursor = block.end;
    if (!selected.includes(block.id)) continue;
    nextId++;
    idMap.set(block.id, nextId);
    let raw = block.raw.replace(
      /(<metadata\s+key="plater_id"\s+value=")\d+("\s*\/>)/,
      `$1${nextId}$2`,
    );
    raw = raw.replace(THUMBNAIL_METADATA_RE, '');
    nextSettings += raw;
  }
  nextSettings += settingsXml.slice(cursor);

  // Drop assemble entries and model_settings object blocks that belonged to removed plates.
  if (removedObjectIds.size) {
    nextSettings = nextSettings.replace(/<assemble_item\b[^>]*?\/>\r?\n?/g, (tag) => {
      return removedObjectIds.has(Number(parseAttrs(tag).object_id)) ? '' : tag;
    });
    const objectRanges: [number, number][] = [];
    forEachElement(nextSettings, 'object', (element) => {
      if (removedObjectIds.has(Number(parseAttrs(element.attrs).id))) {
        objectRanges.push([element.start, element.end]);
      }
    });
    nextSettings = removeRanges(nextSettings, objectRanges);
  }

  return {
    mainXml: nextMain,
    settingsXml: nextSettings,
    keptOriginalIds: selected,
    idMap,
    filtered: true,
  };
}

function shiftedTransform(transform: string, dx: number, dy: number): string | null {
  const parts = transform.trim().split(/\s+/).map(Number);
  if (parts.length !== 12 || parts.some((n) => !Number.isFinite(n))) return null;
  parts[9] += dx;
  parts[10] += dy;
  return parts.map((n) => Number(n.toFixed(5))).join(' ');
}

function applyBuildShifts(mainXml: string, shifts: ReadonlyMap<number, [number, number]>): string {
  if (!shifts.size) return mainXml;
  return mainXml.replace(/<item\b[^>]*?\/?>(?:<\/item>)?/g, (tag) => {
    const attrs = parseAttrs(tag);
    const shift = shifts.get(Number(attrs.objectid));
    if (!shift || !attrs.transform) return tag;
    const next = shiftedTransform(attrs.transform, shift[0], shift[1]);
    return next ? tag.replace(/(\btransform\s*=\s*)(["'])([^"']*)\2/, `$1"${next}"`) : tag;
  });
}

function applyAssembleShifts(settingsXml: string, shifts: ReadonlyMap<number, [number, number]>): string {
  if (!shifts.size) return settingsXml;
  return settingsXml.replace(/<assemble_item\b[^>]*?\/>/g, (tag) => {
    const attrs = parseAttrs(tag);
    // Volume entries carry volume_id and keep the local part matrix. Only the
    // per-instance placement transforms move with their plate.
    if (!('instance_id' in attrs)) return tag;
    const shift = shifts.get(Number(attrs.object_id));
    if (!shift || !attrs.transform) return tag;
    const next = shiftedTransform(attrs.transform, shift[0], shift[1]);
    return next ? tag.replace(/(\btransform\s*=\s*)(["'])([^"']*)\2/, `$1"${next}"`) : tag;
  });
}

export interface BuildInput {
  project: ParsedProject;
  options: ConversionOptions;
  baseConfig: Record<string, unknown>;
  /** Homogeneous base profile per material, used to derive settings for heads 5+. */
  materialConfigs?: Record<string, Record<string, unknown>>;
  locale?: Locale;
  /** Object id -> XY shift applied to build items and assemble placements in the output. */
  plateShifts?: ReadonlyMap<number, [number, number]>;
}

/** Arrays in the stock profile whose four entries belong to extruders, not filaments. */
const EXTRUDER_ONLY_ARRAYS = new Set([
  'default_nozzle_volume_type',
  'extruder_colour',
  'extruder_offset',
  'extruder_printable_height',
  'extruder_type',
  'extruder_variant_list',
  'flush_multiplier',
  'max_layer_height',
  'min_layer_height',
  'nozzle_diameter',
  'nozzle_volume_type',
]);

interface VirtualFilament {
  paletteIndex: number;
  filamentNumber: number;
  target: MixedTarget;
}

function buildProjectConfig(
  baseConfig: Record<string, unknown>,
  heads: readonly TargetHead[],
  virtuals: readonly VirtualFilament[],
  materialConfigs: Record<string, Record<string, unknown>> = {},
): Record<string, unknown> {
  const config: Record<string, unknown> = { ...baseConfig };
  const headCount = heads.length;
  const totalCount = headCount + virtuals.length;
  // Always enable mixed-colour sublayers explicitly in exported projects.
  config.enable_mixed_color_sublayer = '1';
  const virtualHead = (virtual: VirtualFilament): number =>
    Math.max(0, Math.min(headCount - 1, virtual.target.components[0]?.head ?? 0));

  // The composed base config covers heads 0..3 only. Heads 5+ and virtual
  // filaments take their per-filament values from the matching material's
  // homogeneous base profile.
  const valueForHead = (key: string, value: unknown[], index: number): unknown => {
    if (index < 4) return value[index];
    const materialConfig = materialConfigs[heads[index]?.material ?? 'PLA'] ?? materialConfigs.PLA;
    const materialArray = materialConfig?.[key];
    if (Array.isArray(materialArray)) return materialArray[0] ?? value[0];
    return value[0];
  };
  const pairForHead = (key: string, value: unknown[], index: number): [unknown, unknown] => {
    if (index < 4) {
      return [value[index * 2] ?? value[0], value[index * 2 + 1] ?? value[1]];
    }
    const materialConfig = materialConfigs[heads[index]?.material ?? 'PLA'] ?? materialConfigs.PLA;
    const materialArray = materialConfig?.[key];
    if (Array.isArray(materialArray)) {
      return [materialArray[0] ?? value[0], materialArray[1] ?? value[1]];
    }
    return [value[0], value[1]];
  };
  for (const [key, value] of Object.entries(baseConfig)) {
    if (!Array.isArray(value)) continue;
    if (key === 'printable_area') continue;
    if (key === 'filament_map' || key === 'filament_nozzle_map' || key === 'filament_volume_map') {
      if (value.length === 1) {
        // Preserve the stock vectors for an unchanged four-head project.
        if (headCount === 4 && virtuals.length === 0) continue;
        if (key === 'filament_nozzle_map') {
          config[key] = [value[0] ?? '1', ...new Array(totalCount - 1).fill('0')];
        } else {
          config[key] = new Array(totalCount).fill(value[0] ?? (key === 'filament_volume_map' ? '0' : '1'));
        }
      }
      continue;
    }

    if (value.length === 4) {
      if (EXTRUDER_ONLY_ARRAYS.has(key)) {
        if (headCount !== 4) {
          config[key] = Array.from({ length: headCount }, (_, index) => value[index] ?? value[0]);
        }
        continue;
      }
      const next = Array.from({ length: headCount }, (_, index) => valueForHead(key, value, index));
      for (const virtual of virtuals) next.push(valueForHead(key, value, virtualHead(virtual)));
      config[key] = next;
      continue;
    }

    if (value.length === 6 && !virtuals.length && headCount === 4) continue;

    if (value.length === 6) {
      if (headCount === 4) {
        const next = [...value];
        for (const _virtual of virtuals) next.push(value[value.length - 1] ?? '');
        config[key] = next;
      } else {
        const next: unknown[] = Array.from({ length: headCount }, (_, index) => value[index] ?? value[0]);
        for (const _virtual of virtuals) next.push(value[value.length - 1] ?? '');
        next.push(value[value.length - 2] ?? '', value[value.length - 1] ?? '');
        config[key] = next;
      }
      continue;
    }

    if (value.length === 8) {
      // OrcaSlicer stores every per-filament process/override array with two
      // entries per filament (standard/high-flow nozzle variants).
      if (key === 'print_extruder_id' || key === 'printer_extruder_id') {
        const next: string[] = [];
        for (let index = 0; index < headCount; index++) {
          const id = String(index + 1);
          next.push(id, id);
        }
        for (const virtual of virtuals) {
          const id = String(virtualHead(virtual) + 1);
          next.push(id, id);
        }
        config[key] = next;
        continue;
      }
      const next: unknown[] = [];
      for (let index = 0; index < headCount; index++) {
        const pair = pairForHead(key, value, index);
        next.push(pair[0], pair[1]);
      }
      for (const virtual of virtuals) {
        const pair = pairForHead(key, value, virtualHead(virtual));
        next.push(pair[0], pair[1]);
      }
      config[key] = next;
    }
  }

  config.filament_colour = [
    ...heads.map((head) => normalizeHex(head.color) ?? FALLBACK_COLOR),
    ...virtuals.map((virtual) => normalizeHex(virtual.target.color) ?? FALLBACK_COLOR),
  ];
  config.filament_type = [...heads.map((head) => head.material), ...virtuals.map((virtual) => virtual.target.material)];
  config.filament_is_mixed = Array.from({ length: totalCount }, (_, index) => (index >= headCount ? '1' : '0'));
  config.filament_mixed_components = Array.from({ length: totalCount }, (_, index) => {
    if (index < headCount) return '';
    const target = virtuals[index - headCount]?.target;
    return target ? target.components.map((component) => component.head + 1).join(',') : '';
  });
  config.filament_mixed_sublayer_ratios = Array.from({ length: totalCount }, (_, index) => {
    if (index < headCount) return '';
    const target = virtuals[index - headCount]?.target;
    return target ? target.components.map((component) => component.ratio.toFixed(4)).join(',') : '';
  });
  // OrcaSlicer identifies every filament/variant slot by this 1-based index;
  // duplicate entries left over from copying a component crash project loading.
  if (Array.isArray(baseConfig.filament_self_index)) {
    config.filament_self_index = Array.from({ length: totalCount * 2 }, (_, index) => String(Math.floor(index / 2) + 1));
  }
  return config;
}

/** Rejects zip-slip style entry names and normalises path separators. */
function safeEntryPath(path: string): string | null {
  if (typeof path !== 'string' || !path || path.length > 512) return null;
  if (path.includes('\0')) return null;
  const normalized = path.replace(/\\/g, '/');
  if (normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized)) return null;
  const parts: string[] = [];
  for (const part of normalized.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') return null;
    parts.push(part);
  }
  return parts.length ? parts.join('/') : null;
}

function canonical3dPath(path: string): string | null {
  const safe = safeEntryPath(path);
  if (!safe) return null;
  if (safe.toLowerCase().startsWith('3d/')) return `3D/${safe.slice(3)}`;
  return safe;
}

function normalizeModelReferences(xml: string): string {
  return xml.replace(/(\bp:path\s*=\s*)(["'])([^"']*)\2/g, (whole, prefix: string, quote: string, value: string) => {
    const next = value.replace(/^\/?3d\//i, (match) => (match.startsWith('/') ? '/3D/' : '3D/'));
    return next === value ? whole : `${prefix}${quote}${next}${quote}`;
  });
}

interface ModelObjectDef {
  id: number;
  components: { objectId: number; path: string }[];
}

interface ModelFileDef {
  xml: string;
  objects: Map<number, ModelObjectDef>;
  truncated: boolean;
}

function parseModelObjectDefs(xml: string): ModelFileDef {
  const objects = new Map<number, ModelObjectDef>();
  const iteration = forEachElement(
    xml,
    'object',
    (element) => {
      const attrs = parseAttrs(element.attrs);
      const id = Number(attrs.id);
      if (!Number.isFinite(id)) return;
      const components: { objectId: number; path: string }[] = [];
      if (!element.body.includes('<mesh')) {
        forEachElement(
          element.body,
          'component',
          (componentElement) => {
            const componentAttrs = parseAttrs(componentElement.attrs);
            const objectId = Number(componentAttrs.objectid);
            if (!Number.isFinite(objectId)) return;
            components.push({ objectId, path: componentAttrs['p:path'] ?? '' });
          },
          250_000,
        );
      }
      objects.set(id, { id, components });
    },
    250_000,
  );
  return { xml, objects, truncated: iteration.truncated };
}

/**
 * Removes model objects (and external model files) that are not reachable from
 * the remaining build items. This keeps per-plate export files small instead
 * of copying every plate's geometry into each 3MF.
 */
function pruneUnusedModelGeometry(
  mainXml: string,
  externalModels: Map<string, string>,
): { mainXml: string; externalModels: Map<string, string> } {
  const mainPath = '3D/3dmodel.model';
  const buildItems = new Set<number>();
  const itemIteration = forEachOpenTag(
    mainXml,
    'item',
    (attrText) => {
      const objectId = Number(parseAttrs(attrText).objectid);
      if (Number.isFinite(objectId)) buildItems.add(objectId);
    },
    100_000,
  );
  if (itemIteration.truncated || !buildItems.size) return { mainXml, externalModels };

  const files = new Map<string, ModelFileDef>();
  const mainDefs = parseModelObjectDefs(mainXml);
  if (mainDefs.truncated) return { mainXml, externalModels };
  files.set(mainPath, mainDefs);
  for (const [path, xml] of externalModels) {
    const defs = parseModelObjectDefs(xml);
    if (defs.truncated) return { mainXml, externalModels };
    files.set(path, defs);
  }
  const lowerPaths = new Map<string, string>();
  for (const path of files.keys()) lowerPaths.set(path.toLowerCase(), path);

  const resolveFile = (currentPath: string, componentPath: string): string | null => {
    if (!componentPath.trim()) return currentPath;
    let raw = componentPath.trim();
    try {
      raw = decodeURIComponent(raw);
    } catch {
      // keep raw path
    }
    raw = raw.replace(/\\/g, '/').replace(/^\/+/, '');
    const candidates: string[] = [];
    const canonical = canonical3dPath(raw);
    if (canonical) candidates.push(canonical);
    const slash = currentPath.lastIndexOf('/');
    if (slash >= 0) {
      const relative = safeEntryPath(`${currentPath.slice(0, slash + 1)}${raw}`);
      if (relative) candidates.push(relative);
    }
    for (const candidate of candidates) {
      if (files.has(candidate)) return candidate;
      const lowerMatch = lowerPaths.get(candidate.toLowerCase());
      if (lowerMatch) return lowerMatch;
    }
    return null;
  };

  const visited = new Set<string>();
  const reachableFiles = new Set<string>();
  const queue: { path: string; objectId: number }[] = [...buildItems].map((objectId) => ({
    path: mainPath,
    objectId,
  }));
  while (queue.length) {
    const current = queue.pop()!;
    const key = `${current.path}#${current.objectId}`;
    if (visited.has(key)) continue;
    const file = files.get(current.path);
    if (!file) continue;
    const def = file.objects.get(current.objectId);
    if (!def) continue;
    visited.add(key);
    reachableFiles.add(current.path);
    for (const component of def.components) {
      const targetPath = resolveFile(current.path, component.path);
      if (!targetPath) continue;
      const targetFile = files.get(targetPath);
      if (!targetFile?.objects.has(component.objectId)) continue;
      const childKey = `${targetPath}#${component.objectId}`;
      if (!visited.has(childKey)) queue.push({ path: targetPath, objectId: component.objectId });
    }
  }

  let nextMain = mainXml;
  const nextExternal = new Map<string, string>();
  for (const [path, file] of files) {
    if (path !== mainPath && file.objects.size > 0 && !reachableFiles.has(path)) continue;
    const ranges: [number, number][] = [];
    let truncated = false;
    const iteration = forEachElement(
      file.xml,
      'object',
      (element) => {
        const id = Number(parseAttrs(element.attrs).id);
        if (Number.isFinite(id) && !visited.has(`${path}#${id}`)) {
          ranges.push([element.start, element.end]);
        }
      },
      250_000,
    );
    truncated = iteration.truncated;
    if (truncated) return { mainXml, externalModels };
    const xml = ranges.length ? removeRanges(file.xml, ranges) : file.xml;
    if (path === mainPath) nextMain = xml;
    else nextExternal.set(path, xml);
  }
  return { mainXml: nextMain, externalModels: nextExternal };
}

interface PreparedOutput {
  entries: Record<string, Uint8Array>;
  report: ConversionReport;
  outputName: string;
}

function prepareU1Project(input: BuildInput): PreparedOutput {
  const { project, options, baseConfig, materialConfigs } = input;
  const locale = input.locale ?? 'de';
  const t = translator(locale);
  const mixedTargets = options.mixedTargets ?? [];
  const headCount = Math.max(1, Math.min(32, options.heads.length || 4));
  const heads = Array.from({ length: headCount }, (_, i) => {
    const head = options.heads[i];
    return {
      color: normalizeHex(head?.color) ?? FALLBACK_COLOR,
      material: head?.material ?? 'PLA',
    } as TargetHead;
  });
  const maxTarget = headCount - 1 + mixedTargets.length;
  const mapping = normalizeMappingForFilaments(options.mapping, project.filaments.length, Math.max(0, maxTarget));

  // Every mixed palette slot actually referenced by a source colour becomes a
  // virtual filament after the physical heads, in a stable order.
  const usedMixedIndices = Array.from(new Set(mapping.filter((target) => target >= headCount))).sort((a, b) => a - b);
  const virtuals: VirtualFilament[] = usedMixedIndices
    .filter((target) => mixedTargets[target - headCount])
    .map((target, offset) => ({
      paletteIndex: target,
      filamentNumber: headCount + 1 + offset,
      target: mixedTargets[target - headCount],
    }));
  const virtualByPalette = new Map<number, number>(virtuals.map((virtual) => [virtual.paletteIndex, virtual.filamentNumber]));
  const unassignedUsed: number[] = [];
  const mapping1 = mapping.map((target, sourceIndex) => {
    if (target < 0) {
      if (project.filaments[sourceIndex]?.used) unassignedUsed.push(project.filaments[sourceIndex].id);
      return 1;
    }
    if (target < headCount) return target + 1;
    return virtualByPalette.get(target) ?? 1;
  });

  const warnings: string[] = [...project.warnings];
  if (unassignedUsed.length) {
    warnings.push(t('lib.build.unassignedFallback', { sources: unassignedUsed.map((id) => `F${id}`).join(', ') }));
  }
  let invalidPaintCount = 0;
  let mainXml = project.mainModelText;
  let modelOutputs = new Map<string, string>();
  const mainOutputPath = '3D/3dmodel.model';

  for (const file of project.modelFiles) {
    const sourceXml = project.modelTexts[file] ?? (file === project.mainPath ? project.mainModelText : undefined);
    if (!sourceXml) continue;
    const result = remapPaintAttributes(sourceXml, mapping1);
    invalidPaintCount += result.invalid;
    const withRefs = normalizeModelReferences(result.xml);
    if (file === project.mainPath) {
      mainXml = withRefs;
    } else {
      const targetPath = canonical3dPath(file);
      if (targetPath) modelOutputs.set(targetPath, withRefs);
    }
  }
  const plateFilter = filterPlates(mainXml, project.modelSettingsText, project.plates, options.plateIds);
  const shifts = input.plateShifts ?? new Map<number, [number, number]>();
  const pruned = pruneUnusedModelGeometry(
    applyBuildShifts(plateFilter.mainXml, shifts),
    modelOutputs,
  );
  modelOutputs = pruned.externalModels;
  mainXml = setApplicationMetadata(pruned.mainXml, Boolean(options.stripCreatorMetadata));

  let settingsXml = remapExtruderMetadata(applyAssembleShifts(plateFilter.settingsXml, shifts), mapping1);
  const keptIds = plateFilter.keptOriginalIds;
  const keptOutputIds = keptIds.map((id) => plateFilter.idMap.get(id) ?? id);
  const outputThumbnails: Record<number, { light: Uint8Array; dark?: Uint8Array }> = {};
  if (options.thumbnails) {
    for (const originalId of keptIds) {
      const thumb = options.thumbnails[originalId];
      const outputId = plateFilter.idMap.get(originalId) ?? originalId;
      if (thumb) outputThumbnails[outputId] = thumb;
    }
  }
  const hasOutputThumbnails = Object.keys(outputThumbnails).length > 0;
  // A creator's "by object" sequence brings the source printer's toolhead clearance with it.
  // The U1 profile prints by layer; leaving the stale plate flag makes Orca reject tight plates.
  settingsXml = settingsXml.replace(/[ \t]*<metadata\s+key="print_sequence"\s+value="[^"]*"\s*\/>\r?\n?/g, '');
  // Per-object process overrides from the source project would keep settings
  // (supports, seam position, ...) active and make Orca open the "Objects"
  // process view instead of the global settings.
  settingsXml = settingsXml.replace(
    /[ \t]*<metadata\s+key="(?:enable_support|support_type|seam_position)"\s+value="[^"]*"\s*\/>\r?\n?/g,
    '',
  );
  settingsXml = updatePlateThumbnails(settingsXml, keptOutputIds, hasOutputThumbnails ? outputThumbnails : undefined);

  // Replace the project settings with a clean upstream OrcaSlicer U1 project.
  const config = buildProjectConfig(baseConfig, heads, virtuals, materialConfigs);
  if (options.preservePrinterProfile) {
    // Reference the user's own OrcaSlicer printer profile instead of the
    // stock Snapmaker U1 profile bundled in the base config. Without a name,
    // drop the reference so Orca creates a project-local preset.
    const profileName = options.printerProfileName?.trim();
    if (profileName) config.printer_settings_id = profileName;
    else delete config.printer_settings_id;
  }

  // Source projects without model settings need a minimal set.
  if (!project.modelSettingsText.trim() || settingsXml === '<config></config>') {
    settingsXml = minimalModelSettings(project, mapping1, locale);
  }

  const usedHeadSet = new Set<number>();
  mapping.forEach((target, sourceIndex) => {
    if (!project.filaments[sourceIndex]?.used || target < 0) return;
    if (target < headCount) {
      usedHeadSet.add(target);
      return;
    }
    const virtual = virtuals.find((entry) => entry.paletteIndex === target);
    if (virtual) {
      for (const component of virtual.target.components) {
        if (component.head >= 0 && component.head < headCount && component.ratio > 0) usedHeadSet.add(component.head);
      }
    }
  });
  const usedHeads = [...usedHeadSet].sort((a, b) => a - b);
  const mergedSources: ConversionReport['mergedSources'] = [];
  for (const head of usedHeads) {
    const sources = project.filaments.filter((f) => f.used && mapping[f.index] === head).map((f) => f.id);
    if (sources.length > 1) mergedSources.push({ head, sourceIds: sources });
  }
  const mixedFilaments: ConversionReport['mixedFilaments'] = virtuals.map((virtual) => ({
    color: normalizeHex(virtual.target.color) ?? FALLBACK_COLOR,
    material: virtual.target.material,
    components: virtual.target.components,
    sourceIds: project.filaments.filter((f) => f.used && mapping[f.index] === virtual.paletteIndex).map((f) => f.id),
  }));

  const outEntries: Record<string, Uint8Array> = {};
  outEntries['[Content_Types].xml'] = strToU8(buildContentTypes());
  const thumbIds = hasOutputThumbnails ? keptOutputIds.filter((id) => outputThumbnails[id]) : [];
  outEntries['_rels/.rels'] = strToU8(buildRootRels(thumbIds));
  outEntries[mainOutputPath] = strToU8(mainXml);
  for (const [path, xml] of modelOutputs) {
    if (path === mainOutputPath) continue;
    outEntries[path] = strToU8(xml);
  }
  // Keep non-model files in 3D/ (for example _rels/3dmodel.model.rels and textures).
  for (const [path, data] of Object.entries(project.entries)) {
    if (!path.toLowerCase().startsWith('3d/')) continue;
    if (path.toLowerCase().endsWith('.model')) continue;
    if (path.endsWith('/') || data.byteLength === 0) continue;
    const target = canonical3dPath(path);
    if (!target || target === mainOutputPath) continue;
    if (target.toLowerCase().endsWith('.rels')) {
      const relsXml = decodeXml(data).replace(/(Target\s*=\s*["'])(?:\.\.\/)?3d\//gi, '$1/3D/');
      outEntries[target] = strToU8(relsXml);
    } else {
      outEntries[target] = data;
    }
  }
  outEntries['Metadata/project_settings.config'] = strToU8(JSON.stringify(config, null, 2));
  outEntries['Metadata/model_settings.config'] = strToU8(settingsXml);
  if (options.thumbnails) {
    for (const id of keptOutputIds) {
      const thumb = outputThumbnails[id];
      if (!thumb) continue;
      outEntries[`Metadata/plate_${id}.png`] = thumb.light;
      outEntries[`Metadata/plate_${id}_no_light.png`] = thumb.dark ?? thumb.light;
    }
  }

  const stem = project.fileName.replace(/\.3mf$/i, '');
  const outputName = `${stem}_U1.3mf`;
  const colorCount = Array.isArray(config.filament_colour) ? config.filament_colour.length : 0;
  if (colorCount !== headCount + virtuals.length) warnings.push(t('lib.build.headCount'));
  const approxSize = Object.values(outEntries).reduce((sum, data) => sum + data.byteLength, 0);
  return {
    entries: outEntries,
    outputName,
    report: {
      fileName: project.fileName,
      size: approxSize,
      usedHeads,
      mergedSources,
      mixedFilaments,
      warnings,
      plateIds: keptIds,
      invalidPaintCount,
      outputName,
    },
  };
}

export function buildU1ProjectAsync(input: BuildInput): Promise<{ output: Uint8Array; report: ConversionReport }> {
  const prepared = prepareU1Project(input);
  return new Promise((resolve, reject) => {
    zip(prepared.entries, { level: 6 }, (error, zipped) => {
      if (error || !zipped) {
        reject(error instanceof Error ? error : new Error('Could not create 3MF archive'));
        return;
      }
      resolve({
        output: zipped,
        report: { ...prepared.report, size: zipped.byteLength },
      });
    });
  });
}

function minimalModelSettings(project: ParsedProject, mapping1: readonly number[], locale: Locale = 'de'): string {
  const t = translator(locale);
  const objects = project.objects
    .map((object) => {
      const mapped = mapping1[(object.parts[0]?.effectiveExtruder || object.extruder || 1) - 1];
      const extruder = Number.isInteger(mapped) && mapped > 0 ? mapped : 1;
      return `  <object id="${object.id}">\n    <metadata key="extruder" value="${extruder}"/>\n  </object>`;
    })
    .join('\n');
  const maxPlate = project.plates.reduce((max, plate) => Math.max(max, plate.id), 1);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<config>\n${objects}\n  <plate>\n    <metadata key="plater_id" value="${maxPlate}"/>\n    <metadata key="plater_name" value="${t('lib.defaultPlateName')}"/>\n  </plate>\n</config>`;
}

const MATERIAL_BASE_MATERIALS: readonly TargetMaterial[] = ['PLA', 'PETG', 'ABS', 'TPU'];
const baseConfigCache = new Map<string, Promise<Record<string, unknown>>>();

function loadBaseMaterialConfig(
  material: TargetMaterial,
  fetchImpl: typeof fetch,
  baseUrl: string,
  locale: Locale,
): Promise<Record<string, unknown>> {
  const fileMaterial = MATERIAL_BASE_MATERIALS.includes(material) ? material : 'PLA';
  const url = new URL(`u1-configs/${fileMaterial}-${fileMaterial}-${fileMaterial}-${fileMaterial}.json`, baseUrl).toString();
  const cached = baseConfigCache.get(url);
  if (cached) return cached;
  const promise = (async () => {
    const response = await fetchImpl(url);
    if (!response.ok) {
      throw new Error(translator(locale)('lib.profile.loadFailed', { key: `${material}-${material}-${material}-${material}` }));
    }
    return (await response.json()) as Record<string, unknown>;
  })();
  baseConfigCache.set(url, promise);
  promise.catch(() => {
    if (baseConfigCache.get(url) === promise) baseConfigCache.delete(url);
  });
  return promise;
}

export interface MaterialConfigBundle {
  /** Composed project profile for the first four physical heads. */
  baseConfig: Record<string, unknown>;
  /** Homogeneous base profile per material, for heads 5+ and their donors. */
  materialConfigs: Record<string, Record<string, unknown>>;
}

/**
 * Loads the U1 project profiles for every material used by the printheads.
 * Only the four homogeneous base profiles are shipped; mixed combinations are
 * composed in memory exactly as OrcaSlicer stores per-filament arrays.
 */
export async function loadMaterialConfig(
  heads: readonly TargetHead[],
  fetchImpl: typeof fetch = fetch,
  baseUrl: string = typeof document !== 'undefined' ? document.baseURI : 'http://localhost/',
  locale: Locale = 'de',
): Promise<MaterialConfigBundle> {
  const allMaterials: TargetMaterial[] = heads.length
    ? heads.map((head) => head.material ?? 'PLA')
    : ['PLA', 'PLA', 'PLA', 'PLA'];
  const unique = [...new Set(allMaterials)];
  const loaded = await Promise.all(
    unique.map(async (material) => [material, await loadBaseMaterialConfig(material, fetchImpl, baseUrl, locale)] as const),
  );
  const materialConfigs: Record<string, Record<string, unknown>> = {};
  for (const [material, config] of loaded) materialConfigs[material] = config;

  const materials = allMaterials.slice(0, 4);
  while (materials.length < 4) materials.push('PLA');
  const byMaterial = materialConfigs;
  const base = byMaterial[materials[0]] ?? materialConfigs.PLA;
  const composed: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(base)) {
    if (!Array.isArray(value)) {
      composed[key] = value;
      continue;
    }
    if (value.length === 4) {
      composed[key] = materials.map((material, index) => {
        const other = byMaterial[material]?.[key];
        return Array.isArray(other) ? other[index] : value[index];
      });
    } else if (value.length === 8) {
      composed[key] = materials.flatMap((material, index) => {
        const other = byMaterial[material]?.[key];
        return Array.isArray(other)
          ? [other[index * 2], other[index * 2 + 1]]
          : [value[index * 2], value[index * 2 + 1]];
      });
    } else {
      composed[key] = value;
    }
  }
  return { baseConfig: composed, materialConfigs };
}

/** Helper used by tests and the UI before fetching profiles. */
export function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot >= 0 ? name.slice(dot + 1).toLowerCase() : '';
}

export function byteSizeLabel(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10240 ? 1 : 0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
