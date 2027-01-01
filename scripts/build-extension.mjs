import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const dist = resolve(root, 'dist');
const source = resolve(root, 'extension-src');
const out = resolve(root, 'chrome-extension');

if (!existsSync(resolve(dist, 'index.html'))) {
  console.error('dist/index.html fehlt. Zuerst "npm run build" ausführen.');
  process.exit(1);
}

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
cpSync(dist, out, { recursive: true });
cpSync(source, out, { recursive: true });

// A small generated note makes it obvious that this folder is a built artifact.
const manifest = JSON.parse(readFileSync(resolve(out, 'manifest.json'), 'utf8'));
writeFileSync(
  resolve(out, 'README.txt'),
  [
    'U1 Farbwerk – Chrome-Erweiterung',
    '',
    'Installation in Chrome / Edge / Brave:',
    '1. chrome://extensions öffnen',
    '2. Entwicklermodus einschalten',
    '3. "Entpackte Erweiterung laden" anklicken',
    '4. Diesen Ordner auswählen',
    '',
    `Version ${manifest.version}`,
    'Die Erweiterung fragt die Netzwerkberechtigung erst beim Verbinden mit dem U1 ab.',
    '',
  ].join('\r\n'),
);

console.log(`Chrome-Erweiterung gebaut: ${out}`);
