import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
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

export const U1_BED = { width: 270, depth: 270, height: 270.05, centerX: 135.5, centerY: 136 };
export const ORCA_TARGET = '2.5.5';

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
  entries: Record<string, Uint8Array>;
  mainPath: string;
  modelFiles: string[];
  projectSettings: Record<string, unknown> | null;
  projectSettingsText: string | null;
  modelSettingsText: string;
  mainModelText: string;
  filaments: SourceFilament[];
  plates: PlateInfo[];
  objects: SourceObject[];
  sourcePrinter: string;
  sourceSlicer: string;
  title: string;
  warnings: string[];
  invalidPaintCount: number;
  totalTriangles: number;
  hasProjectSettings: boolean;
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
  /** Source index -> target: 0..3 physical heads, 4+ index into mixedTargets, -1 unassigned. */
  mapping: number[];
  heads: TargetHead[];
  /** Mixed filament palette referenced by mapping values >= 4. */
  mixedTargets?: MixedTarget[];
  /** Keep a user-defined OrcaSlicer printer profile instead of the bundled stock profile. */
  preservePrinterProfile?: boolean;
  /** Exact OrcaSlicer printer profile name to embed (empty = remove reference). */
  printerProfileName?: string;
  thumbnails?: Record<number, { light: Uint8Array; dark?: Uint8Array }>;
  /** Original plate ids to export. Omit or leave empty to export every plate. */
  plateIds?: number[];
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
  code: 'not_zip' | 'no_model' | 'no_settings' | 'bad_settings';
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

function parseAttrs(tag: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  for (const match of tag.matchAll(re)) {
    attrs[match[1]] = match[2] ?? match[3] ?? '';
  }
  return attrs;
}

function decodeEntities(value: string): string {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, n: string) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(parseInt(n, 10)))
    .replace(/&amp;/g, '&');
}

function metadataMap(xml: string): Record<string, string> {
  const map: Record<string, string> = {};
  const re = /<metadata\b([^>]*?)(?:\/>|>([\s\S]*?)<\/metadata>)/g;
  for (const match of xml.matchAll(re)) {
    const attrs = parseAttrs(match[1]);
    const key = attrs.key;
    if (!key) continue;
    let value = attrs.value;
    if (value === undefined && match[2] !== undefined) {
      const inner = match[2].match(/<metadata_value\b[^>]*>([\s\S]*?)<\/metadata_value>/);
      value = inner ? decodeEntities(inner[1]) : '';
    }
    map[key] = value ?? '';
  }
  return map;
}

function parseObjects(settingsXml: string): SourceObject[] {
  const objects: SourceObject[] = [];
  const objectRe = /<object\b([^>]*)>([\s\S]*?)<\/object>/g;
  for (const match of settingsXml.matchAll(objectRe)) {
    const attrs = parseAttrs(match[1]);
    const id = Number(attrs.id);
    if (!Number.isFinite(id)) continue;
    const body = match[2];
    const parts: SourcePart[] = [];
    const partRe = /<part\b([^>]*)>([\s\S]*?)<\/part>/g;
    let bodyWithoutParts = body;
    for (const partMatch of body.matchAll(partRe)) {
      const partAttrs = parseAttrs(partMatch[1]);
      const partId = Number(partAttrs.id);
      if (!Number.isFinite(partId)) continue;
      const meta = metadataMap(partMatch[2]);
      const extruder = Math.max(0, Math.floor(Number(meta.extruder ?? 0) || 0));
      parts.push({
        id: partId,
        name: meta.name ?? '',
        extruder,
        effectiveExtruder: extruder,
        subtype: partAttrs.subtype ?? 'normal_part',
      });
    }
    bodyWithoutParts = bodyWithoutParts.replace(partRe, '');
    const topMeta = metadataMap(bodyWithoutParts);
    const objectExtruder = Math.max(0, Math.floor(Number(topMeta.extruder ?? 0) || 0));
    for (const part of parts) {
      if (!part.extruder) part.effectiveExtruder = objectExtruder;
    }
    objects.push({
      id,
      name: topMeta.name ?? '',
      extruder: objectExtruder,
      parts,
    });
  }
  return objects;
}

function parsePlates(settingsXml: string, locale: Locale = 'de'): PlateInfo[] {
  const plates: PlateInfo[] = [];
  const t = translator(locale);
  const plateRe = /<plate\b[^>]*>([\s\S]*?)<\/plate>/g;
  let order = 0;
  for (const match of settingsXml.matchAll(plateRe)) {
    const body = match[1];
    const meta = metadataMap(body.replace(/<model_instance\b[\s\S]*?<\/model_instance>/g, ''));
    const id = Number(meta.plater_id ?? ++order);
    const instances: PlateInstance[] = [];
    const instanceRe = /<model_instance\b[^>]*>([\s\S]*?)<\/model_instance>/g;
    for (const instanceMatch of body.matchAll(instanceRe)) {
      const im = metadataMap(instanceMatch[1]);
      const objectId = Number(im.object_id);
      if (!Number.isFinite(objectId)) continue;
      instances.push({ objectId, instanceId: Number(im.instance_id ?? 0) || 0 });
    }
    plates.push({
      id: Number.isFinite(id) ? id : ++order,
      name: meta.plater_name || t('lib.plateFallback', { id }),
      instances,
      objectIds: instances.map((inst) => inst.objectId),
    });
  }
  return plates;
}

function documentMetadata(mainXml: string): Record<string, string> {
  const head = mainXml.slice(0, mainXml.indexOf('<resources'));
  return metadataMap(head);
}

function countPaintInXml(
  xml: string,
  painted: Map<number, { triangles: number; leaves: number }>,
): { triangles: number; invalid: number } {
  let triangles = 0;
  let invalid = 0;
  const tagRe = /<triangle\b([^>]*)>/g;
  for (const match of xml.matchAll(tagRe)) {
    triangles++;
    const attrs = parseAttrs(match[1]);
    const code = attrs.paint_color ?? attrs['slic3rpe:mmu_segmentation'];
    if (!code) continue;
    const scan = scanPaintCode(code);
    if (!scan.valid) {
      invalid++;
      continue;
    }
    for (const [fil, count] of scan.counts) {
      if (fil <= 0) continue;
      const entry = painted.get(fil) ?? { triangles: 0, leaves: 0 };
      entry.triangles++;
      entry.leaves += count;
      painted.set(fil, entry);
    }
  }
  return { triangles, invalid };
}

/**
 * Reads a Bambu Studio / OrcaSlicer style project 3MF without converting it.
 * Geometry stays untouched; this gathers everything the UI needs.
 */
export function parseProject(bytes: Uint8Array, fileName: string, locale: Locale = 'de'): ParsedProject {
  const t = translator(locale);
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(bytes);
  } catch {
    throw new ThreeMfError('not_zip', t('lib.parse.notZip'));
  }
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

  const objects = parseObjects(modelSettingsText);
  const plates = parsePlates(modelSettingsText, locale);
  const docMeta = documentMetadata(mainModelText);

  // Paint usage and triangle counts across the root model and all part files.
  const painted = new Map<number, { triangles: number; leaves: number }>();
  let totalTriangles = 0;
  let invalidPaintCount = 0;
  for (const file of modelFiles) {
    const entry = entries[file];
    if (!entry) continue;
    // 3D/3dmodel.model is included in modelFiles; decode everything once.
    const xml = file === mainPath ? mainModelText : decodeXml(entry);
    const res = countPaintInXml(xml, painted);
    // External part files referenced through components do not duplicate main resources,
    // so summing all of them matches the project's triangle count.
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

  const colors = asArray(projectSettings?.filament_colour);
  const types = asArray(projectSettings?.filament_type);
  const names = asArray(projectSettings?.filament_settings_id);
  const vendors = asArray(projectSettings?.filament_vendor);
  const declared = Math.max(colors.length, maxReferenced, 1);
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
    entries,
    mainPath,
    modelFiles,
    projectSettings,
    projectSettingsText,
    modelSettingsText,
    mainModelText,
    filaments,
    plates,
    objects,
    sourcePrinter: asString(projectSettings?.printer_model) || 'Bambu Studio / OrcaSlicer',
    sourceSlicer: docMeta.Application || asString(projectSettings?.printer_settings_id) || '',
    title: docMeta.Title || '',
    warnings,
    invalidPaintCount,
    totalTriangles,
    hasProjectSettings: Boolean(projectEntry),
  };
}

/** Inactive source slots are represented by -1. */
export const UNASSIGNED = -1;

/** Neutral placeholders for genuinely empty U1 heads (never used by geometry). */
export const EMPTY_HEAD_COLORS = ['#8D8982', '#8D8982', '#8D8982', '#8D8982'] as const;

/**
 * Suggests a 4-head assignment for the four most used colours first; extras
 * go to the nearest colour. Source slots the model never uses stay unassigned
 * (-1), so an unused fourth palette slot does not occupy the fourth U1 head.
 */
export function defaultMapping(filaments: readonly SourceFilament[]): { mapping: number[]; heads: TargetHead[] } {
  const usedIndices = filaments.filter((filament) => filament.used).map((filament) => filament.index);
  // A palette with no detected usage at all still needs one usable colour.
  const activeIndices = usedIndices.length ? usedIndices : filaments.length ? [filaments[0].index] : [];
  const order = activeIndices.sort((a, b) => {
    const fa = filaments[a];
    const fb = filaments[b];
    return (
      fb.usage.paintedTriangles + fb.usage.objectRefs - (fa.usage.paintedTriangles + fa.usage.objectRefs) || a - b
    );
  });
  const mapping = new Array<number>(filaments.length).fill(UNASSIGNED);
  const headColors: (string | null)[] = [null, null, null, null];
  const headMaterial: (TargetMaterial | null)[] = [null, null, null, null];
  let assigned = 0;
  for (const index of order) {
    const filament = filaments[index];
    let target = -1;
    if (assigned < 4) {
      target = assigned++;
      headColors[target] = filament.color;
      headMaterial[target] = filament.material;
    } else {
      const palette = headColors.slice(0, 4).map((c) => c ?? FALLBACK_COLOR);
      target = palette.reduce(
        (best, _, i) =>
          colorGap(filament.color, palette[i]) < colorGap(filament.color, palette[best]) ? i : best,
        0,
      );
    }
    mapping[index] = target;
  }
  const heads: TargetHead[] = [0, 1, 2, 3].map((i) => ({
    color: headColors[i] ?? EMPTY_HEAD_COLORS[i],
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
  const occupied = new Set(mapping.filter((target, index) => index !== sourceIndex && target >= 0 && target < 4));
  if (occupied.size < 4) {
    for (let head = 0; head < 4; head++) if (!occupied.has(head)) return head;
  }
  const candidates = [0, 1, 2, 3].map((head) => headColors[head] ?? FALLBACK_COLOR);
  return nearestIndex(sourceColor, candidates);
}

function escapeXmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function remapExtruderMetadata(xml: string, mapping1: readonly number[]): string {
  return xml.replace(/<metadata\b([^>]*?)(\/>|>([\s\S]*?)<\/metadata>)/g, (whole, attrText: string) => {
    const attrs = parseAttrs(attrText);
    const key = attrs.key ?? '';
    if (!(key === 'extruder' || key.endsWith('_extruder'))) return whole;
    const value = Number(attrs.value);
    if (!Number.isInteger(value) || value <= 0) return whole;
    const target = mapping1[value - 1] ?? 0;
    if (!target) return whole;
    return whole.replace(/(\bvalue\s*=\s*)(["'])([^"']*)\2/, `$1"${target}"`);
  });
}

function remapPaintAttributes(xml: string, mapping1: readonly number[]): { xml: string; invalid: number } {
  let invalid = 0;
  // Only triangle tags carry paint_color; matching the whole tag keeps every other byte intact.
  const re = /<triangle\b[^>]*>/g;
  const rewritten = xml.replace(re, (tag) => {
    return tag.replace(
      /(\b(?:paint_color|slic3rpe:mmu_segmentation)\s*=\s*)(["'])([^"']*)\2/g,
      (whole, prefix: string, quote: string, code: string) => {
        if (!code) return whole;
        const mapped = remapPaintCode(code, mapping1);
        if (mapped === null) {
          invalid++;
          return whole;
        }
        return `${prefix}${quote}${mapped}${quote}`;
      },
    );
  });
  return { xml: rewritten, invalid };
}

function setApplicationMetadata(xml: string): string {
  let out = xml;
  const appRe = /<metadata\s+name="Application">[\s\S]*?<\/metadata>/;
  if (appRe.test(out)) out = out.replace(appRe, '<metadata name="Application">OrcaSlicer-2.5.5</metadata>');
  else out = out.replace(/(<model\b[^>]*>)/, '$1\n <metadata name="Application">OrcaSlicer-2.5.5</metadata>');
  if (/<metadata\s+name="OrcaSlicer">/.test(out)) {
    out = out.replace(/<metadata\s+name="OrcaSlicer">[\s\S]*?<\/metadata>/, '<metadata name="OrcaSlicer">2.5.5</metadata>');
  } else {
    out = out.replace(/(<metadata\s+name="Application">[\s\S]*?<\/metadata>)/, '$1\n <metadata name="OrcaSlicer">2.5.5</metadata>');
  }
  return out;
}

interface BuildItem {
  objectId: number;
  transform: number[] | null;
}

function readBuildItems(mainXml: string): BuildItem[] {
  const items: BuildItem[] = [];
  const buildStart = mainXml.indexOf('<build');
  if (buildStart < 0) return items;
  const buildXml = mainXml.slice(buildStart);
  const re = /<item\b([^>]*?)(?:\/>|>)/g;
  for (const match of buildXml.matchAll(re)) {
    const attrs = parseAttrs(match[1]);
    const objectId = Number(attrs.objectid);
    if (!Number.isFinite(objectId)) continue;
    const transform = attrs.transform ? attrs.transform.trim().split(/\s+/).map(Number) : null;
    items.push({ objectId, transform: transform && transform.length === 12 ? transform : null });
  }
  return items;
}

function plateBlocks(settingsXml: string): { id: number; raw: string; start: number; end: number }[] {
  const blocks: { id: number; raw: string; start: number; end: number }[] = [];
  const re = /<plate\b[^>]*>[\s\S]*?<\/plate>/g;
  for (const match of settingsXml.matchAll(re)) {
    const idMatch = match[0].match(/<metadata\s+key="plater_id"\s+value="(\d+)"/);
    if (!idMatch) continue;
    blocks.push({ id: Number(idMatch[1]), raw: match[0], start: match.index ?? 0, end: (match.index ?? 0) + match[0].length });
  }
  return blocks;
}

function updatePlateThumbnails(
  settingsXml: string,
  plateIds: readonly number[],
  thumbnails: ConversionOptions['thumbnails'],
): string {
  if (!thumbnails) return settingsXml;
  let result = settingsXml;
  for (const block of plateBlocks(settingsXml).sort((a, b) => b.start - a.start)) {
    if (!plateIds.includes(block.id)) continue;
    const thumb = thumbnails[block.id];
    if (!thumb) continue;
    let raw = block.raw;
    const lightPath = `Metadata/plate_${block.id}.png`;
    const darkPath = `Metadata/plate_${block.id}_no_light.png`;
    const setKey = (xml: string, key: string, value: string): string => {
      const re = new RegExp(`(<metadata\\s+key="${key}"\\s+value=")[^"]*("\\s*/>)`, 'g');
      if (re.test(xml)) return xml.replace(re, `$1${escapeXmlAttr(value)}$2`);
      return xml.replace(/<\/plate>/, `  <metadata key="${key}" value="${escapeXmlAttr(value)}"/>\n  </plate>`);
    };
    raw = setKey(raw, 'thumbnail_file', lightPath);
    raw = setKey(raw, 'thumbnail_no_light_file', darkPath);
    raw = raw.replace(/\s*<metadata\s+key="(?:top_file|pick_file)"\s+value="[^"]*"\s*\/>/g, '');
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
    const objectIdOf = (tag: string, attribute: string): number => Number(parseAttrs(tag)[attribute]);
    nextSettings = nextSettings.replace(/<assemble_item\b[^>]*?\/>\r?\n?/g, (tag) =>
      removedObjectIds.has(objectIdOf(tag, 'object_id')) ? '' : tag,
    );
    nextSettings = nextSettings.replace(/[ \t]*<object\b([^>]*)>[\s\S]*?<\/object>\r?\n?/g, (whole, attrs: string) => {
      return removedObjectIds.has(Number(parseAttrs(attrs).id)) ? '' : whole;
    });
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
  bytes: Uint8Array;
  project: ParsedProject;
  options: ConversionOptions;
  baseConfig: Record<string, unknown>;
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
  'printable_area',
]);

/**
 * Process arrays that OrcaSlicer stores per filament (two entries per filament
 * for the two nozzle flow variants), even though their names do not start with
 * "filament_". Matches the layout of a mixed-filament project saved by Orca.
 */
const PER_FILAMENT_PROCESS_ARRAYS = new Set([
  'activate_air_filtration',
  'activate_air_filtration_during_print',
  'activate_air_filtration_on_completion',
  'adaptive_pressure_advance',
  'adaptive_pressure_advance_bridges',
  'adaptive_pressure_advance_model',
  'adaptive_pressure_advance_overhangs',
  'additional_cooling_fan_speed',
  'additional_fan_full_speed_layer',
  'chamber_minimal_temperature',
  'chamber_temperature',
  'close_additional_fan_first_x_layers',
  'close_fan_the_first_x_layers',
  'complete_print_exhaust_fan_speed',
  'cool_plate_temp',
  'cool_plate_temp_initial_layer',
  'default_filament_colour',
  'dont_slow_down_outer_wall',
  'during_print_exhaust_fan_speed',
  'enable_overhang_bridge_fan',
  'enable_pressure_advance',
  'eng_plate_temp',
  'eng_plate_temp_initial_layer',
  'fan_cooling_layer_time',
  'fan_max_speed',
  'fan_min_speed',
  'first_x_layer_fan_speed',
  'flush_volumes_vector',
  'full_fan_speed_layer',
  'hot_plate_temp',
  'hot_plate_temp_initial_layer',
  'idle_temperature',
  'initial_layer_fan_speed',
  'internal_bridge_fan_speed',
  'ironing_fan_speed',
  'long_retractions_when_ec',
  'nozzle_temperature',
  'nozzle_temperature_initial_layer',
  'nozzle_temperature_range_high',
  'nozzle_temperature_range_low',
  'overhang_fan_speed',
  'overhang_fan_threshold',
  'pellet_flow_coefficient',
  'pressure_advance',
  'reduce_fan_stop_start_freq',
  'required_nozzle_HRC',
  'retraction_distances_when_ec',
  'slow_down_for_layer_cooling',
  'slow_down_layer_time',
  'slow_down_min_speed',
  'supertack_plate_temp',
  'supertack_plate_temp_initial_layer',
  'support_material_interface_fan_speed',
  'temperature_vitrification',
  'textured_cool_plate_temp',
  'textured_cool_plate_temp_initial_layer',
  'textured_plate_temp',
  'textured_plate_temp_initial_layer',
  'volumetric_speed_coefficients',
]);

interface VirtualFilament {
  paletteIndex: number;
  filamentNumber: number;
  target: MixedTarget;
}

function isStringArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

function buildProjectConfig(
  baseConfig: Record<string, unknown>,
  heads: readonly TargetHead[],
  virtuals: readonly VirtualFilament[],
): Record<string, unknown> {
  const config: Record<string, unknown> = { ...baseConfig };
  // Always enable mixed-colour sublayers explicitly in exported projects.
  config.enable_mixed_color_sublayer = '1';
  if (!virtuals.length) {
    config.filament_colour = heads.map((head) => head.color);
    config.filament_type = heads.map((head) => head.material);
    return config;
  }

  const totalCount = 4 + virtuals.length;
  for (const [key, value] of Object.entries(baseConfig)) {
    if (!isStringArray(value)) continue;
    if (key === 'filament_map' || key === 'filament_nozzle_map' || key === 'filament_volume_map') {
      if (value.length === 1) {
        if (key === 'filament_nozzle_map') {
          config[key] = [value[0] ?? '1', ...new Array(totalCount - 1).fill('0')];
        } else {
          config[key] = new Array(totalCount).fill(value[0] ?? (key === 'filament_volume_map' ? '0' : '1'));
        }
      }
      continue;
    }

    if (value.length === 4) {
      if (EXTRUDER_ONLY_ARRAYS.has(key)) continue;
      const next = [...value];
      for (const virtual of virtuals) {
        const head = Math.max(0, Math.min(3, virtual.target.components[0]?.head ?? 0));
        next.push(value[head]);
      }
      config[key] = next;
      continue;
    }

    if (value.length === 6) {
      // Profile bookkeeping arrays store one entry per filament plus two
      // trailing entries. With 4 filaments they have length 6; adding N
      // virtual filaments therefore requires N more entries.
      const next = [...value];
      for (const _virtual of virtuals) next.push(value[value.length - 1] ?? '');
      config[key] = next;
      continue;
    }

    if (value.length === 8 && (key.startsWith('filament_') || PER_FILAMENT_PROCESS_ARRAYS.has(key))) {
      const next = [...value];
      for (const virtual of virtuals) {
        const head = Math.max(0, Math.min(3, virtual.target.components[0]?.head ?? 0));
        next.push(value[head * 2], value[head * 2 + 1]);
      }
      config[key] = next;
    }
  }

  config.filament_colour = [
    ...heads.map((head) => normalizeHex(head.color) ?? FALLBACK_COLOR),
    ...virtuals.map((virtual) => normalizeHex(virtual.target.color) ?? FALLBACK_COLOR),
  ];
  config.filament_type = [...heads.map((head) => head.material), ...virtuals.map((virtual) => virtual.target.material)];
  config.filament_is_mixed = Array.from({ length: totalCount }, (_, index) => (index >= 4 ? '1' : '0'));
  config.filament_mixed_components = Array.from({ length: totalCount }, (_, index) => {
    if (index < 4) return '';
    const target = virtuals[index - 4]?.target;
    return target ? target.components.map((component) => component.head + 1).join(',') : '';
  });
  config.filament_mixed_sublayer_ratios = Array.from({ length: totalCount }, (_, index) => {
    if (index < 4) return '';
    const target = virtuals[index - 4]?.target;
    return target ? target.components.map((component) => component.ratio.toFixed(4)).join(',') : '';
  });
  // OrcaSlicer identifies every filament/variant slot by this 1-based index;
  // duplicate entries left over from copying a component crash project loading.
  if (Array.isArray(baseConfig.filament_self_index)) {
    config.filament_self_index = Array.from({ length: totalCount * 2 }, (_, index) => String(Math.floor(index / 2) + 1));
  }
  return config;
}

export function buildU1Project(input: BuildInput): { output: Uint8Array; report: ConversionReport } {
  const { project, options, baseConfig } = input;
  const locale = input.locale ?? 'de';
  const t = translator(locale);
  const mixedTargets = options.mixedTargets ?? [];
  const mapping = normalizeMappingForFilaments(options.mapping, project.filaments.length, 3 + mixedTargets.length);
  const heads = [0, 1, 2, 3].map((i) => {
    const head = options.heads[i];
    return {
      color: normalizeHex(head?.color) ?? FALLBACK_COLOR,
      material: head?.material ?? 'PLA',
    } as TargetHead;
  });

  // Every mixed palette slot actually referenced by a source colour becomes a
  // virtual filament after the four physical heads, in a stable order.
  const usedMixedIndices = Array.from(new Set(mapping.filter((target) => target >= 4))).sort((a, b) => a - b);
  const virtuals: VirtualFilament[] = usedMixedIndices
    // Mapping values >= 4 are palette indices with the four physical heads
    // added as an offset (target = 4 + palette index).
    .filter((target) => mixedTargets[target - 4])
    .map((target, offset) => ({
      paletteIndex: target,
      filamentNumber: 5 + offset,
      target: mixedTargets[target - 4],
    }));
  const virtualByPalette = new Map<number, number>(virtuals.map((virtual) => [virtual.paletteIndex, virtual.filamentNumber]));
  // 0 tells the remappers to leave that source reference untouched (an inactive slot).
  const mapping1 = mapping.map((target) => {
    if (target < 0) return 0;
    if (target < 4) return target + 1;
    return virtualByPalette.get(target) ?? 0;
  });

  const warnings: string[] = [...project.warnings];
  let invalidPaintCount = 0;
  let mainXml = project.mainModelText;
  const modelOutputs = new Map<string, Uint8Array>();

  for (const file of project.modelFiles) {
    const entry = project.entries[file];
    if (!entry) continue;
    const sourceXml = file === project.mainPath ? project.mainModelText : decodeXml(entry);
    const result = remapPaintAttributes(sourceXml, mapping1);
    invalidPaintCount += result.invalid;
    if (file === project.mainPath) {
      mainXml = result.xml;
    } else {
      modelOutputs.set(file, strToU8(result.xml));
    }
  }
  const plateFilter = filterPlates(mainXml, project.modelSettingsText, project.plates, options.plateIds);
  const shifts = input.plateShifts ?? new Map<number, [number, number]>();
  mainXml = setApplicationMetadata(applyBuildShifts(plateFilter.mainXml, shifts));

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
  const config = buildProjectConfig(baseConfig, heads, virtuals);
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

  const usedHeads = Array.from(
    new Set(mapping.filter((target, i) => target >= 0 && target < 4 && project.filaments[i].used)),
  ).sort((a, b) => a - b);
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
  outEntries[project.mainPath] = strToU8(mainXml);
  for (const [path, data] of modelOutputs) outEntries[path] = data;
  // Keep non-model and non-settings files in 3D/ (for example _rels/3dmodel.model.rels and textures).
  for (const [path, data] of Object.entries(project.entries)) {
    if (!path.startsWith('3D/')) continue;
    if (path.toLowerCase().endsWith('.model')) continue;
    outEntries[path] = data;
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

  const zipped = zipSync(outEntries, { level: 6 });
  const stem = project.fileName.replace(/\.3mf$/i, '');
  const outputName = `${stem}_U1.3mf`;

  // It is possible that Orca ignores some of these arrays, but a count mismatch
  // is a sign the project settings need another look.
  const colorCount = Array.isArray(config.filament_colour) ? config.filament_colour.length : 0;
  if (colorCount !== 4 + virtuals.length) warnings.push(t('lib.build.headCount'));

  return {
    output: zipped,
    report: {
      fileName: project.fileName,
      size: zipped.byteLength,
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

function minimalModelSettings(project: ParsedProject, mapping1: readonly number[], locale: Locale = 'de'): string {
  const t = translator(locale);
  const objects = project.objects
    .map((object) => {
      const extruder = mapping1[(object.parts[0]?.effectiveExtruder || object.extruder || 1) - 1] ?? 1;
      return `  <object id="${object.id}">\n    <metadata key="extruder" value="${extruder}"/>\n  </object>`;
    })
    .join('\n');
  const maxPlate = project.plates.reduce((max, plate) => Math.max(max, plate.id), 1);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<config>\n${objects}\n  <plate>\n    <metadata key="plater_id" value="${maxPlate}"/>\n    <metadata key="plater_name" value="${t('lib.defaultPlateName')}"/>\n  </plate>\n</config>`;
}

export async function loadMaterialConfig(
  heads: readonly TargetHead[],
  fetchImpl: typeof fetch = fetch,
  baseUrl: string = typeof document !== 'undefined' ? document.baseURI : 'http://localhost/',
  locale: Locale = 'de',
): Promise<Record<string, unknown>> {
  const key = heads.map((head) => head.material).join('-');
  const url = new URL(`u1-configs/${key}.json`, baseUrl).toString();
  const response = await fetchImpl(url);
  if (!response.ok) throw new Error(translator(locale)('lib.profile.loadFailed', { key }));
  return (await response.json()) as Record<string, unknown>;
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

export { scanPaintCode };
