// Builds the Basalt app icon from the design system's Logos.
//
// - apps/desktop/build/icon.icon: an Icon Composer bundle for macOS 26 and later. macOS draws
//   every app icon on a squircle, and an icon that isn't a .icon is shrunk onto a grey tile. This
//   one keeps only the honey hexagon and the stone column, as Liquid Glass layers, over a clear
//   glass squircle. electron-builder compiles it with actool (Xcode 26 or later).
// - apps/desktop/build/icon.png: the hexagon alone on transparency, at 1024 px, for Windows and
//   Linux (electron-builder derives the .ico and the Linux icons from it).
//
// Run after changing the logo: node scripts/build-icons.mjs  (the PNG uses Playwright's Chromium)
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const logos = join(root, 'design-system/project/assets/Logos');
const build = join(root, 'apps/desktop/build');
mkdirSync(build, { recursive: true });

// ---------- Icon Composer bundle (macOS 26+) ----------

const CANVAS = 1024; // Icon Composer's canvas, in points; the squircle fills it.
const C = CANVAS / 2;
const HEX_R = 430; // Circumradius of the honey hexagon: a glass rim of squircle shows around it.
const HONEY = '#e8a317'; // design-system honey (the app icon's tile colour)

/** A regular pointy-top hexagon with worn corners: radius = a quarter of the side (design-system shape rule). */
function wornHexagon(cx, cy, R) {
  const r = R / 4;
  const t = r / Math.sqrt(3); // distance from a 120° corner to where its arc meets the edge
  const v = Array.from({ length: 6 }, (_, k) => {
    const a = (Math.PI / 3) * k - Math.PI / 2;
    return [cx + R * Math.cos(a), cy + R * Math.sin(a)];
  });
  const f = (n) => n.toFixed(2);
  let d = '';
  v.forEach((p, k) => {
    const a = v[(k + 5) % 6];
    const b = v[(k + 1) % 6];
    const s = [p[0] + ((a[0] - p[0]) / R) * t, p[1] + ((a[1] - p[1]) / R) * t];
    const e = [p[0] + ((b[0] - p[0]) / R) * t, p[1] + ((b[1] - p[1]) / R) * t];
    d += `${k ? 'L' : 'M'}${f(s[0])} ${f(s[1])}A${f(r)} ${f(r)} 0 0 1 ${f(e[0])} ${f(e[1])}`;
  });
  return `${d}Z`;
}

const svgDoc = (body) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${CANVAS} ${CANVAS}" width="${CANVAS}" height="${CANVAS}">${body}</svg>\n`;

// The hexagon layer: plain honey; the system adds the glass, light and shadow.
const hexagonSvg = svgDoc(`<path fill="${HONEY}" d="${wornHexagon(C, C, HEX_R)}"/>`);

// The column layer: the design system's mark (faces, joint and lit top) centred on the canvas,
// at the same size relative to the hexagon as in basalt-app-icon.svg.
const mark = readFileSync(join(logos, 'basalt-mark.svg'), 'utf8');
const markBody = mark
  .replace(/^[\s\S]*?<svg[^>]*>/, '')
  .replace(/<\/svg>\s*$/, '')
  .replace(/<title>[\s\S]*?<\/title>/, '')
  .replace(/bm-/g, 'ic-');
const markScale = (HEX_R / 230) * 5 * (CANVAS / 512) / 2; // app icon: hexagon R≈230 and column ×5 on a 512 tile
const columnSvg = svgDoc(
  `<g transform="translate(${(C - 32 * markScale).toFixed(2)} ${(C - 32 * markScale).toFixed(2)}) scale(${markScale.toFixed(4)})">${markBody.trim()}</g>`,
);

// Groups are listed front to back. The fill is the squircle: white at low opacity, so it reads as
// clear glass rather than a coloured tile.
const iconJson = {
  fill: { solid: 'extended-gray:1.00000,0.12000' },
  groups: [
    {
      name: 'Column',
      layers: [{ name: 'Column', 'image-name': 'column.png', glass: true }],
      shadow: { kind: 'neutral', opacity: 0.5 },
      translucency: { enabled: false, value: 0.5 },
      specular: true,
    },
    {
      name: 'Hexagon',
      layers: [{ name: 'Hexagon', 'image-name': 'hexagon.svg', glass: true }],
      shadow: { kind: 'layer-color', opacity: 0.5 },
      translucency: { enabled: true, value: 0.15 },
      specular: true,
    },
  ],
  'supported-platforms': { squares: 'shared' },
};

const bundle = join(build, 'icon.icon');
rmSync(bundle, { recursive: true, force: true });
mkdirSync(join(bundle, 'Assets'), { recursive: true });
writeFileSync(join(bundle, 'Assets/hexagon.svg'), hexagonSvg);
writeFileSync(join(bundle, 'icon.json'), `${JSON.stringify(iconJson, null, 2)}\n`);

const { chromium } = createRequire(import.meta.url)('playwright');
// Set CHROMIUM_PATH to use an existing Chromium instead of Playwright's download.
const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
const page = await browser.newPage({ viewport: { width: 1024, height: 1024 }, deviceScaleFactor: 1 });

// The column's worn corners come from clip paths, which Icon Composer's SVG import may not
// support, so that layer ships as a 1024 px PNG.
await page.setContent(`<html><body style="margin:0;background:transparent">${columnSvg}</body></html>`);
await page.locator('svg').screenshot({ path: join(bundle, 'Assets/column.png'), omitBackground: true });
console.log(`Wrote ${bundle}`);

// ---------- PNG (Windows, Linux) ----------

const svg = readFileSync(join(logos, 'basalt-app-icon.svg'), 'utf8');
const out = join(build, 'icon.png');
// About 9% padding so the hexagon sits inside the safe area Windows and Linux launchers expect.
await page.setContent(
  `<html><body style="margin:0;background:transparent"><div style="width:1024px;height:1024px;display:grid;place-items:center">${svg.replace(
    /width="512" height="512"/,
    'width="840" height="840"',
  )}</div></body></html>`,
);
await page.screenshot({ path: out, omitBackground: true });
await browser.close();
console.log(`Wrote ${out}`);
