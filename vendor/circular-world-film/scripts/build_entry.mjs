#!/usr/bin/env node
/**
 * Build the renderable entry HTML for the circular-world-film template.
 *
 * The EAC renderer loads a template entry straight from disk, so the page must be
 * self-contained: the authoritative timeline and the asset map are inlined at build
 * time. This script never invents timing data — it copies `assets/timeline.json`
 * verbatim and only decides which image files back each scene.
 *
 * Usage (from the template directory):
 *   node scripts/build_entry.mjs                # demo assets (frames from the approved film)
 *   node scripts/build_entry.mjs --mode project # project assets (clean stills + real overlays)
 *
 * Output: templates/entry.html
 */

import { readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const modeIndex = args.indexOf('--mode');
const MODE = modeIndex >= 0 ? args[modeIndex + 1] : 'demo';

if (!['demo', 'project'].includes(MODE)) {
  console.error(`unknown mode: ${MODE} (expected demo or project)`);
  process.exit(1);
}

const timelinePath = resolve(ROOT, 'assets/timeline.json');
const sourcePath = resolve(ROOT, 'templates/film-template.html');
/* The entry must live at the template root, not in templates/: the renderer serves
   assets relative to the entry's own directory and refuses paths outside it, so
   assets/demo/... and images/... are only reachable from ROOT. */
const outputPath = resolve(ROOT, 'entry.html');

for (const [label, path] of [['timeline', timelinePath], ['template', sourcePath]]) {
  if (!existsSync(path)) {
    console.error(`missing ${label}: ${path}`);
    process.exit(1);
  }
}

const timeline = JSON.parse(readFileSync(sourcePath === null ? '' : timelinePath, 'utf8'));
const template = readFileSync(sourcePath, 'utf8');

/** Scene ids in canonical order, taken from the timeline itself. */
const sceneIds = [];
for (const shot of timeline.shots) {
  if (!sceneIds.includes(shot.scene_id)) sceneIds.push(shot.scene_id);
}

const assetMap = {};
const fills = {};
const missing = [];
const fillPath = resolve(ROOT, MODE === 'demo' ? 'assets/demo/fill.json' : 'assets/fill.json');

if (existsSync(fillPath)) Object.assign(fills, JSON.parse(readFileSync(fillPath, 'utf8')));
else {
  console.error(`missing closing fill colours: ${fillPath}`);
  console.error('run `python scripts/sample_fill.py' + (MODE === 'demo' ? '' : ' --mode project') + '` first');
  process.exit(1);
}

if (MODE === 'demo') {
  const demoDir = resolve(ROOT, 'assets/demo');
  for (const sceneId of sceneIds) {
    const file = resolve(demoDir, `${sceneId}.jpg`);
    if (existsSync(file)) assetMap[sceneId] = `assets/demo/${sceneId}.jpg`;
    else missing.push(sceneId);
  }
} else {
  const imageDir = resolve(ROOT, 'images');
  for (const sceneId of sceneIds) {
    const candidates = [`${sceneId}.png`, `${sceneId}.jpg`, `${sceneId}.jpeg`];
    const hit = candidates.find((name) => existsSync(resolve(imageDir, name)));
    if (hit) assetMap[sceneId] = `images/${hit}`;
    else missing.push(sceneId);
  }
}

if (missing.length) {
  console.error(`missing source images for ${missing.length} scene(s): ${missing.join(', ')}`);
  console.error(MODE === 'demo'
    ? 'run `python scripts/extract_demo_frames.py` first'
    : 'place clean stills in images/sceneNN.png before building');
  process.exit(1);
}

/* In demo mode the frames for shots 15-37 come from the approved film and already
   contain the approved typography. Rendering the transparent overlay on top of them
   would print the text twice, so those shots are listed for the page to skip. */
const demoTypedShots = [];
if (MODE === 'demo') {
  for (const shot of timeline.shots) {
    if (shot.typography && shot.typography.overlay) demoTypedShots.push(shot.shot);
  }
}

const replaceOnce = (haystack, needle, value, label) => {
  const index = haystack.indexOf(needle);
  if (index < 0) {
    console.error(`template is missing the ${label} placeholder (${needle})`);
    process.exit(1);
  }
  return haystack.slice(0, index) + value + haystack.slice(index + needle.length);
};

let html = template;
html = replaceOnce(html, '__TIMELINE_JSON__', JSON.stringify(timeline), 'timeline');
html = replaceOnce(html, '__ASSET_MAP__', JSON.stringify(assetMap), 'asset map');
html = replaceOnce(html, '__DEMO_TYPED_SHOTS__', JSON.stringify(demoTypedShots), 'typed-shot list');
/* Demo frames are cut from the approved film, so they already carry the reference
   grain. Project stills are clean and need the grain layer active. */
html = replaceOnce(html, '__SOURCE_HAS_GRAIN__', MODE === 'demo' ? 'true' : 'false', 'grain-source flag');
html = replaceOnce(html, '__FILL_MAP__', JSON.stringify(fills), 'closing fill map');

writeFileSync(outputPath, html, 'utf8');

const kb = (Buffer.byteLength(html, 'utf8') / 1024).toFixed(1);
console.log(`built ${outputPath} (${kb} KB)`);
console.log(`  mode: ${MODE}`);
console.log(`  scenes: ${sceneIds.length}`);
console.log(`  fps/duration: ${timeline.fps} fps / ${timeline.duration_s}s / ${timeline.total_frames} frames`);
console.log(`  shots: ${timeline.logical_shots}, hard cuts: ${timeline.transition}`);
if (MODE === 'demo') console.log(`  shots with baked-in type (overlay skipped): ${demoTypedShots.length}`);
