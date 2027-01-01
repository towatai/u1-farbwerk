import { hexToRgb } from './colors';
import { expandPaintCode, paintedFilaments, type PaintPiece } from './paint';
import type { ParsedProject, SourceObject } from './threeMf';
import { decodeXml, U1_BED } from './threeMf';

/** Affine 3x4 matrix, column-vector convention: x' = R * x + t. */
export type Mat = [number, number, number, number, number, number, number, number, number, number, number, number];

export const IDENTITY: Mat = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];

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
}

function numberAttr(attrs: Record<string, string>, key: string, fallback = 0): number {
  const n = Number(attrs[key]);
  return Number.isFinite(n) ? n : fallback;
}

function parseAttrs(tag: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  for (const match of tag.matchAll(re)) attrs[match[1]] = match[2] ?? match[3] ?? '';
  return attrs;
}

function parseMesh(meshXml: string): RawMesh {
  const positions: number[] = [];
  const vertexRe = /<vertex\b([^>]*?)\/*>/g;
  for (const match of meshXml.matchAll(vertexRe)) {
    const attrs = parseAttrs(match[1]);
    positions.push(numberAttr(attrs, 'x'), numberAttr(attrs, 'y'), numberAttr(attrs, 'z'));
  }
  const v1: number[] = [];
  const v2: number[] = [];
  const v3: number[] = [];
  const paintCodes = new Map<number, string>();
  const triRe = /<triangle\b([^>]*?)\/*>/g;
  let triangleIndex = 0;
  for (const match of meshXml.matchAll(triRe)) {
    const attrs = parseAttrs(match[1]);
    v1.push(numberAttr(attrs, 'v1'));
    v2.push(numberAttr(attrs, 'v2'));
    v3.push(numberAttr(attrs, 'v3'));
    const code = attrs.paint_color ?? attrs['slic3rpe:mmu_segmentation'];
    if (code) paintCodes.set(triangleIndex, code);
    triangleIndex++;
  }
  return {
    positions: new Float32Array(positions),
    vertexCount: positions.length / 3,
    v1: new Uint32Array(v1),
    v2: new Uint32Array(v2),
    v3: new Uint32Array(v3),
    paintCodes,
    triangleCount: v1.length,
  };
}

export function parseRawModelXml(path: string, xml: string): RawModelFile {
  const objects = new Map<number, RawObject>();
  const objectRe = /<object\b([^>]*)>([\s\S]*?)<\/object>/g;
  for (const match of xml.matchAll(objectRe)) {
    const attrs = parseAttrs(match[1]);
    const id = numberAttr(attrs, 'id', -1);
    if (id < 0) continue;
    const body = match[2];
    const meshMatch = body.match(/<mesh\b[^>]*>([\s\S]*?)<\/mesh>/);
    if (meshMatch) {
      objects.set(id, { id, mesh: parseMesh(meshMatch[1]) });
      continue;
    }
    const componentRe = /<component\b([^>]*?)\/*>/g;
    const components: RawComponent[] = [];
    for (const compMatch of body.matchAll(componentRe)) {
      const cAttrs = parseAttrs(compMatch[1]);
      components.push({
        objectId: numberAttr(cAttrs, 'objectid', -1),
        path: cAttrs['p:path'] ?? '',
        transform: parseTransform(cAttrs.transform),
      });
    }
    if (components.length) objects.set(id, { id, components });
  }
  return { path, objects };
}

export function normalizeModelPath(path: string): string {
  let p = path.trim();
  try {
    p = decodeURIComponent(p);
  } catch {
    // keep raw path
  }
  p = p.replace(/^\/+/, '');
  return p;
}

export function extractBuildItems(mainXml: string): BuildTransform[] {
  const items: BuildTransform[] = [];
  const start = mainXml.indexOf('<build');
  if (start < 0) return items;
  const buildXml = mainXml.slice(start);
  const re = /<item\b([^>]*?)(?:\/>|>)/g;
  for (const match of buildXml.matchAll(re)) {
    const attrs = parseAttrs(match[1]);
    const objectId = numberAttr(attrs, 'objectid', -1);
    if (objectId < 0) continue;
    items.push({ objectId, transform: parseTransform(attrs.transform) });
  }
  return items;
}

export function loadModelScene(project: ParsedProject): ModelScene {
  const files = new Map<string, RawModelFile>();
  const mainFile = parseRawModelXml(project.mainPath, project.mainModelText);
  files.set(project.mainPath, mainFile);
  for (const path of project.modelFiles) {
    if (path === project.mainPath) continue;
    const entry = project.entries[path];
    if (!entry) continue;
    files.set(normalizeModelPath(path), parseRawModelXml(normalizeModelPath(path), decodeXml(entry)));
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
  };
}

function findFile(scene: ModelScene, path: string): RawModelFile | undefined {
  return scene.files.get(normalizeModelPath(path)) ?? scene.files.get(path) ?? scene.files.get(path.replace(/^\/+/, ''));
}

function resolveFile(scene: ModelScene, currentPath: string, componentPath: string): string {
  if (!componentPath) return currentPath;
  return normalizeModelPath(componentPath);
}

interface FlattenContext {
  positions: number[];
  colors: number[];
  count: number;
  limit: number;
  truncated: boolean;
  bbox: { min: [number, number, number]; max: [number, number, number]; empty: boolean };
}

function expandBBox(bbox: FlattenContext['bbox'], p: [number, number, number]): void {
  if (bbox.empty) {
    bbox.min = [...p];
    bbox.max = [...p];
    bbox.empty = false;
    return;
  }
  for (let i = 0; i < 3; i++) {
    if (p[i] < bbox.min[i]) bbox.min[i] = p[i];
    if (p[i] > bbox.max[i]) bbox.max[i] = p[i];
  }
}

function flattenObject(
  scene: ModelScene,
  filePath: string,
  objectId: number,
  matrix: Mat,
  baseExtruder: number,
  ctx: FlattenContext,
  colorForExtruder: (extruder: number) => [number, number, number] | null,
  depth = 0,
): void {
  if (depth > 32 || ctx.truncated) return;
  const file = findFile(scene, filePath);
  const object = file?.objects.get(objectId);
  if (!object) return;
  if (object.mesh) {
    const mesh = object.mesh;
    const baseColor = colorForExtruder(baseExtruder || 1);
    const pushVertex = (x: number, y: number, z: number, color: readonly [number, number, number]) => {
      const p = applyMat(matrix, x, y, z);
      ctx.positions.push(p[0], p[1], p[2]);
      ctx.colors.push(color[0], color[1], color[2]);
      expandBBox(ctx.bbox, p);
    };
    for (let t = 0; t < mesh.triangleCount; t++) {
      const i0 = mesh.v1[t];
      const i1 = mesh.v2[t];
      const i2 = mesh.v3[t];
      if (i0 * 3 + 2 >= mesh.positions.length || i1 * 3 + 2 >= mesh.positions.length || i2 * 3 + 2 >= mesh.positions.length) {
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
      // A painted face can contain a tree of sub-triangles, each with its own
      // filament. Expanding it here keeps colour boundaries crisp inside a face.
      const pieces: PaintPiece[] | null = code ? expandPaintCode(code) : null;
      if (pieces && pieces.length) {
        for (const piece of pieces) {
          if (ctx.count >= ctx.limit) {
            ctx.truncated = true;
            return;
          }
          const color = piece.filament > 0 ? colorForExtruder(piece.filament) : baseColor;
          if (!color) continue;
          const p = piece.points;
          // Barycentric (u, v) maps to A + u * (B - A) + v * (C - A).
          const ux = bx - ax;
          const uy = by - ay;
          const uz = bz - az;
          const vx = cx - ax;
          const vy = cy - ay;
          const vz = cz - az;
          pushVertex(ax + p[0] * ux + p[1] * vx, ay + p[0] * uy + p[1] * vy, az + p[0] * uz + p[1] * vz, color);
          pushVertex(ax + p[2] * ux + p[3] * vx, ay + p[2] * uy + p[3] * vy, az + p[2] * uz + p[3] * vz, color);
          pushVertex(ax + p[4] * ux + p[5] * vx, ay + p[4] * uy + p[5] * vy, az + p[4] * uz + p[5] * vz, color);
          ctx.count++;
        }
        continue;
      }
      if (ctx.count >= ctx.limit) {
        ctx.truncated = true;
        return;
      }
      if (!baseColor) continue;
      pushVertex(ax, ay, az, baseColor);
      pushVertex(bx, by, bz, baseColor);
      pushVertex(cx, cy, cz, baseColor);
      ctx.count++;
    }
    return;
  }
  if (object.components) {
    const info = depth === 0 ? scene.objectInfo.get(objectId) : undefined;
    for (const component of object.components) {
      const childPath = resolveFile(scene, filePath, component.path);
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
        colorForExtruder,
        depth + 1,
      );
    }
  }
}

function colorResolver(
  targetColors: readonly string[],
  mapping: readonly number[],
): (extruder: number) => [number, number, number] | null {
  const targetRgb = targetColors.map((color) => hexToRgb(color));
  return (extruder: number) => {
    const target = mapping[extruder - 1];
    if (target === undefined || target < 0 || target >= targetRgb.length) return null;
    return targetRgb[target];
  };
}

export interface PlateRenderData {
  positions: Float32Array;
  colors: Float32Array;
  bbox: { min: [number, number, number]; max: [number, number, number] } | null;
  triangles: number;
  truncated: boolean;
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
    bounds.min = [x, y, z];
    bounds.max = [x, y, z];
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

function collectObjectBounds(
  scene: ModelScene,
  filePath: string,
  objectId: number,
  matrix: Mat,
  bounds: Bounds,
  depth = 0,
): void {
  if (depth > 32) return;
  const object = findFile(scene, filePath)?.objects.get(objectId);
  if (!object) return;
  if (object.mesh) {
    const positions = object.mesh.positions;
    for (let i = 0; i + 2 < positions.length; i += 3) {
      const p = applyMat(matrix, positions[i], positions[i + 1], positions[i + 2]);
      addToBounds(bounds, p[0], p[1], p[2]);
    }
    return;
  }
  if (object.components) {
    for (const component of object.components) {
      collectObjectBounds(
        scene,
        resolveFile(scene, filePath, component.path),
        component.objectId,
        mulMat(matrix, component.transform),
        bounds,
        depth + 1,
      );
    }
  }
}

/**
 * Shifts for build transforms when exporting. Bambu Studio spreads multiple
 * plates over a large virtual canvas; for the U1 every exported plate is
 * brought back onto its own 270 x 270 mm bed. The relative arrangement of
 * objects on a plate is preserved.
 */
export function computePlateExportShifts(
  scene: ModelScene,
  project: ParsedProject,
  plateIds?: readonly number[],
): Map<number, [number, number]> {
  const shifts = new Map<number, [number, number]>();
  const itemByObject = new Map<number, Mat>();
  for (const item of scene.items) if (!itemByObject.has(item.objectId)) itemByObject.set(item.objectId, item.transform);

  const shiftGroup = (objectIds: readonly number[]) => {
    const bounds = newBounds();
    for (const objectId of objectIds) {
      const transform = itemByObject.get(objectId);
      if (!transform) continue;
      collectObjectBounds(scene, scene.mainPath, objectId, transform, bounds);
    }
    if (bounds.empty) return;
    const dx = U1_BED.centerX - (bounds.min[0] + bounds.max[0]) / 2;
    const dy = U1_BED.centerY - (bounds.min[1] + bounds.max[1]) / 2;
    for (const objectId of objectIds) {
      if (itemByObject.has(objectId)) shifts.set(objectId, [dx, dy]);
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
  depth = 0,
): void {
  if (depth > 32) return;
  const object = findFile(scene, filePath)?.objects.get(objectId);
  if (!object) return;
  if (object.mesh) {
    for (const code of object.mesh.paintCodes.values()) {
      for (const filament of paintedFilaments(code)) target.add(filament);
    }
    return;
  }
  if (object.components) {
    for (const component of object.components) {
      collectPaintedFilaments(
        scene,
        resolveFile(scene, filePath, component.path),
        component.objectId,
        target,
        depth + 1,
      );
    }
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
    collectPaintedFilaments(scene, scene.mainPath, objectId, used);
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

export function renderPlateGeometry(
  scene: ModelScene,
  project: ParsedProject,
  plateId: number | null,
  mapping: readonly number[],
  targetColors: readonly string[],
  options: { limit?: number } = {},
): PlateRenderData {
  const limit = options.limit ?? 3_000_000;
  const ctx: FlattenContext = {
    positions: [],
    colors: [],
    count: 0,
    limit,
    truncated: false,
    bbox: { min: [0, 0, 0], max: [0, 0, 0], empty: true },
  };
  const resolve = colorResolver(targetColors, mapping);
  const plate = plateId === null ? null : project.plates.find((p) => p.id === plateId);
  const wantedIds = plate ? new Set(plate.objectIds) : null;
  let matchedAny = false;
  for (const item of scene.items) {
    if (wantedIds && !wantedIds.has(item.objectId)) continue;
    matchedAny = true;
    const info = scene.objectInfo.get(item.objectId);
    const base = info?.parts[0]?.effectiveExtruder || info?.extruder || 1;
    flattenObject(scene, scene.mainPath, item.objectId, item.transform, base, ctx, resolve);
  }
  // A project without usable plate metadata falls back to all build items.
  if (!matchedAny && wantedIds) {
    for (const item of scene.items) {
      const info = scene.objectInfo.get(item.objectId);
      const base = info?.parts[0]?.effectiveExtruder || info?.extruder || 1;
      flattenObject(scene, scene.mainPath, item.objectId, item.transform, base, ctx, resolve);
    }
  }
  // Bambu Studio lays multiple plates out on a large virtual canvas. Each
  // plate is shown on its own U1 bed in the preview, so bring the plate's
  // combined bounding box to the bed centre without changing relative layout.
  if (!ctx.bbox.empty) {
    const dx = U1_BED.centerX - (ctx.bbox.min[0] + ctx.bbox.max[0]) / 2;
    const dy = U1_BED.centerY - (ctx.bbox.min[1] + ctx.bbox.max[1]) / 2;
    if (Math.abs(dx) > 1e-6 || Math.abs(dy) > 1e-6) {
      for (let i = 0; i < ctx.positions.length; i += 3) {
        ctx.positions[i] += dx;
        ctx.positions[i + 1] += dy;
      }
      ctx.bbox.min[0] += dx;
      ctx.bbox.max[0] += dx;
      ctx.bbox.min[1] += dy;
      ctx.bbox.max[1] += dy;
    }
  }
  return {
    positions: new Float32Array(ctx.positions),
    colors: new Float32Array(ctx.colors),
    bbox: ctx.bbox.empty ? null : { min: ctx.bbox.min, max: ctx.bbox.max },
    triangles: ctx.count,
    truncated: ctx.truncated,
  };
}


