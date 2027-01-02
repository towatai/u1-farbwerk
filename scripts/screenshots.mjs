#!/usr/bin/env node
/**
 * Builds a small deterministic demo 3MF, serves the built app and refreshes the
 * README screenshots under docs/screenshots/.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { strToU8, zipSync } from 'fflate';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outputDir = path.join(root, 'docs', 'screenshots');

function createMeshBuilder() {
  const vertices = [];
  const triangles = [];
  const addBox = (min, max) => {
    const base = vertices.length / 3;
    const [x0, y0, z0] = min;
    const [x1, y1, z1] = max;
    vertices.push(
      x0, y0, z0,
      x1, y0, z0,
      x1, y1, z0,
      x0, y1, z0,
      x0, y0, z1,
      x1, y0, z1,
      x1, y1, z1,
      x0, y1, z1,
    );
    const faces = [
      [0, 2, 1], [0, 3, 2],
      [4, 5, 6], [4, 6, 7],
      [0, 1, 5], [0, 5, 4],
      [2, 3, 7], [2, 7, 6],
      [1, 2, 6], [1, 6, 5],
      [3, 0, 4], [3, 4, 7],
    ];
    for (const [a, b, c] of faces) triangles.push([base + a, base + b, base + c]);
  };
  return { vertices, triangles, addBox };
}

function meshXml(builder) {
  const vertices = [];
  for (let i = 0; i < builder.vertices.length; i += 3) {
    vertices.push(
      `<vertex x="${builder.vertices[i]}" y="${builder.vertices[i + 1]}" z="${builder.vertices[i + 2]}"/>`,
    );
  }
  const triangles = builder.triangles.map(
    ([a, b, c]) => `<triangle v1="${a}" v2="${b}" v3="${c}"/>`,
  );
  return `<mesh><vertices>${vertices.join('')}</vertices><triangles>${triangles.join('')}</triangles></mesh>`;
}

function buildDemoProject() {
  const walls = createMeshBuilder();
  walls.addBox([-30, -20, 0], [30, 20, 44]);

  const roof = createMeshBuilder();
  const roofBase = 0;
  roof.vertices.push(
    -36, -24, 44,
    -36, 24, 44,
    -36, 0, 72,
    36, -24, 44,
    36, 24, 44,
    36, 0, 72,
  );
  const roofFaces = [
    [0, 2, 1],
    [3, 4, 5],
    [0, 3, 5], [0, 5, 2],
    [1, 2, 5], [1, 5, 4],
  ];
  for (const [a, b, c] of roofFaces) roof.triangles.push([roofBase + a, roofBase + b, roofBase + c]);
  roof.addBox([16, 6, 54], [24, 14, 76]);

  const door = createMeshBuilder();
  door.addBox([-8, -22, 0], [8, -20, 24]);

  const windows = createMeshBuilder();
  windows.addBox([-22, -22, 22], [-12, -20, 34]);
  windows.addBox([12, -22, 22], [22, -20, 34]);
  windows.addBox([31, -10, 16], [33, 10, 30]);

  const colors = ['#F2E8D5', '#D95D4E', '#2E8B8B', '#E3B23C'];
  const names = ['Hauswand', 'Dach', 'Tür', 'Fenster'];
  const meshes = [walls, roof, door, windows];
  const objects = meshes
    .map((mesh, index) => `<object id="${index + 1}" type="model">${meshXml(mesh)}</object>`)
    .join('\n  ');
  const buildItems = meshes
    .map((_, index) => `<item objectid="${index + 1}" transform="1 0 0 0 1 0 0 0 1 135 135 0"/>`)
    .join('\n  ');
  const mainXml = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
  <metadata name="Application">BambuStudio-1.9.0</metadata>
  <metadata name="Title">U1 Demo House</metadata>
  <resources>
  ${objects}
  </resources>
  <build>
  ${buildItems}
  </build>
</model>`;

  const modelObjects = meshes
    .map(
      (_, index) =>
        `  <object id="${index + 1}">\n    <metadata key="name" value="${names[index]}"/>\n    <metadata key="extruder" value="${index + 1}"/>\n  </object>`,
    )
    .join('\n');
  const modelInstances = meshes
    .map(
      (_, index) =>
        `    <model_instance><metadata key="object_id" value="${index + 1}"/><metadata key="instance_id" value="0"/></model_instance>`,
    )
    .join('\n');
  const modelSettings = `<?xml version="1.0" encoding="UTF-8"?>
<config>
${modelObjects}
  <plate>
    <metadata key="plater_id" value="1"/>
    <metadata key="plater_name" value="Demo"/>
${modelInstances}
  </plate>
</config>`;

  const projectSettings = JSON.stringify(
    {
      printer_model: 'Bambu Lab A1',
      printer_settings_id: 'Bambu Lab A1 0.4 nozzle',
      filament_colour: colors,
      filament_type: ['PLA', 'PLA', 'PLA', 'PLA'],
      filament_settings_id: ['Generic PLA', 'Generic PLA', 'Generic PLA', 'Generic PLA'],
      filament_vendor: ['Generic', 'Generic', 'Generic', 'Generic'],
      filament_self_index: ['1', '1', '2', '2', '3', '3', '4', '4'],
    },
    null,
    2,
  );
  const contentTypes = `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>
  <Default Extension="json" ContentType="application/json"/>
</Types>`;
  const rels = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Target="/3D/3dmodel.model" Id="rel-1" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>
</Relationships>`;

  return zipSync(
    {
      '[Content_Types].xml': strToU8(contentTypes),
      '_rels/.rels': strToU8(rels),
      '3D/3dmodel.model': strToU8(mainXml),
      'Metadata/model_settings.config': strToU8(modelSettings),
      'Metadata/project_settings.config': strToU8(projectSettings),
    },
    { level: 6 },
  );
}

async function waitForServer(url, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      // server not ready yet
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Preview server did not become ready at ${url}`);
}

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'u1-farbwerk-screenshots-'));
  const fixturePath = path.join(tmpDir, 'u1-demo.3mf');
  fs.writeFileSync(fixturePath, Buffer.from(buildDemoProject()));
  fs.mkdirSync(outputDir, { recursive: true });

  let server = null;
  let browser = null;
  try {
    let baseUrl = process.env.SCREENSHOT_URL;
    if (!baseUrl) {
      const viteBin = path.join(root, 'node_modules', 'vite', 'bin', 'vite.js');
      server = spawn(
        process.execPath,
        [viteBin, 'preview', '--host', '127.0.0.1', '--port', '4173', '--strictPort'],
        { cwd: root, stdio: 'ignore' },
      );
      baseUrl = 'http://127.0.0.1:4173/';
      await waitForServer(baseUrl);
    }

    browser = await chromium.launch({
      headless: true,
      args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
    });
    const context = await browser.newContext({
      viewport: { width: 1920, height: 1200 },
      deviceScaleFactor: 1.5,
      locale: 'de-DE',
      timezoneId: 'Europe/Berlin',
      colorScheme: 'light',
      reducedMotion: 'reduce',
    });
    await context.addInitScript(() => {
      try {
        window.localStorage.clear();
        window.localStorage.setItem('u1-farbwerk-setup-dismissed', '1');
      } catch {
        // ignore storage errors
      }
    });
    const page = await context.newPage();
    await page.goto(baseUrl, { waitUntil: 'networkidle' });
    await page.locator('input[type="file"]').first().setInputFiles(fixturePath);
    await page.locator('.source-row').first().waitFor({ state: 'visible', timeout: 15000 });
    await page.locator('canvas.viewer-canvas').waitFor({ state: 'visible', timeout: 15000 });
    await page.waitForFunction(() => !document.querySelector('.viewer-fallback .spinner'), null, {
      timeout: 15000,
    });
    await page.evaluate(async () => {
      if (document.fonts?.ready) await document.fonts.ready;
      window.scrollTo(0, 0);
    });
    await page.waitForTimeout(1000);
    await page.screenshot({
      path: path.join(outputDir, 'workspace.png'),
      fullPage: true,
      animations: 'disabled',
    });

    await page.getByRole('button', { name: /U1-Projekt erstellen/ }).click();
    await page.locator('.result-panel').waitFor({ state: 'visible', timeout: 25000 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(500);
    await page.screenshot({
      path: path.join(outputDir, 'result.png'),
      fullPage: true,
      animations: 'disabled',
    });
    console.log('Screenshots updated:', path.join('docs', 'screenshots'));
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (server) server.kill();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
