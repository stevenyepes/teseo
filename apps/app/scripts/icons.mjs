// Draws the Teseo icon (an orienteering course: start triangle, control circle, finish
// double circle, on faint contours) and renders every PNG that app.json points to.
// Colours come from src/theme/colors.ts (band, contour, course). Needs rsvg-convert.
// Run from apps/app: node scripts/icons.mjs
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const light = { band: '#FFF6DE', contour: 'rgba(199, 154, 107, 0.45)', course: '#A1246F' };
const dark = { band: '#10140F', contour: 'rgba(124, 144, 98, 0.38)', course: '#F07BC0' };

const src = 'assets/icon-src';
const out = 'assets/images';
const ios = 'assets/expo.icon/Assets';

// The course runs on the diagonal, from start (lower left) to finish (upper right).
const T = [280, 744]; // start triangle centroid
const M = [512, 512]; // control circle
const F = [744, 280]; // finish double circle
const u = [Math.SQRT1_2, -Math.SQRT1_2];
const at = ([x, y], d) => [x + u[0] * d, y + u[1] * d].map((n) => n.toFixed(1));

function line(a, b) {
  return `<line x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}"/>`;
}

function triangle([cx, cy], side) {
  const r = side / Math.sqrt(3); // centroid to vertex
  const b = r / 2; // centroid to base
  return `<path d="M${cx} ${cy - r} L${cx + side / 2} ${cy + b} L${cx - side / 2} ${cy + b} Z"/>`;
}

/** The course itself. `small` drops the middle control and thickens strokes for favicons. */
function mark(color, { small = false } = {}) {
  if (small) {
    const s = 56;
    return `<g fill="none" stroke="${color}" stroke-width="${s}" stroke-linecap="round" stroke-linejoin="round">
  ${triangle([296, 728], 270)}
  ${line(at([296, 728], 78 + s / 2 + 60), at([724, 300], -(170 + s / 2 + 60)))}
  <circle cx="724" cy="300" r="170"/>
  <circle cx="724" cy="300" r="58"/>
</g>`;
  }
  const w = 36;
  const gap = 26;
  return `<g transform="translate(-4 23)" fill="none" stroke="${color}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round">
  ${line(at(T, 52 + w / 2 + gap), at(M, -(58 + w / 2 + gap)))}
  ${line(at(M, 58 + w / 2 + gap), at(F, -(100 + 32 / 2 + gap)))}
  ${triangle(T, 180)}
  <circle cx="${M[0]}" cy="${M[1]}" r="58"/>
  <g stroke-width="32">
    <circle cx="${F[0]}" cy="${F[1]}" r="100"/>
    <circle cx="${F[0]}" cy="${F[1]}" r="56"/>
  </g>
</g>`;
}

function contours(color) {
  return `<g fill="none" stroke="${color}" stroke-width="10">
  <path d="M-20 300 C180 220 300 380 520 300 S860 180 1050 260"/>
  <path d="M-20 420 C200 340 330 500 560 420 S880 300 1050 380"/>
  <path d="M-20 640 C160 580 360 720 600 640 S900 560 1050 620"/>
  <path d="M-20 780 C220 720 400 860 640 780 S920 700 1050 760"/>
</g>`;
}

const svg = (body, size = 1024) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 1024 1024">\n${body}\n</svg>\n`;
const bg = (color) => `<rect width="1024" height="1024" fill="${color}"/>`;
// Android adaptive icons crop to a 66 dp circle of a 108 dp canvas, so the foreground shrinks to fit.
const safe = (body) => `<g transform="translate(512 512) scale(0.66) translate(-512 -512)">${body}</g>`;

const files = {
  'icon.svg': svg([bg(light.band), contours(light.contour), mark(light.course)].join('\n')),
  'icon-dark.svg': svg([bg(dark.band), contours(dark.contour), mark(dark.course)].join('\n')),
  'mark.svg': svg(mark(light.course)),
  'mark-dark.svg': svg(mark(dark.course)),
  'contours.svg': svg(contours(light.contour)),
  'android-foreground.svg': svg(safe(mark(light.course))),
  'android-background.svg': svg([bg(light.band), contours(light.contour)].join('\n')),
  'android-monochrome.svg': svg(safe(mark('#FFFFFF'))),
  'favicon.svg': svg(`<rect width="1024" height="1024" rx="229" fill="${light.band}"/>\n${mark(light.course, { small: true })}`),
};

mkdirSync(src, { recursive: true });
for (const [name, body] of Object.entries(files)) writeFileSync(join(src, name), body);

function png(name, file, size) {
  execFileSync('rsvg-convert', ['-w', String(size), '-h', String(size), '-o', file, join(src, name)]);
}

png('icon.svg', join(out, 'icon.png'), 1024);
png('android-foreground.svg', join(out, 'android-icon-foreground.png'), 512);
png('android-background.svg', join(out, 'android-icon-background.png'), 512);
png('android-monochrome.svg', join(out, 'android-icon-monochrome.png'), 432);
png('favicon.svg', join(out, 'favicon.png'), 48);
png('mark.svg', join(out, 'splash-icon.png'), 512);
png('mark-dark.svg', join(out, 'splash-icon-dark.png'), 512);

// iOS Icon Composer layers: the fill comes from icon.json, the art from these SVGs.
writeFileSync(join(ios, 'mark.svg'), files['mark.svg']);
writeFileSync(join(ios, 'contours.svg'), files['contours.svg']);

console.log('Icons written to', out, 'and', ios);
