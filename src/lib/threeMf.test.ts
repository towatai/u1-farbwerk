import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { unzipSync, zipSync, strFromU8, strToU8 } from 'fflate';
import { describe, expect, it } from 'vitest';
import { defaultMapping, parseProject, buildU1Project, U1_BED } from './threeMf';
import {
  computePlateExportShifts,
  computePlateSourceUsage,
  loadModelScene,
  renderPlateGeometry,
  mulMat,
  applyMat,
  parseTransform,
} from './modelGeometry';

const fixture = readFileSync(resolve('tests/fixtures/bambu-x1c.3mf'));
const baseConfig = JSON.parse(readFileSync(resolve('public/u1-configs/PLA-PETG-ABS-TPU.json'), 'utf8'));

function makePaintedFixture(): Uint8Array {
  const entries = unzipSync(fixture);
  const path = '3D/Objects/object_1.model';
  let xml = strFromU8(entries[path]);
  // Paint the first face with source filament 4, another with a split tree using 1 and 2.
  let i = 0;
  xml = xml.replace(/<triangle v1="([^"]*)" v2="([^"]*)" v3="([^"]*)"\/>/g, (whole, a, b, c) => {
    i++;
    if (i === 1) return `<triangle v1="${a}" v2="${b}" v3="${c}" paint_color="1C"/>`;
    if (i === 2) return `<triangle v1="${a}" v2="${b}" v3="${c}" paint_color="481"/>`;
    return whole;
  });
  entries[path] = strToU8(xml);
  return zipSync(entries);
}

describe('3MF inspection', () => {
  it('reads filaments, plates and object counts from a Bambu project', () => {
    const project = parseProject(fixture, 'bambu-x1c.3mf');
    expect(project.filaments).toHaveLength(4);
    expect(project.filaments.map((f) => f.color)).toEqual(['#000000', '#FFFFFF', '#0056B8', '#C12E1F']);
    expect(project.plates.map((p) => p.id)).toEqual([1, 2]);
    expect(project.objects).toHaveLength(5);
    expect(project.filaments.every((f) => f.used)).toBe(true);
    expect(project.sourcePrinter).toContain('Bambu');
    expect(defaultMapping(project.filaments).mapping).toHaveLength(4);
  });

  it('counts painted triangles and maps them to the nearest colour', () => {
    const project = parseProject(makePaintedFixture(), 'painted.3mf');
    expect(project.filaments.find((f) => f.id === 4)?.usage.paintedTriangles).toBeGreaterThan(0);
    expect(project.filaments.find((f) => f.id === 1)?.usage.paintedTriangles).toBeGreaterThan(0);
    expect(project.filaments.find((f) => f.id === 2)?.usage.paintedTriangles).toBeGreaterThan(0);
  });
});

describe('U1 conversion', () => {
  it('builds an OrcaSlicer 2.5.5 U1 project with four heads and remapped extruders', () => {
    const painted = makePaintedFixture();
    const project = parseProject(painted, 'painted.3mf');
    // Send 4 to head 3, 1 to head 4, 3 to head 2 and 2 to head 1.
    const mapping = [3, 0, 1, 2];
    const heads = [
      { color: '#FFFFFF', material: 'PLA' as const },
      { color: '#000000', material: 'PETG' as const },
      { color: '#0056B8', material: 'ABS' as const },
      { color: '#C12E1F', material: 'TPU' as const },
    ];
    const { output, report } = buildU1Project({
      bytes: painted,
      project,
      options: { mapping, heads },
      baseConfig,
    });
    expect(report.usedHeads).toEqual([0, 1, 2, 3]);
    expect(report.outputName).toBe('painted_U1.3mf');
    const out = unzipSync(output);
    const config = JSON.parse(strFromU8(out['Metadata/project_settings.config']));
    expect(config.filament_colour).toEqual(['#FFFFFF', '#000000', '#0056B8', '#C12E1F']);
    expect(config.filament_type).toEqual(['PLA', 'PETG', 'ABS', 'TPU']);
    expect(strFromU8(out['3D/3dmodel.model'])).toContain('OrcaSlicer-2.5.5');
    const settings = strFromU8(out['Metadata/model_settings.config']);
    // Cylinder was extruder 2, now head 1; cube was extruder 1, now head 4.
    expect(settings).toMatch(/<object id="4">[\s\S]*?key="extruder" value="1"/);
    expect(settings).toMatch(/<object id="2">[\s\S]*?key="extruder" value="4"/);
    const part = strFromU8(out['3D/Objects/object_1.model']);
    expect(part).toContain('paint_color="0C"');
    expect(part).not.toContain('paint_color="1C"');
    expect(part).toContain('paint_color="1C41"');
    expect(part).not.toContain('paint_color="481"');
    expect(settings).not.toContain('key="print_sequence"');
  });

  it('merges a fifth source colour into one of the four heads', () => {
    const entries = unzipSync(fixture);
    const settings = JSON.parse(strFromU8(entries['Metadata/project_settings.config']));
    settings.filament_colour.push('#F2C230');
    settings.filament_type.push('PLA');
    settings.filament_settings_id.push('Bambu PLA Basic @BBL X1C');
    entries['Metadata/project_settings.config'] = strToU8(JSON.stringify(settings));
    const partPath = '3D/Objects/object_1.model';
    entries[partPath] = strToU8(
      strFromU8(entries[partPath]).replace('<triangle v1="0" v2="1" v3="2"/>', '<triangle v1="0" v2="1" v3="2" paint_color="2C"/>'),
    );
    const painted = zipSync(entries);
    const project = parseProject(painted, 'five.3mf');
    expect(project.filaments).toHaveLength(5);
    expect(project.filaments[4].used).toBe(true);
    const { mapping, heads } = defaultMapping(project.filaments);
    expect(Math.max(...mapping)).toBe(3);
    expect(new Set(mapping).size).toBe(4);
    const { output, report } = buildU1Project({
      bytes: painted,
      project,
      options: { mapping, heads },
      baseConfig,
    });
    expect(report.mergedSources).toHaveLength(1);
    expect(report.mergedSources[0].sourceIds).toHaveLength(2);
    const out = unzipSync(output);
    const config = JSON.parse(strFromU8(out['Metadata/project_settings.config']));
    expect(config.filament_colour).toHaveLength(4);
    const xml = strFromU8(out[partPath]);
    expect(xml).toMatch(/paint_color="(?:4|8|0C|1C)"/);
    expect(xml).not.toContain('paint_color="2C"');
  });

  it('leaves an unused fourth palette slot and its U1 head unassigned', () => {
    const entries = unzipSync(fixture);
    const settings = strFromU8(entries['Metadata/model_settings.config']).replaceAll(
      'key="extruder" value="4"',
      'key="extruder" value="1"',
    );
    entries['Metadata/model_settings.config'] = strToU8(settings);
    const project = parseProject(zipSync(entries), 'three-used.3mf');
    expect(project.filaments[3].used).toBe(false);
    const { mapping, heads } = defaultMapping(project.filaments);
    expect(mapping[3]).toBe(-1);
    expect(mapping.slice(0, 3)).toEqual([0, 1, 2]);
    const { output, report } = buildU1Project({ bytes: fixture, project, options: { mapping, heads }, baseConfig });
    expect(report.usedHeads).toEqual([0, 1, 2]);
    expect(report.mergedSources).toEqual([]);
    const out = unzipSync(output);
    const xml = strFromU8(out['Metadata/model_settings.config']);
    expect(xml).not.toMatch(/key="extruder" value="4"/);
  });

  it('exports only selected plates, renumbers them and moves them onto the U1 bed', () => {
    const project = parseProject(fixture, 'plates.3mf');
    const scene = loadModelScene(project);
    const { mapping, heads } = defaultMapping(project.filaments);
    const plateShifts = computePlateExportShifts(scene, project, [2]);
    expect(plateShifts.has(8)).toBe(true);
    const { output, report } = buildU1Project({
      bytes: fixture,
      project,
      options: { mapping, heads, plateIds: [2] },
      baseConfig,
      plateShifts,
    });
    expect(report.plateIds).toEqual([2]);
    const out = unzipSync(output);
    const main = strFromU8(out['3D/3dmodel.model']);
    expect(main).toContain('objectid="6"');
    expect(main).toContain('objectid="8"');
    expect(main).not.toContain('objectid="2"');
    const settings = strFromU8(out['Metadata/model_settings.config']);
    expect((settings.match(/<plate>/g) ?? []).length).toBe(1);
    expect(settings).toContain('<metadata key="plater_id" value="1"/>');
    expect(settings).not.toContain('<object id="2">');
    // Build item for object 6 is shifted from x=474 into the U1 bed.
    const item6 = main.match(/<item objectid="6"[^>]*transform="([^"]+)"/);
    expect(item6).not.toBeNull();
    const transform = item6![1].split(/\s+/).map(Number);
    expect(transform[9]).toBeGreaterThan(0);
    expect(transform[9]).toBeLessThan(270);
    expect(transform[10]).toBeGreaterThan(0);
    expect(transform[10]).toBeLessThan(270);
  });
});

describe('geometry', () => {
  it('parses transforms in the 3MF row-vector layout', () => {
    const m = parseTransform('2 0 0 0 1 0 0 0 1 10 20 30');
    expect(applyMat(m, 1, 2, 3)).toEqual([12, 22, 33]);
    expect(applyMat(mulMat(m, parseTransform('1 0 0 0 1 0 0 0 1 5 5 5')), 0, 0, 0)).toEqual([20, 25, 35]);
  });

  it('renders the first plate with four different target colours', () => {
    const project = parseProject(fixture, 'bambu-x1c.3mf');
    const scene = loadModelScene(project);
    const { mapping, heads } = defaultMapping(project.filaments);
    const plate = renderPlateGeometry(scene, project, 1, mapping, heads);
    expect(plate.triangles).toBeGreaterThan(0);
    expect(plate.truncated).toBe(false);
    const unique = new Set<string>();
    for (let i = 0; i < plate.colors.length; i += 3) unique.add(`${plate.colors[i]},${plate.colors[i + 1]},${plate.colors[i + 2]}`);
    expect(unique.size).toBe(3);
    const second = renderPlateGeometry(scene, project, 2, mapping, heads);
    expect(second.triangles).toBeGreaterThan(0);
    expect(second.bbox).not.toBeNull();
    // Bambu's second plate sits far outside the first bed in raw coordinates;
    // the preview brings each plate's bounding box to the U1 bed centre.
    expect((second.bbox!.min[0] + second.bbox!.max[0]) / 2).toBeCloseTo(U1_BED.centerX, 1);
    expect((second.bbox!.min[1] + second.bbox!.max[1]) / 2).toBeCloseTo(U1_BED.centerY, 1);
  });

  it('finds the source colours used on each plate', () => {
    const project = parseProject(fixture, 'bambu-x1c.3mf');
    const scene = loadModelScene(project);
    const usage = computePlateSourceUsage(scene, project);
    expect([...(usage.get(1) ?? new Set<number>())].sort((a, b) => a - b)).toEqual([1, 2, 3]);
    expect([...(usage.get(2) ?? new Set<number>())].sort((a, b) => a - b)).toEqual([4]);
  });
});
