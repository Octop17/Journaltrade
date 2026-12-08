'use strict';
/**
 * Static checks of the HTML files (no browser): they find broken links between
 * Index.html and App.html, and basic accessibility mistakes, before deployment.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createHarness, SRC_DIR } = require('./helpers/harness');

const read = (file) => fs.readFileSync(path.join(SRC_DIR, file), 'utf8');
const INDEX = read('Index.html');
const APP = read('App.html');
const STYLES = read('Styles.html');

function scriptBody(html) {
  const blocks = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert.equal(blocks.length, 1, 'App.html has exactly one <script> block');
  return blocks[0][1];
}

test('Code.gs exposes the functions that the browser and the template call', () => {
  const h = createHarness();
  for (const name of ['doGet', 'doPost', 'include', 'api', 'getImageData', 'fetchMarketOHLC', 'setupJournal']) {
    assert.equal(typeof h.gas[name], 'function', name);
    assert.ok(!name.endsWith('_'), name + ' must not end with _ (private functions are hidden from google.script.run)');
  }
});

test('App.html: the script compiles and has the analytics markers', () => {
  const body = scriptBody(APP);
  assert.doesNotThrow(() => new vm.Script(body, { filename: 'App.html' }));
  assert.ok(APP.includes('/* @@ANALYTICS:START */'));
  assert.ok(APP.includes('/* @@ANALYTICS:END */'));
});

test('App.html never writes HTML from data (no innerHTML, no eval)', () => {
  const body = scriptBody(APP);
  assert.doesNotMatch(body, /\.innerHTML\s*=|insertAdjacentHTML|outerHTML\s*=/);
  assert.doesNotMatch(body, /\beval\s*\(|new Function\s*\(/);
});

test('Index.html loads Styles, Lightweight Charts v5 and then App', () => {
  const styles = INDEX.indexOf("<?!= include('Styles'); ?>");
  const chartLib = INDEX.indexOf('https://unpkg.com/lightweight-charts@5/dist/lightweight-charts.standalone.production.js');
  const app = INDEX.indexOf("<?!= include('App'); ?>");
  assert.ok(styles > 0 && styles < INDEX.indexOf('</head>'), 'Styles in <head>');
  assert.ok(chartLib > 0, 'chart library tag');
  assert.ok(app > chartLib, 'App after the chart library');
});

test('every element ID that App.html uses exists in Index.html, and IDs are unique', () => {
  const ids = [...INDEX.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
  const duplicates = ids.filter((id, i) => ids.indexOf(id) !== i);
  assert.deepEqual(duplicates, [], 'duplicate IDs');
  const used = new Set([...APP.matchAll(/(?:byId|setText|setSum|setSeg|fillList)\('([^']+)'/g)].map((m) => m[1]));
  assert.ok(used.size > 60, 'the check finds the IDs (' + used.size + ')');
  const fieldInputs = [...APP.matchAll(/:\s*'(f-[a-z]+|image-url)'/g)].map((m) => m[1]);
  fieldInputs.forEach((id) => used.add(id));
  const missing = [...used].filter((id) => !ids.includes(id));
  assert.deepEqual(missing, [], 'IDs used in App.html but missing in Index.html');
});

test('every data-action in Index.html has a handler in App.html', () => {
  const actions = new Set([...INDEX.matchAll(/data-action="([^"]+)"/g)].map((m) => m[1]));
  const handlers = new Set([...APP.matchAll(/'([a-z-]+)':\s*function/g)].map((m) => m[1]));
  const missing = [...actions].filter((a) => !handlers.has(a));
  assert.deepEqual(missing, [], 'actions without handlers');
});

test('every input, select and textarea has a label', () => {
  const controls = [...INDEX.matchAll(/<(input|select|textarea)\b[^>]*\bid="([^"]+)"[^>]*>/g)];
  assert.ok(controls.length >= 12);
  for (const m of controls) {
    const id = m[2];
    const hasFor = INDEX.includes('for="' + id + '"');
    const hasAria = /aria-label="/.test(m[0]);
    const before = INDEX.slice(0, m.index);
    const wrapped = before.lastIndexOf('<label') > before.lastIndexOf('</label>');
    assert.ok(hasFor || hasAria || wrapped, 'control #' + id + ' has no label');
  }
});

test('icon-only buttons have an aria-label; images have alt text', () => {
  const iconButtons = [...INDEX.matchAll(/<button\b[^>]*class="[^"]*\b(icon-btn|fab)\b[^"]*"[^>]*>/g)];
  assert.ok(iconButtons.length >= 8);
  for (const m of iconButtons) assert.match(m[0], /aria-label="[^"]+"/, m[0]);
  for (const m of INDEX.matchAll(/<img\b[^>]*>/g)) assert.match(m[0], /\balt="/, m[0]);
  for (const m of INDEX.matchAll(/<svg\b[^>]*>/g)) assert.match(m[0], /aria-hidden="true"/, 'decorative SVG: ' + m[0].slice(0, 60));
});

test('dialogs have a name, and the toggle groups use aria-pressed', () => {
  for (const m of INDEX.matchAll(/<dialog\b[^>]*>/g)) assert.match(m[0], /aria-labelledby="[^"]+"/, m[0]);
  for (const m of INDEX.matchAll(/<button\b[^>]*data-(category|status|tf|value)="[^"]+"[^>]*>/g)) {
    assert.match(m[0], /aria-pressed="(true|false)"/, m[0]);
  }
});

test('Styles.html keeps a visible focus ring and 44 px controls', () => {
  assert.match(STYLES, /^<style>/);
  assert.match(STYLES, /:focus-visible\s*\{\s*outline:\s*2px solid/);
  assert.doesNotMatch(STYLES, /outline:\s*(none|0)\b/, 'never remove the focus outline');
  assert.match(STYLES, /--control:\s*44px/);
  assert.match(STYLES, /\.segmented button\s*\{[^}]*min-height:\s*var\(--control\)/);
  assert.match(STYLES, /--r-panel:\s*10px/);
  assert.match(STYLES, /--r-control:\s*6px/);
});

test('appsscript.json: V8, private web app (execute as me, only myself)', () => {
  const manifest = JSON.parse(read('appsscript.json'));
  assert.equal(manifest.runtimeVersion, 'V8');
  assert.equal(manifest.webapp.executeAs, 'USER_DEPLOYING');
  assert.equal(manifest.webapp.access, 'MYSELF');
  assert.equal(manifest.timeZone, 'Asia/Makassar');
  assert.ok(manifest.oauthScopes.includes('https://www.googleapis.com/auth/script.external_request'));
});
