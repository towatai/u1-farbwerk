import { FALLBACK_COLOR, hexToRgb } from './colors';
import type { MixedComponent } from './mixing';
import { expandPaintCode, paintedFilaments, type PaintPiece } from './paint';
import type { ParsedProject, SourceObject } from './threeMf';
import { U1_BED } from './threeMf';
import { forEachElement, forEachOpenTag, parseAttrs } from './xml';

/** Affine 3x4 matrix, column-vector convention: x' = R * x + t. */
export type Mat = [number, number, number, number, number, number, number, number, number, number, number, number];

export const IDENTITY: Mat = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];

const MAX_DEPTH = 32;
const MAX_VISITS = 200_000;
const MAX_MESH_VERTICES = 3_000_000;
const MAX_MESH_TRIANGLES = 3_000_000;
const MAX_SCENE_VERTICES = 6_000_000;
const MAX_SCENE_TRIANGLES = 6_000_000;
const MAX_MODEL_ELEMENTS = 250_000;
const LAYER_HEIGHT_MM = 0.2;

export function parseTransform(value: string | undefined | null): Mat {
  if (!value) return [...IDENTITY];
  const v = value.trim().split(/\s+/).map(Number);
  if (v.length !== 12 || v.some((n) => !Number.isFinite(n))) return [...IDENTITY];
  // 3MF stores a row-vector 4x3 matrix. Convert to our column-vector form.
  return [v[0], v[3], v[6], v[9], v[1], v[4], v[7], v[10], v[2], v[5], v[8], v[11]];
}

export function mulMat(a: Mat, b: Mat): Mat {
  const out = new Array<number>(12);
  for (let row = 0; row < 3; row++) {
    const r = row * 4;
    const b0 = b[0], b1 = b[1], b2 = b[2];
    for (let col = 0; col < 3; col++) {
      out[r + col] = a[r] * b[col] + a[r + 1] * b[4 + col] + a[r + 2] * b[8 + col];
    }
    out[r + 3] = a[r] * b[3] + a[r + 1] * b[7] + a[r + 2] * b[11] + a[r + 3];
  }
  return out as Mat;
}

export function applyMat(m: Mat, x: number, y: number, z: number): [number, number, number] {
  return [
    m[0] * x + m[1] * y + m[2] * z + m[3],
    m[4] * x + m[5] * y + m[6] * z + m[7],
    m[8] * x + m[9] * y + m[10] * z + m[11],
  ];
}

export interface RawMesh {
  positions: Float32Array;
  vertexCount: number;
  v1: Uint32Array;
  v2: Uint32Array;
  v3: Uint32Array;
  /** Paint trees by triangle index. Triangles without an entry inherit the part colour. */
  paintCodes: Map<number, string>;
  triangleCount: number;
}

export interface RawComponent {
  objectId: number;
  path: string;
  transform: Mat;
}

export interface RawObject {
  id: number;
  mesh?: RawMesh;
  components?: RawComponent[];
}

export interface RawModelFile {
  path: string;
  objects: Map<number, RawObject>;
}

export interface BuildTransform {
  objectId: number;
  transform: Mat;
}

export interface PlateGeometry {
  plateId: number;
  name: string;
  items: BuildTransform[];
}

export interface ModelScene {
  files: Map<string, RawModelFile>;
  mainPath: string;
  items: BuildTransform[];
  plateIds: number[];
  objectInfo: Map<number, SourceObject>;
  truncated: boolean;
}

class FloatBuilder {
  data = new Float32Array(4096);
  length = 0;
  private ensure(extra: number): void {
    const needed = this.length + extra;
    if (needed <= this.data.length) return;
    let capacity = this.data.length;
    while (capacity < needed) capacity *= 2;
    const next = new Float32Array(capacity);
    next.set(this.data.subarray(0, this.length));
    this.data = next;
  }
  push3(a: number, b: number, c: number): void {
    this.ensure(3);
    this.data[this.length++] = a;
    this.data[this.length++] = b;
    this.data[this.length++] = c;
  }
  finish(): Float32Array {
    return this.data.byteLength === this.length * 4 ? this.data : this.data.slice(0, this.length);
  }
}

class Uint32Builder {
  data = new Uint32Array(4096);
  length = 0;
  private ensure(extra: number): void {
    const needed = this.length + extra;
    if (needed <= this.data.length) return;
    let capacity = this.data.length;
    while (capacity < needed) capacity *= 2;
    const next = new Uint32Array(capacity);
    next.set(this.data.subarray(0, this.length));
    this.data = next;
  }
  push(value: number): void {
    this.ensure(1);
    this.data[this.length++] = value;
  }
  finish(): Uint32Array {
    return this.data.byteLength === this.length * 4 ? this.data : this.data.slice(0, this.length);
  }
}

class Uint16Builder {
  data = new Uint16Array(4096);
  length = 0;
  private ensure(extra: number): void {
    const needed = this.length + extra;
    if (needed <= this.data.length) return;
    let capacity = this.data.length;
    while (capacity < needed) capacity *= 2;
    const next = new Uint16Array(capacity);
    next.set(this.data.subarray(0, this.length));
    this.data = next;
  }
  push(value: number): void {
    this.ensure(1);
    this.data[this.length++] = Math.max(0, Math.min(65535, Math.round(value)));
  }
  finish(): Uint16Array {
    return this.data.byteLength === this.length * 2 ? this.data : this.data.slice(0, this.length);
  }
}

interface SceneBudget {
  triangles: number;
  vertices: number;
  truncated: boolean;
}

function numberAttr(attrs: Record<string, string>, key: string, fallback = 0): number {
  const n = Number(attrs[key]);
  return Number.isFinite(n) ? n : fallback;
}

function parseMesh(meshXml: string, budget: SceneBudget): RawMesh {
  const positions = new FloatBuilder();
  const v1 = new Uint32Builder();
  const v2 = new Uint32Builder();
  const v3 = new Uint32Builder();
  const paintCodes = new Map<number, string>();
  let vertexCount = 0;
  let triangleCount = 0;
  let stopped = false;
  const maxVertices = Math.min(MAX_MESH_VERTICES, Math.max(0, MAX_SCENE_VERTICES - budget.vertices));
  const maxTriangles = Math.min(MAX_MESH_TRIANGLES, Math.max(0, MAX_SCENE_TRIANGLES - budget.triangles));

  forEachOpenTag(
    meshXml,
    'vertex',
    (attrText) => {
      if (vertexCount >= maxVertices) {
        stopped = true;
        budget.truncated = true;
        return false;
      }
      const attrs = parseAttrs(attrText);
      positions.push3(numberAttr(attrs, 'x'), numberAttr(attrs, 'y'), numberAttr(attrs, 'z'));
      vertexCount++;
      return;
    },
    maxVertices + 1,
  );
  if (!stopped) {
    forEachOpenTag(
      meshXml,
      'triangle',
      (attrText) => {
        if (triangleCount >= maxTriangles) {
          stopped = true;
          budget.truncated = true;
          return false;
        }
        const attrs = parseAttrs(attrText);
        v1.push(numberAttr(attrs, 'v1'));
        v2.push(numberAttr(attrs, 'v2'));
        v3.push(numberAttr(attrs, 'v3'));
        const code = attrs.paint_color ?? attrs['slic3rpe:mmu_segmentation'];
        if (code) paintCodes.set(triangleCount, code);
        triangleCount++;
        return;
      },
      maxTriangles + 1,
    );
  }
  budget.vertices += vertexCount;
  budget.triangles += triangleCount;
  return {
    positions: positions.finish(),
    vertexCount,
    v1: v1.finish(),
    v2: v2.finish(),
    v3: v3.finish(),
    paintCodes,
    triangleCount,
  };
}

export function parseRawModelXml(path: string, xml: string, budget?: SceneBudget): RawModelFile {
  const sharedBudget: SceneBudget = budget ?? { triangles: 0, vertices: 0, truncated: false };
  const objects = new Map<number, RawObject>();
  const iteration = forEachElement(
    xml,
    'object',
    (element) => {
      if (sharedBudget.truncated) return false;
      const attrs = parseAttrs(element.attrs);
      const id = numberAttr(attrs, 'id', -1);
      if (id < 0) return;
      const body = element.body;
      let meshStart = -1;
      let meshEnd = -1;
      forEachOpenTag(
        body,
        'mesh',
        (_attrs, _start, tagEnd) => {
          meshStart = tagEnd;
          const close = body.indexOf('</mesh>', tagEnd);
          if (close >= 0) meshEnd = close;
          return false;
        },
        1,
      );
      if (meshStart >= 0 && meshEnd > meshStart) {
        objects.set(id, { id, mesh: parseMesh(body.slice(meshStart, meshEnd), sharedBudget) });
        return;
      }
      const components: RawComponent[] = [];
      forEachElement(
        body,
        'component',
        (componentElement) => {
          const cAttrs = parseAttrs(componentElement.attrs);
          components.push({
            objectId: numberAttr(cAttrs, 'objectid', -1),
            path: cAttrs['p:path'] ?? '',
            transform: parseTransform(cAttrs.transform),
          });
        },
        MAX_MODEL_ELEMENTS,
      );
      if (components.length) objects.set(id, { id, components });
    },
    MAX_MODEL_ELEMENTS,
  );
  if (iteration.truncated) sharedBudget.truncated = true;
  return { path, objects };
}

export function normalizeModelPath(path: string): string {
  let p = path.trim();
  try {
    p = decodeURIComponent(p);
  } catch {
    // keep raw path
  }
  p = p.replace(/\\/g, '/').replace(/^\/+/, '');
  const parts: string[] = [];
  for (const part of p.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') return '';
    parts.push(part);
  }
  return parts.join('/');
}

export function extractBuildItems(mainXml: string): BuildTransform[] {
  const items: BuildTransform[] = [];
  const start = mainXml.indexOf('<build');
  if (start < 0) return items;
  const buildXml = mainXml.slice(start);
  forEachOpenTag(
    buildXml,
    'item',
    (attrText) => {
      const attrs = parseAttrs(attrText);
      const objectId = numberAttr(attrs, 'objectid', -1);
      if (objectId < 0) return;
      items.push({ objectId, transform: parseTransform(attrs.transform) });
    },
    100_000,
  );
  return items;
}

export function loadModelScene(project: ParsedProject): ModelScene {
  const files = new Map<string, RawModelFile>();
  const budget: SceneBudget = { triangles: 0, vertices: 0, truncated: false };
  const mainFile = parseRawModelXml(project.mainPath, project.mainModelText, budget);
  files.set(project.mainPath, mainFile);
  for (const path of project.modelFiles) {
    if (path === project.mainPath) continue;
    if (budget.truncated) break;
    const xml = project.modelTexts[path];
    if (!xml) continue;
    const normalized = normalizeModelPath(path);
    if (!normalized) continue;
    files.set(normalized, parseRawModelXml(normalized, xml, budget));
  }
  const items = extractBuildItems(project.mainModelText);
  const objectInfo = new Map<number, SourceObject>();
  for (const object of project.objects) objectInfo.set(object.id, object);
  return {
    files,
    mainPath: project.mainPath,
    items,
    plateIds: project.plates.map((plate) => plate.id),
    objectInfo,
    truncated: budget.truncated,
  };
}

function findFile(scene: ModelScene, path: string): RawModelFile | undefined {
  if (!path) return undefined;
  return scene.files.get(path) ?? scene.files.get(normalizeModelPath(path));
}

function resolveFile(scene: ModelScene, currentPath: string, componentPath: string): string {
  if (!componentPath) return currentPath;
  const normalized = normalizeModelPath(componentPath);
  if (!normalized) return '';
  if (scene.files.has(normalized)) return normalized;
  const slash = currentPath.lastIndexOf('/');
  if (slash >= 0) {
    const relative = normalizeModelPath(`${currentPath.slice(0, slash + 1)}${normalized}`);
    if (relative && scene.files.has(relative)) return relative;
  }
  return normalized;
}

interface Bounds {
  min: [number, number, number];
  max: [number, number, number];
  empty: boolean;
}

function newBounds(): Bounds {
  return { min: [0, 0, 0], max: [0, 0, 0], empty: true };
}

function addToBounds(bounds: Bounds, x: number, y: number, z: number): void {
  if (bounds.empty) {
    bounds.min[0] = x;
    bounds.min[1] = y;
    bounds.min[2] = z;
    bounds.max[0] = x;
    bounds.max[1] = y;
    bounds.max[2] = z;
    bounds.empty = false;
    return;
  }
  if (x < bounds.min[0]) bounds.min[0] = x;
  if (x > bounds.max[0]) bounds.max[0] = x;
  if (y < bounds.min[1]) bounds.min[1] = y;
  if (y > bounds.max[1]) bounds.max[1] = y;
  if (z < bounds.min[2]) bounds.min[2] = z;
  if (z > bounds.max[2]) bounds.max[2] = z;
}

function cloneBounds(bounds: Bounds): { min: [number, number, number]; max: [number, number, number] } | null {
  if (bounds.empty) return null;
  return {
    min: [bounds.min[0], bounds.min[1], bounds.min[2]],
    max: [bounds.max[0], bounds.max[1], bounds.max[2]],
  };
}

interface FlattenContext {
  positions: FloatBuilder;
  extruders: Uint16Builder;
  triangleCount: number;
  limit: number;
  truncated: boolean;
  bbox: Bounds;
  active: Set<string>;
  visits: number;
}

function flattenObject(
  scene: ModelScene,
  filePath: string,
  objectId: number,
  matrix: Mat,
  baseExtruder: number,
  ctx: FlattenContext,
  depth = 0,
): void {
  if (depth > MAX_DEPTH || ctx.truncated) return;
  if (ctx.visits >= MAX_VISITS) {
    ctx.truncated = true;
    return;
  }
  const file = findFile(scene, filePath);
  const object = file?.objects.get(objectId);
  if (!object) return;
  const key = `${file?.path ?? filePath}#${objectId}`;
  if (ctx.active.has(key)) return;
  ctx.visits++;
  ctx.active.add(key);
  try {
    if (object.mesh) {
      const mesh = object.mesh;
      const m0 = matrix[0], m1 = matrix[1], m2 = matrix[2], m3 = matrix[3];
      const m4 = matrix[4], m5 = matrix[5], m6 = matrix[6], m7 = matrix[7];
      const m8 = matrix[8], m9 = matrix[9], m10 = matrix[10], m11 = matrix[11];
      const pushVertex = (x: number, y: number, z: number) => {
        const px = m0 * x + m1 * y + m2 * z + m3;
        const py = m4 * x + m5 * y + m6 * z + m7;
        const pz = m8 * x + m9 * y + m10 * z + m11;
        ctx.positions.push3(px, py, pz);
        addToBounds(ctx.bbox, px, py, pz);
      };
      for (let t = 0; t < mesh.triangleCount; t++) {
        const i0 = mesh.v1[t];
        const i1 = mesh.v2[t];
        const i2 = mesh.v3[t];
        if (
          i0 * 3 + 2 >= mesh.positions.length ||
          i1 * 3 + 2 >= mesh.positions.length ||
          i2 * 3 + 2 >= mesh.positions.length
        ) {
          continue;
        }
        const ax = mesh.positions[i0 * 3];
        const ay = mesh.positions[i0 * 3 + 1];
        const az = mesh.positions[i0 * 3 + 2];
        const bx = mesh.positions[i1 * 3];
        const by = mesh.positions[i1 * 3 + 1];
        const bz = mesh.positions[i1 * 3 + 2];
        const cx = mesh.positions[i2 * 3];
        const cy = mesh.positions[i2 * 3 + 1];
        const cz = mesh.positions[i2 * 3 + 2];

        const code = mesh.paintCodes.get(t);
        const pieces: PaintPiece[] | null = code ? expandPaintCode(code) : null;
        if (pieces && pieces.length) {
          const ux = bx - ax;
          const uy = by - ay;
          const uz = bz - az;
          const vx = cx - ax;
          const vy = cy - ay;
          const vz = cz - az;
          for (const piece of pieces) {
            if (ctx.triangleCount >= ctx.limit) {
              ctx.truncated = true;
              return;
            }
            const extruder = piece.filament > 0 ? piece.filament : baseExtruder || 1;
            const p = piece.points;
            pushVertex(ax + p[0] * ux + p[1] * vx, ay + p[0] * uy + p[1] * vy, az + p[0] * uz + p[1] * vz);
            pushVertex(ax + p[2] * ux + p[3] * vx, ay + p[2] * uy + p[3] * vy, az + p[2] * uz + p[3] * vz);
            pushVertex(ax + p[4] * ux + p[5] * vx, ay + p[4] * uy + p[5] * vy, az + p[4] * uz + p[5] * vz);
            ctx.extruders.push(extruder);
            ctx.triangleCount++;
          }
          continue;
        }
        if (ctx.triangleCount >= ctx.limit) {
          ctx.truncated = true;
          return;
        }
        const extruder = baseExtruder || 1;
        pushVertex(ax, ay, az);
        pushVertex(bx, by, bz);
        pushVertex(cx, cy, cz);
        ctx.extruders.push(extruder);
        ctx.triangleCount++;
      }
      return;
    }
    if (object.components) {
      const info = depth === 0 ? scene.objectInfo.get(objectId) : undefined;
      for (const component of object.components) {
        const childPath = resolveFile(scene, filePath, component.path);
        if (!childPath) continue;
        let childBase = baseExtruder;
        if (info && info.parts.length) {
          const part = info.parts.find((p) => p.id === component.objectId);
          if (part) childBase = part.effectiveExtruder || baseExtruder;
        }
        flattenObject(
          scene,
          childPath,
          component.objectId,
          mulMat(matrix, component.transform),
          childBase,
          ctx,
          depth + 1,
        );
      }
    }
  } finally {
    ctx.active.delete(key);
  }
}

export interface FlattenedPlate {
  plateId: number | null;
  positions: Float32Array;
  /** Source filament / extruder number per triangle, 1-based. */
  extruders: Uint16Array;
  triangleCount: number;
  bbox: { min: [number, number, number]; max: [number, number, number] } | null;
  truncated: boolean;
}

export interface PlateRenderData {
  positions: Float32Array;
  colors: Float32Array;
  bbox: { min: [number, number, number]; max: [number, number, number] } | null;
  triangles: number;
  truncated: boolean;
}

const flattenedCache = new WeakMap<ModelScene, Map<string, FlattenedPlate>>();

export function getFlattenedPlate(
  scene: ModelScene,
  project: ParsedProject,
  plateId: number | null,
  limit = 3_000_000,
): FlattenedPlate {
  let sceneCache = flattenedCache.get(scene);
  if (!sceneCache) {
    sceneCache = new Map();
    flattenedCache.set(scene, sceneCache);
  }
  const key = `${plateId ?? 'all'}:${limit}`;
  const cached = sceneCache.get(key);
  if (cached) return cached;
  const flattened = flattenPlateGeometry(scene, project, plateId, limit);
  sceneCache.set(key, flattened);
  return flattened;
}

export function flattenPlateGeometry(
  scene: ModelScene,
  project: ParsedProject,
  plateId: number | null,
  limit = 3_000_000,
): FlattenedPlate {
  const ctx: FlattenContext = {
    positions: new FloatBuilder(),
    extruders: new Uint16Builder(),
    triangleCount: 0,
    limit,
    truncated: false,
    bbox: newBounds(),
    active: new Set(),
    visits: 0,
  };
  const plate = plateId === null ? null : project.plates.find((p) => p.id === plateId);
  const wantedIds = plate ? new Set(plate.objectIds) : null;
  for (const item of scene.items) {
    if (wantedIds && !wantedIds.has(item.objectId)) continue;
    const info = scene.objectInfo.get(item.objectId);
    const base = info?.parts[0]?.effectiveExtruder || info?.extruder || 1;
    flattenObject(scene, scene.mainPath, item.objectId, item.transform, base, ctx);
  }
  // Bambu Studio lays multiple plates out on a large virtual canvas. Each
  // plate is shown on its own U1 bed in the preview, so bring the plate's
  // combined bounding box to the bed centre without changing relative layout.
  if (!ctx.bbox.empty) {
    const dx = U1_BED.centerX - (ctx.bbox.min[0] + ctx.bbox.max[0]) / 2;
    const dy = U1_BED.centerY - (ctx.bbox.min[1] + ctx.bbox.max[1]) / 2;
    if (Math.abs(dx) > 1e-6 || Math.abs(dy) > 1e-6) {
      const positions = ctx.positions.data;
      const length = ctx.positions.length;
      for (let i = 0; i < length; i += 3) {
        positions[i] += dx;
        positions[i + 1] += dy;
      }
      ctx.bbox.min[0] += dx;
      ctx.bbox.max[0] += dx;
      ctx.bbox.min[1] += dy;
      ctx.bbox.max[1] += dy;
    }
  }
  const result: FlattenedPlate = {
    plateId,
    positions: ctx.positions.finish(),
    extruders: ctx.extruders.finish(),
    triangleCount: ctx.triangleCount,
    bbox: cloneBounds(ctx.bbox),
    truncated: ctx.truncated || scene.truncated,
  };
  return result;
}

export interface ColorizePalette {
  headColors: readonly string[];
  mixed: readonly { color: string; components: readonly MixedComponent[] }[];
}

const FALLBACK_RGB = hexToRgb(FALLBACK_COLOR);

function buildSublayerCycle(components: readonly MixedComponent[]): number[] {
  const usable = components.filter((component) => component.ratio > 0);
  if (!usable.length) return [0];
  const total = usable.reduce((sum, component) => sum + component.ratio, 0) || 1;
  // Distribute across 100 ticks (1 % grid), reserving at least one tick per
  // remaining component, then reduce the cycle by its greatest common divisor.
  const showTicks = 100;
  const counts: number[] = [];
  let remaining = showTicks;
  for (let i = 0; i < usable.length; i++) {
    const component = usable[i];
    const isLast = i === usable.length - 1;
    const reserve = usable.length - 1 - i;
    let count = isLast ? remaining : Math.round((component.ratio / total) * showTicks);
    count = Math.max(1, Math.min(count, remaining - reserve));
    counts.push(count);
    remaining -= count;
  }
  const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));
  const divisor = counts.reduce((acc, count) => gcd(acc, count), 0) || 1;
  const cycle: number[] = [];
  usable.forEach((component, index) => {
    const count = counts[index] / divisor;
    for (let j = 0; j < count; j++) cycle.push(component.head);
  });
  return cycle;
}

const colorBufferCache = new WeakMap<FlattenedPlate, Map<number, Float32Array>>();

function getColorBuffer(flattened: FlattenedPlate, triangleCount: number): Float32Array {
  let buffers = colorBufferCache.get(flattened);
  if (!buffers) {
    buffers = new Map();
    colorBufferCache.set(flattened, buffers);
  }
  const key = triangleCount * 9;
  let buffer = buffers.get(key);
  if (!buffer) {
    buffer = new Float32Array(key);
    buffers.set(key, buffer);
  }
  return buffer;
}

/**
 * Applies the current mapping and palette to cached flattened geometry.
 * Only the colour attribute changes when a colour or mapping is edited.
 */
export function colorizeFlattenedPlate(
  flattened: FlattenedPlate,
  palette: ColorizePalette,
  mapping: readonly number[],
  previewMode: 'blend' | 'layers' = 'blend',
  maxTriangles = flattened.triangleCount,
): PlateRenderData {
  const headRgb = palette.headColors.map((color) => hexToRgb(color));
  const mixedRgb = palette.mixed.map((entry) => hexToRgb(entry.color));
  const cycleByMix = new Map<number, number[]>();
  const headCount = palette.headColors.length;
  const triangleCount = Math.max(0, Math.min(flattened.triangleCount, Math.floor(maxTriangles)));
  const positions = flattened.positions;
  const colors = getColorBuffer(flattened, triangleCount);
  const minZ = flattened.bbox ? flattened.bbox.min[2] : 0;
  for (let t = 0; t < triangleCount; t++) {
    const extruder = flattened.extruders[t];
    const target = mapping[extruder - 1];
    let rgb: readonly [number, number, number] = FALLBACK_RGB;
    if (target !== undefined && target >= 0) {
      if (target < headCount) {
        rgb = headRgb[target] ?? FALLBACK_RGB;
      } else {
        const mixIndex = target - headCount;
        const entry = palette.mixed[mixIndex];
        if (entry) {
          if (previewMode === 'layers' && entry.components.length >= 2 && headRgb.length) {
            let cycle = cycleByMix.get(mixIndex);
            if (!cycle) {
              cycle = buildSublayerCycle(entry.components);
              cycleByMix.set(mixIndex, cycle);
            }
            const base = t * 9;
            const z = (positions[base + 2] + positions[base + 5] + positions[base + 8]) / 3;
            const layer = Math.max(0, Math.floor((z - minZ) / LAYER_HEIGHT_MM));
            const componentHead = cycle[layer % cycle.length];
            rgb = headRgb[componentHead] ?? mixedRgb[mixIndex] ?? FALLBACK_RGB;
          } else {
            rgb = mixedRgb[mixIndex] ?? FALLBACK_RGB;
          }
        }
      }
    }
    const base = t * 9;
    for (let vertex = 0; vertex < 3; vertex++) {
      colors[base + vertex * 3] = rgb[0];
      colors[base + vertex * 3 + 1] = rgb[1];
      colors[base + vertex * 3 + 2] = rgb[2];
    }
  }
  return {
    positions: triangleCount === flattened.triangleCount ? positions : positions.subarray(0, triangleCount * 9),
    colors,
    bbox: flattened.bbox,
    triangles: triangleCount,
    truncated: flattened.truncated || triangleCount < flattened.triangleCount,
  };
}

function collectObjectBounds(
  scene: ModelScene,
  filePath: string,
  objectId: number,
  matrix: Mat,
  bounds: Bounds,
  state: { active: Set<string>; visits: number },
  depth = 0,
): void {
  if (depth > MAX_DEPTH || state.visits >= MAX_VISITS) return;
  const file = findFile(scene, filePath);
  const object = file?.objects.get(objectId);
  if (!object) return;
  const key = `${file?.path ?? filePath}#${objectId}`;
  if (state.active.has(key)) return;
  state.visits++;
  state.active.add(key);
  try {
    if (object.mesh) {
      const positions = object.mesh.positions;
      const m0 = matrix[0], m1 = matrix[1], m2 = matrix[2], m3 = matrix[3];
      const m4 = matrix[4], m5 = matrix[5], m6 = matrix[6], m7 = matrix[7];
      const m8 = matrix[8], m9 = matrix[9], m10 = matrix[10], m11 = matrix[11];
      for (let i = 0; i + 2 < positions.length; i += 3) {
        const x = positions[i];
        const y = positions[i + 1];
        const z = positions[i + 2];
        addToBounds(bounds, m0 * x + m1 * y + m2 * z + m3, m4 * x + m5 * y + m6 * z + m7, m8 * x + m9 * y + m10 * z + m11);
      }
      return;
    }
    if (object.components) {
      for (const component of object.components) {
        const childPath = resolveFile(scene, filePath, component.path);
        if (!childPath) continue;
        collectObjectBounds(
          scene,
          childPath,
          component.objectId,
          mulMat(matrix, component.transform),
          bounds,
          state,
          depth + 1,
        );
      }
    }
  } finally {
    state.active.delete(key);
  }
}

/**
 * Shifts for build transforms when exporting. Bambu Studio spreads multiple
 * plates over a large virtual canvas; for the U1 every exported plate is
 * brought back onto its own 270 x 270 mm bed. The relative arrangement of
 * objects on a plate is preserved.
 */
const transformedBoundsCache = new WeakMap<ModelScene, Map<string, Bounds>>();

function cachedObjectBounds(scene: ModelScene, objectId: number, transform: Mat): Bounds | null {
  let sceneCache = transformedBoundsCache.get(scene);
  if (!sceneCache) {
    sceneCache = new Map();
    transformedBoundsCache.set(scene, sceneCache);
  }
  const key = `${objectId}:${transform.join(',')}`;
  const cached = sceneCache.get(key);
  if (cached) return cached;
  const bounds = newBounds();
  const state = { active: new Set<string>(), visits: 0 };
  collectObjectBounds(scene, scene.mainPath, objectId, transform, bounds, state);
  if (bounds.empty) return null;
  sceneCache.set(key, bounds);
  return bounds;
}

export function computePlateExportShifts(
  scene: ModelScene,
  project: ParsedProject,
  plateIds?: readonly number[],
): Map<number, [number, number]> {
  const shifts = new Map<number, [number, number]>();
  const transformsByObject = new Map<number, Mat[]>();
  for (const item of scene.items) {
    const list = transformsByObject.get(item.objectId) ?? [];
    list.push(item.transform);
    transformsByObject.set(item.objectId, list);
  }

  const shiftGroup = (objectIds: readonly number[]) => {
    const bounds = newBounds();
    for (const objectId of objectIds) {
      const transforms = transformsByObject.get(objectId);
      if (!transforms) continue;
      for (const transform of transforms) {
        const objectBounds = cachedObjectBounds(scene, objectId, transform);
        if (!objectBounds) continue;
        addToBounds(bounds, objectBounds.min[0], objectBounds.min[1], objectBounds.min[2]);
        addToBounds(bounds, objectBounds.max[0], objectBounds.max[1], objectBounds.max[2]);
      }
    }
    if (bounds.empty) return;
    const dx = U1_BED.centerX - (bounds.min[0] + bounds.max[0]) / 2;
    const dy = U1_BED.centerY - (bounds.min[1] + bounds.max[1]) / 2;
    for (const objectId of objectIds) {
      if (transformsByObject.has(objectId)) shifts.set(objectId, [dx, dy]);
    }
  };

  if (!project.plates.length) {
    shiftGroup(scene.items.map((item) => item.objectId));
    return shifts;
  }
  const selected = plateIds && plateIds.length ? project.plates.filter((plate) => plateIds.includes(plate.id)) : project.plates;
  for (const plate of selected) shiftGroup(plate.objectIds);
  return shifts;
}

function collectPaintedFilaments(
  scene: ModelScene,
  filePath: string,
  objectId: number,
  target: Set<number>,
  state: { active: Set<string>; visits: number },
  depth = 0,
): void {
  if (depth > MAX_DEPTH || state.visits >= MAX_VISITS) return;
  const file = findFile(scene, filePath);
  const object = file?.objects.get(objectId);
  if (!object) return;
  const key = `${file?.path ?? filePath}#${objectId}`;
  if (state.active.has(key)) return;
  state.visits++;
  state.active.add(key);
  try {
    if (object.mesh) {
      for (const code of object.mesh.paintCodes.values()) {
        for (const filament of paintedFilaments(code)) target.add(filament);
      }
      return;
    }
    if (object.components) {
      for (const component of object.components) {
        const childPath = resolveFile(scene, filePath, component.path);
        if (!childPath) continue;
        collectPaintedFilaments(scene, childPath, component.objectId, target, state, depth + 1);
      }
    }
  } finally {
    state.active.delete(key);
  }
}

/**
 * Source filament ids used by each plate. Base part colours come from the
 * model metadata; painted colours are collected from the paint trees of the
 * meshes belonging to each top-level object.
 */
export function computePlateSourceUsage(scene: ModelScene, project: ParsedProject): Map<number, Set<number>> {
  const objectUsage = new Map<number, Set<number>>();
  const topIds = new Set<number>([...scene.objectInfo.keys(), ...scene.items.map((item) => item.objectId)]);

  for (const objectId of topIds) {
    const used = new Set<number>();
    const info = scene.objectInfo.get(objectId);
    if (info) {
      if (info.parts.length) {
        for (const part of info.parts) if (part.effectiveExtruder > 0) used.add(part.effectiveExtruder);
      } else if (info.extruder > 0) {
        used.add(info.extruder);
      }
    }
    collectPaintedFilaments(
      scene,
      scene.mainPath,
      objectId,
      used,
      { active: new Set<string>(), visits: 0 },
    );
    objectUsage.set(objectId, used);
  }

  const result = new Map<number, Set<number>>();
  for (const plate of project.plates) {
    const used = new Set<number>();
    for (const objectId of plate.objectIds) {
      for (const filament of objectUsage.get(objectId) ?? []) used.add(filament);
    }
    result.set(plate.id, used);
  }
  return result;
}
