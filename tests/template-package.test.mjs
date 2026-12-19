import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import {
  TEMPLATE_PACKAGE_SCHEMA, packageLimits, validatePackagePath, validateTemplatePackage,
  makeTemplatePackage, validateSourceClosure,
} from '../src/template-package.mjs';
import { createMotionComposition, createMotionLayer, motionToHtml, validateMotionComposition } from '../src/motion-composition.mjs';

const license = () => ({ name: 'CC0-1.0', author: 'EAC test author', url: 'https://creativecommons.org/publicdomain/zero/1.0/', redistributable: true });
const row = (path, content = '', role = 'asset', encoding = 'utf8') => ({ path, encoding, content, role, license: license() });
const source = (content = '<h1>Original EAC template</h1>', files = [], extra = {}) => ({
  title: 'Original package', profile: 'source', kind: 'website', entry: 'index.html',
  files: [row('index.html', content, 'entry'), ...files], provenance: { author: 'EAC', url: 'https://example.org/credits' },
  ...extra,
});
const change = (value, apply) => { const copy = structuredClone(value); apply(copy); return copy; };
const assertRejects = (cases, make = item => source(item)) => {
  for (const [name, input, pattern] of cases) assert.throws(() => makeTemplatePackage(make(input)), pattern, name);
};

test('the public schema, limits and builders produce independent normalized JSON', () => {
  assert.equal(TEMPLATE_PACKAGE_SCHEMA, 'eac-template-package/v1');
  assert.deepEqual(packageLimits, { requestBytes: 6291456, totalBytes: 4194304, files: 128, metadataBytes: 131072 });
  assert.equal(Object.isFrozen(packageLimits), true);
  const input = source('<h1>原创 🐟</h1>', [row('credits/LICENSE.txt', 'Original license', 'license')], {
    guides: [{ title: ' Guide ', text: 'Change the title.' }], prompts: [{ title: 'Prompt', text: 'Use a quiet blue.' }],
  });
  const original = structuredClone(input);
  const pkg = makeTemplatePackage(input);
  assert.deepEqual(input, original);
  assert.equal(pkg.files[0].bytes, Buffer.byteLength(input.files[0].content));
  assert.equal(pkg.files[0].sha256, createHash('sha256').update(input.files[0].content).digest('hex'));
  assert.deepEqual(pkg.dependencies, []);
  assert.equal(pkg.guides[0].title, 'Guide');
  assert.deepEqual(validateTemplatePackage(JSON.parse(JSON.stringify(pkg))), pkg);
  pkg.files[0].license.name = 'modified';
  pkg.provenance.author = 'modified';
  pkg.guides[0].text = 'modified';
  assert.deepEqual(input, original);
});

test('paths are portable relative files and reject traversal, Windows aliases and case collisions', () => {
  for (const path of ['index.html', 'assets/鱼.png', 'a'.repeat(236) + '.png']) assert.equal(validatePackagePath(path), path);
  for (const path of [
    '', '/index.html', '//host/share/file', 'C:/file.html', 'C:file.html', '\\host\\share', 'a\\b.html',
    '../index.html', './index.html', 'a/../index.html', 'a/./b', 'a//b', 'a/', 'a\u0000b', 'a\u0085b',
    'a:stream', 'CON', 'aux.txt', 'x/NuL.html', 'COM1.dat', 'lpt9', 'COM¹.png', 'CONIN$', 'CONOUT$.txt',
    'a.', 'a ', 'a /b', 'a</b', 'a?b', 'a*b', 'a|b', 'a'.repeat(241), 'bad\ud800',
  ]) assert.throws(() => validatePackagePath(path), /path|UTF-8/, JSON.stringify(path));
  const pkg = makeTemplatePackage(source());
  for (const path of ['index.html', 'INDEX.HTML', 'Index.Html']) {
    assert.throws(() => makeTemplatePackage(source('', [row(path, '')])), /duplicate|case-conflicting/);
  }
  assert.throws(() => makeTemplatePackage(source('', [row('folder', ''), row('Folder/file.png', '')])), /file\/directory/);
  assert.throws(() => validateTemplatePackage(change(pkg, p => { p.entry = 'INDEX.HTML'; })), /entry/);
});

test('declared bytes and sha256 are mandatory on validation and cannot conceal tampering', () => {
  const pkg = makeTemplatePackage(source());
  const cases = [
    [p => { delete p.files[0].bytes; }, /bytes mismatch/],
    [p => { delete p.files[0].sha256; }, /sha256 mismatch/],
    [p => { p.files[0].content += 'x'; }, /bytes mismatch/],
    [p => { p.files[0].content = p.files[0].content.replace('Original', 'Tampered'); }, /sha256 mismatch/],
    [p => { p.files[0].sha256 = '0'.repeat(64); }, /sha256 mismatch/],
    [p => { p.files[0].bytes = '37'; }, /bytes mismatch/],
  ];
  for (const [apply, pattern] of cases) assert.throws(() => validateTemplatePackage(change(pkg, apply)), pattern);
  assert.throws(() => makeTemplatePackage(source('', [ { ...row('asset.bin', ''), bytes: 1 } ])), /bytes mismatch/);
  assert.throws(() => makeTemplatePackage(source('', [ { ...row('asset.bin', ''), sha256: '0'.repeat(64) } ])), /sha256 mismatch/);
});

test('strict base64 and UTF-8 reject lossy or ambiguous encodings', () => {
  const data = Buffer.from([0, 1, 2, 254, 255]);
  const pkg = makeTemplatePackage(source('', [row('raster.bin', data.toString('base64'), 'asset', 'base64')]));
  assert.equal(pkg.files[1].bytes, data.length);
  assert.equal(pkg.files[1].sha256, createHash('sha256').update(data).digest('hex'));
  for (const content of ['Zg', 'Zg=', 'Zg===', 'Z g==', 'Zg==\n', 'Zh==', 'Zm9=', '____', '=AAA']) {
    assert.throws(() => makeTemplatePackage(source('', [row('bad.bin', content, 'asset', 'base64')])), /base64/, content);
  }
  assert.throws(() => makeTemplatePackage(source('\ud800')), /UTF-8/);
  assert.throws(() => makeTemplatePackage(source('', [row('bad.js', '/w==', 'asset', 'base64')])), /valid UTF-8/);
  assert.throws(() => makeTemplatePackage(source('', [row('bad.bin', 17)])), /string/);
  assert.throws(() => makeTemplatePackage(source('', [{ ...row('bad.bin', ''), encoding: 'hex' }])), /encoding/);
  const encodedEntry = row('index.html', Buffer.from('<h1>base64 source</h1>').toString('base64'), 'entry', 'base64');
  assert.equal(makeTemplatePackage(source('', [], { files: [encodedEntry] })).files[0].bytes, 22);
});

test('every packaged file needs explicit redistribution permission while local closure does not', () => {
  for (const badLicense of [undefined, {}, { name: 'CC0-1.0' }, { name: 'CC0-1.0', redistributable: false }, { name: 'unknown', redistributable: true }, { name: 'NOASSERTION', redistributable: true }, { name: '', redistributable: true }]) {
    assert.throws(() => makeTemplatePackage(source('', [{ ...row('preview.png', '', 'preview'), license: badLicense }])), /license|redistribution/);
  }
  const pkg = makeTemplatePackage(source('<img src="private.png">', [row('private.png', 'private original')]));
  const files = pkg.files.map(({ license: ignored, ...file }) => file);
  const before = structuredClone(files);
  assert.equal(validateSourceClosure({ entry: pkg.entry, files }), true);
  assert.deepEqual(files, before);
  assert.throws(() => validateTemplatePackage({ ...pkg, files }), /license/);
});

test('entry roles, kinds, schema and runtime dependency declarations are enforced', () => {
  const pkg = makeTemplatePackage(source());
  for (const [apply, pattern] of [
    [p => { p.schema = 'other/v1'; }, /schema/],
    [p => { p.profile = 'reference'; }, /profile/],
    [p => { p.kind = 'unknown'; }, /kind/],
    [p => { p.entry = 'missing.html'; }, /entry/],
    [p => { p.files[0].role = 'asset'; }, /entry/],
    [p => { p.dependencies = ['remote-runtime']; }, /runtime dependencies/],
    [p => { delete p.dependencies; }, /runtime dependencies/],
    [p => { p.composition = {}; }, /only supported in native/],
    [p => { p.surprise = true; }, /unsupported field/],
  ]) assert.throws(() => validateTemplatePackage(change(pkg, apply)), pattern);
  assert.equal(makeTemplatePackage(source('', [row('second.html', '', 'entry')])).entry, 'index.html');
  assert.throws(() => makeTemplatePackage(source('', [], { entry: 'index.js', files: [row('index.js', '', 'entry')] })), /entry extension/);
  for (const [entry, kind] of [['drawing.svg', 'image'], ['notes.md', 'document']]) {
    assert.equal(makeTemplatePackage(source('', [], { entry, kind, files: [row(entry, '', 'entry')] })).entry, entry);
  }
});

test('JSON validation rejects non-data values and never invokes input accessors', () => {
  let called = false;
  const accessor = source();
  Object.defineProperty(accessor, 'title', { enumerable: true, get() { called = true; return 'side effect'; } });
  assert.throws(() => makeTemplatePackage(accessor), /accessors/);
  assert.equal(called, false);
  for (const value of [NaN, Infinity, 1n, () => {}, new Date()]) {
    assert.throws(() => makeTemplatePackage(source('', [], { provenance: { value } })), /JSON/);
  }
  const cyclic = {}; cyclic.self = cyclic;
  assert.throws(() => makeTemplatePackage(source('', [], { provenance: cyclic })), /cyclic/);
});

test('decoded bytes, file count, metadata UTF-8 size and serialized JSON have distinct bounds', () => {
  const exact = Buffer.alloc(packageLimits.totalBytes).toString('base64');
  const pkg = makeTemplatePackage(source('', [row('payload.bin', exact, 'asset', 'base64')]));
  assert.equal(pkg.files[1].bytes, packageLimits.totalBytes);
  const oversized = Buffer.alloc(packageLimits.totalBytes + 1).toString('base64');
  assert.throws(() => makeTemplatePackage(source('', [row('payload.bin', oversized, 'asset', 'base64')])), /totalBytes/);
  assert.equal(makeTemplatePackage(source('', Array.from({ length: 127 }, (_, n) => row(`a${n}.bin`, '')))).files.length, 128);
  assert.throws(() => makeTemplatePackage(source('', Array.from({ length: 128 }, (_, n) => row(`a${n}.bin`, '')))), /128 files/);
  assert.throws(() => makeTemplatePackage(source('', [], { provenance: { note: '鱼'.repeat(44000) } })), /metadataBytes/);
  assert.throws(() => makeTemplatePackage(source('', [row('escaped.txt', '\u0000'.repeat(1100000))])), /requestBytes/);
});

test('native documents round-trip canonical HTML and reject customized or invalid compositions', () => {
  const composition = createMotionComposition();
  const layer = createMotionLayer('text', composition, 'title');
  layer.text = '</script><img src="https://example.org/escape"> 原创';
  composition.layers.push(layer);
  const html = motionToHtml(composition);
  const input = { title: 'Native original', profile: 'native', kind: 'motion', entry: 'motion.html', files: [row('motion.html', html, 'entry')], composition };
  const pkg = makeTemplatePackage(input);
  assert.deepEqual(pkg.composition, validateMotionComposition(composition));
  assert.equal(pkg.files[0].content, motionToHtml(pkg.composition));
  assert.deepEqual(validateTemplatePackage(JSON.parse(JSON.stringify(pkg))), pkg);
  assert.throws(() => validateSourceClosure({ entry: pkg.entry, files: pkg.files }), /dynamic JavaScript/);
  assert.throws(() => makeTemplatePackage({ ...input, files: [row('motion.html', html + '\n', 'entry')] }), /canonical motionToHtml/);
  assert.throws(() => makeTemplatePackage({ ...input, composition: { ...composition, duration: 121 } }), /120/);
  assert.throws(() => makeTemplatePackage({ ...input, entry: 'motion.svg', files: [row('motion.svg', html, 'entry')] }), /html entry/);
  const base64Entry = row('motion.html', Buffer.from(html).toString('base64'), 'entry', 'base64');
  assert.equal(makeTemplatePackage({ ...input, files: [base64Entry] }).files[0].bytes, Buffer.byteLength(html));
});

test('source closure traverses HTML, nested CSS imports and static JS imports without network access', () => {
  const pkg = makeTemplatePackage(source(`<!doctype html><html><head>
    <link rel="stylesheet" href="css/main.css"><script type="module" src="js/main.js"></script>
    </head><body><img src="img/photo.png" srcset="img/photo.png 1x, img/photo2.png 2x">
    <video poster="img/photo.png"></video><a href="https://example.org/reference">Credits</a>
    <svg><use href="#icon"></use></svg><button onclick="this.textContent='done'">Go</button></body></html>`, [
    row('css/main.css', '@import "nested/colors.css"; h1{background:url(../img/photo.png)}'),
    row('css/nested/colors.css', 'body{color:#123456;background-image:url("../../img/photo2.png")}'),
    row('js/main.js', 'import { label } from "./label.js"; document.getElementById("title").textContent = label;'),
    row('js/label.js', 'export { label } from "./copy.js";'),
    row('js/copy.js', 'export const label = "Original EAC template";'),
    row('img/photo.png', 'raster placeholder'), row('img/photo2.png', 'second raster placeholder'),
  ]));
  assert.equal(validateSourceClosure({ entry: pkg.entry, files: pkg.files }), true);
  const missing = pkg.files.filter(file => file.path !== 'js/copy.js');
  assert.throws(() => validateSourceClosure({ entry: pkg.entry, files: missing }), /missing static dependency.*js\/copy.js/);
  const wrongCase = pkg.files.map(file => file.path === 'img/photo.png' ? { ...file, path: 'img/Photo.png' } : file);
  assert.throws(() => validateSourceClosure({ entry: pkg.entry, files: wrongCase }), /missing static dependency/);
});

test('source closure rejects remote, absolute, encoded and incomplete runtime resources', () => {
  assertRejects([
    ['image', '<img src="https://example.org/x.png">', /remote or absolute/],
    ['protocol-relative', '<img src="//example.org/x.png">', /remote or absolute/],
    ['root-relative', '<script src="/app.js"></script>', /remote or absolute/],
    ['drive', '<img src="C:/private/x.png">', /remote or absolute/],
    ['file URL', '<img src="file:///private/x.png">', /remote or absolute/],
    ['encoded remote', '<img src="https%3A%2F%2Fexample.org/x.png">', /remote or absolute/],
    ['entity remote', '<img src="https&#58;//example.org/x.png">', /remote or absolute/],
    ['entity remote named', '<img src="https&colon;//example.org/x.png">', /remote or absolute/],
    ['escape', '<img src="%2e%2e/private.png">', /escapes package/],
    ['backslash', '<img src="a\\private.png">', /unsafe|absolute/],
    ['stylesheet', '<link rel="stylesheet" href="https://example.org/main.css">', /remote or absolute/],
    ['SVG use', '<svg><use href="https://example.org/icon.svg#icon"></use></svg>', /remote or absolute/],
    ['poster', '<video poster="https://example.org/frame.png"></video>', /remote or absolute/],
    ['srcset', '<img srcset="missing.png 1x, https://example.org/b.png 2x">', /missing static dependency/],
    ['CSS url', '<style>a{background:url(https://example.org/a.png)}</style>', /remote or absolute/],
    ['CSS import', '<style>@import "https://example.org/a.css";</style>', /remote or absolute/],
    ['CSS escaped url', '<style>a{background:u\\72l(https://example.org/a.png)}</style>', /remote or absolute/],
    ['bare module', '<script type="module">import "runtime-package";</script>', /packaged relative module/],
    ['missing module', '<script type="module">import "./missing.js";</script>', /missing static dependency/],
    ['base', '<base href="https://example.org/">', /document base/],
    ['refresh', '<meta http-equiv="refresh" content="0;url=https://example.org">', /navigation/],
    ['srcdoc', '<iframe srcdoc="<img src=x>"></iframe>', /document base/],
    ['plugin', '<object codebase="https://example.org/"></object>', /plugin/],
    ['form', '<form action="https://example.org/"></form>', /submission/],
  ]);
  assert.throws(() => makeTemplatePackage(source('<img srcset="local.png 1x, https://example.org/b.png 2x">', [row('local.png', '')])), /remote or absolute/);
});

test('dynamic or unresolvable JavaScript and CSS fail with a reason instead of claiming full JS verification', () => {
  const cases = [
    ['fetch', 'fetch("https://example.org/data")'], ['dynamic import', 'import("./part.js")'],
    ['XHR', 'new XMLHttpRequest()'], ['worker', 'new Worker("./worker.js")'],
    ['computed loader', 'window["fe" + "tch"]("https://example.org")'],
    ['escaped identifier', '\\u0066etch("https://example.org")'],
    ['element resource', 'document.createElement("script")'], ['resource assignment', 'node.src = "https://example.org/a.png"'],
    ['dynamic template', 'const value = `url(${remote})`;'], ['event request', 'navigator.sendBeacon("https://example.org", "x")'],
    ['eval', 'eval("fetch(1)")'], ['function', 'new Function("return 1")'],
    ['string timer', 'setTimeout("load()", 0)'], ['HTML injection', 'node.innerHTML = "<img src=x>"'],
    ['parenthesized string timer', 'setTimeout(("fetch(1)"), 0)'],
    ['worklet', 'CSS.paintWorklet.addModule("https://example.org/worklet.js")'],
    ['assigned resource', 'Object.assign(document.querySelector("img"), { src: "https://example.org/a.png" })'],
    ['dynamic font', 'new FontFace("custom", fontSource)'],
  ];
  for (const [name, js] of cases) assert.throws(() => makeTemplatePackage(source(`<script>${js}</script>`)), /dynamic|cannot be verified/, name);
  assert.throws(() => makeTemplatePackage(source('<style>a{background:url(var(--image))}</style>')), /dynamic|unparseable/);
  assert.throws(() => makeTemplatePackage(source('<script type="importmap">{"imports":{}}</script>')), /mapping/);
  assert.throws(() => makeTemplatePackage(source('<button onclick="fetch(\'https://example.org\')">Go</button>')), /dynamic JavaScript/);
  assert.throws(() => makeTemplatePackage(source('<a href="javascript:fetch(1)">Go</a>')), /active navigation/);
  assert.doesNotThrow(() => makeTemplatePackage(source('<script>// fetch("https://comment.invalid")\nconst note = "fetch is a word"; const scale = n => n * 2;</script>')));
  assert.doesNotThrow(() => makeTemplatePackage(source('<script>setTimeout(() => { document.getElementById("title").textContent = "Ready"; }, 0);</script>')));
});

test('referenced scripts, stylesheets and embedded documents are scanned even without file extensions', () => {
  assert.throws(() => makeTemplatePackage(source('<script src="boot"></script>', [row('boot', 'import "https://example.org/x.js";')])), /packaged relative module/);
  assert.throws(() => makeTemplatePackage(source('<link rel="stylesheet" href="theme">', [row('theme', 'h1{background:url(https://example.org/a.png)}')])), /remote or absolute/);
  assert.throws(() => makeTemplatePackage(source('<iframe src="frame"></iframe>', [row('frame', '<img src="https://example.org/a.png">')])), /remote or absolute/);
  assert.throws(() => makeTemplatePackage(source('<style>@import url("theme");</style>', [row('theme', '@import "https://example.org/next.css";')])), /remote or absolute/);
});

test('bounded raster data images and metadata links are allowed, executable data and Markdown remote images are refused', () => {
  const image = 'data:image/png;base64,AA==';
  const pkg = makeTemplatePackage(source(`<img src="${image}" srcset="${image} 1x"><style>p{background:url(${image})}</style><a href="https://example.org/license">License</a>`));
  assert.equal(pkg.provenance.url, 'https://example.org/credits');
  assertRejects([
    ['data SVG', '<img src="data:image/svg+xml;base64,PHN2Zy8+">', /raster data images/],
    ['data script', '<script src="data:text/javascript;base64,YQ=="></script>', /raster data images/],
    ['data CSS', '<link rel="stylesheet" href="data:text/css;base64,YQ==">', /raster data images/],
  ]);
  const md = (content, files = []) => source('', files, { kind: 'document', entry: 'notes.md', files: [row('notes.md', content, 'entry'), ...files] });
  assert.doesNotThrow(() => makeTemplatePackage(md('See [license](https://example.org/license).\n![preview](preview.png)', [row('preview.png', '')])));
  assert.throws(() => makeTemplatePackage(md('![preview](https://example.org/preview.png)')), /remote or absolute/);
  assert.throws(() => makeTemplatePackage(md('![preview][image]\n\n[image]: https://example.org/preview.png')), /remote or absolute/);
});

test('metadata accepts exactly its UTF-8 byte ceiling and rejects the next byte', () => {
  const baseline = makeTemplatePackage(source('', [], { provenance: { note: '' } }));
  const metadata = { ...baseline, files: baseline.files.map(({ content, ...file }) => file) };
  const remaining = packageLimits.metadataBytes - Buffer.byteLength(JSON.stringify(metadata));
  const input = source('', [], { provenance: { note: 'x'.repeat(remaining) } });
  assert.equal(makeTemplatePackage(input).provenance.note.length, remaining);
  input.provenance.note += 'x';
  assert.throws(() => makeTemplatePackage(input), /metadataBytes/);
  assert.throws(() => makeTemplatePackage(source('', [], { title: 'Title' + ' '.repeat(packageLimits.metadataBytes) })), /metadataBytes/);
});

test('HTML comment endings, raw script text and SVG URL attributes cannot hide dependencies', () => {
  const cases = [
    ['abrupt comment', '<!--><img src="https://example.org/remote.png">', /remote or absolute/],
    ['abrupt dash comment', '<!---><img src="https://example.org/remote.png">', /remote or absolute/],
    ['bang comment ending', '<!-- comment --!><img src="https://example.org/remote.png">', /remote or absolute/],
    ['script end tag attributes', '<script>const x=1;</script ignored><img src="https://example.org/remote.png"><script></script>', /ambiguous script closing/],
    ['script double escaping', '<script><!--<script>\n// </script>\nfetch("https://example.org");\n</script>', /script escaping/],
    ['SVG fill URL', '<svg><rect fill="url(https://example.org/paint.svg#color)"/></svg>', /remote or absolute/],
    ['SVG escaped fill URL', '<svg><rect fill="u\\72l(https://example.org/paint.svg#color)"/></svg>', /remote or absolute/],
    ['SVG xml base', '<svg xml:base="https://example.org/"><image href="a.png"/></svg>', /document base/],
    ['SVG animation URL', '<svg><image><set attributeName="href" to="https://example.org/a.png"/></image></svg>', /dynamic SVG resource/],
  ];
  assertRejects(cases);
  assert.doesNotThrow(() => makeTemplatePackage(source('<!-- <img src="https://example.org/comment.png"> --><h1>Local</h1>')));
});

test('CSS strings containing comment markers do not suppress later resource scans', () => {
  const css = 'p::before{content:"/*"}p{background:url(https://example.org/remote.png)}p::after{content:"*/"}';
  assert.throws(() => makeTemplatePackage(source(`<style>${css}</style>`)), /remote or absolute/);
  assert.doesNotThrow(() => makeTemplatePackage(source('<style>p::before{content:"/*"}p{color:blue}p::after{content:"*/"}</style>')));
  assert.throws(() => makeTemplatePackage(source('<style>/* comment */ @import url("https://example.org/remote.css");</style>')), /remote or absolute/);
});

// Execute only these fixed fixtures against in-memory API stubs. This establishes
// that JavaScript reaches the hidden call without opening a network connection.
function observedRequests(js) {
  const requests = [];
  const fetch = url => { requests.push(url); };
  const WebSocket = class { constructor(url) { requests.push(url); } };
  runInNewContext(js, { fetch, window: { fetch, WebSocket } }, { timeout: 1000 });
  return requests;
}

function rejectsSourceInput(input, pattern) {
  assert.throws(() => validateSourceClosure({ entry: input.entry || 'index.html', files: input.files }), pattern);
  assert.throws(() => makeTemplatePackage(input), pattern);
}

const lineTerminators = [['LF', '\n'], ['CRLF', '\r\n'], ['CR', '\r'], ['LS', '\u2028'], ['PS', '\u2029']];
for (const [name, separator] of lineTerminators) {
  test(`JavaScript line comments cannot hide calls after ${name}`, () => {
    const js = `// harmless comment${separator}fetch("https://example.invalid/hidden");`;
    assert.deepEqual(observedRequests(js), ['https://example.invalid/hidden']);
    rejectsSourceInput(source(`<script>${js}</script>`), /dynamic JavaScript.*fetch/);
  });
}

test('JavaScript line continuations preserve packaged module paths for every line terminator', () => {
  for (const [name, separator] of lineTerminators) {
    const js = `import "./par\\${separator}t.js";`;
    assert.doesNotThrow(() => makeTemplatePackage(source(`<script type="module">${js}</script>`, [row('part.js', 'export const label = "ready";')])), name);
    assert.doesNotThrow(() => makeTemplatePackage(source(`<script>// comment${separator}const label = "ready";</script>`)), name);
  }
});

const aliasCalls = [
  ['declaration', 'const {"fetch": send} = window; send("https://example.invalid/alias");'],
  ['escaped key', 'const {"\\u0066etch": send} = window; send("https://example.invalid/alias");'],
  ['assignment', 'let send; ({"fetch": send} = window); send("https://example.invalid/alias");'],
  ['function parameter', 'function invoke({"fetch": send}) { send("https://example.invalid/alias"); } invoke(window);'],
  ['arrow parameter', 'const invoke = ({"fetch": send}) => send("https://example.invalid/alias"); invoke(window);'],
  ['nested object', 'const {client: {"fetch": send}} = {client: window}; send("https://example.invalid/alias");'],
  ['array binding', 'const [{"fetch": send}] = [window]; send("https://example.invalid/alias");'],
  ['for-of binding', 'for (const {"fetch": send} of [window]) send("https://example.invalid/alias");'],
  ['catch binding', 'try { throw window; } catch ({"fetch": send}) { send("https://example.invalid/alias"); }'],
  ['method parameter', 'const invoke = { run({"fetch": send}) { send("https://example.invalid/alias"); } }; invoke.run(window);'],
  ['quoted method parameter', 'const invoke = { "run"({"fetch": send}) { send("https://example.invalid/alias"); } }; invoke.run(window);'],
  ['computed method parameter', 'const key = "run"; const invoke = { [key]({"fetch": send}) { send("https://example.invalid/alias"); } }; invoke.run(window);'],
  ['anonymous generator parameter', 'const invoke = function*({"fetch": send}) { send("https://example.invalid/alias"); }; invoke(window).next();'],
  ['computed key', 'const {["fe" + "tch"]: send} = window; send("https://example.invalid/alias");'],
  ['computed variable', 'const key = "fetch"; const {[key]: send} = window; send("https://example.invalid/alias");'],
  ['WebSocket constructor', 'const {"WebSocket": Socket} = window; new Socket("wss://example.invalid/alias");'],
];
for (const [name, js] of aliasCalls) {
  test(`string or computed property bindings cannot hide an API alias: ${name}`, () => {
    assert.deepEqual(observedRequests(js), [name === 'WebSocket constructor' ? 'wss://example.invalid/alias' : 'https://example.invalid/alias']);
    rejectsSourceInput(source(`<script>${js}</script>`), /JavaScript.*(?:binding|destructur)/);
  });
}

test('ordinary text and quoted data keys remain usable without extracting API aliases', () => {
  const examples = [
    'const note = "fetch"; const other = "WebSocket";',
    'const labels = {"fetch": "Fetch image", "WebSocket": "Connection"};',
    'const note = "{\\"fetch\\": send} = window";',
    'const labels = {"[": "fetch", "}": "WebSocket"};',
    'const config = {}; const {label = "fetch"} = config;',
    'function describe({labels = {"fetch": "Fetch image"}} = {}) { return labels; } describe();',
    'const describe = ({label = "WebSocket"} = {}) => label; describe();',
    'const labels = {"fetch": "Fetch image"}; const describe = value => value; describe(labels);',
  ];
  for (const js of examples) {
    assert.deepEqual(observedRequests(js), []);
    assert.doesNotThrow(() => makeTemplatePackage(source(`<script>${js}</script>`)), js);
  }
});

const unsupportedMimeInputs = [
  ['extensionless script', '<script src="boot"></script>', [row('boot', 'document.body.dataset.ready = "yes";')]],
  ['extensionless stylesheet', '<link rel="stylesheet" href="theme">', [row('theme', 'body{color:red}')]],
  ['cjs script', '<script src="boot.cjs"></script>', [row('boot.cjs', 'document.body.dataset.ready = "yes";')]],
  ['extensionless module import', '<script type="module">import "./part";</script>', [row('part', 'export const label = "ready";')]],
  ['cjs module import', '<script type="module">import "./part.cjs";</script>', [row('part.cjs', 'export const label = "ready";')]],
  ['extensionless CSS import', '<style>@import url("theme");</style>', [row('theme', 'body{color:red}')]],
  ['nested CSS import', '<link rel="stylesheet" href="main.css">', [row('main.css', '@import "theme";'), row('theme', 'body{color:red}')]],
  ['module preload', '<link rel="modulepreload" href="boot">', [row('boot', 'export const label = "ready";')]],
  ['SVG script href', '<svg><script href="boot"></script></svg>', [row('boot', 'const label = "ready";')]],
  ['SVG script xlink href', '<svg><script xlink:href="boot.cjs"></script></svg>', [row('boot.cjs', 'const label = "ready";')]],
];
for (const [name, markup, files] of unsupportedMimeInputs) {
  test(`source closure rejects resources the server cannot provide with an executable MIME: ${name}`, () => {
    rejectsSourceInput(source(markup, files), /(?:script|stylesheet).*MIME/);
  });
}

test('supported script and CSS MIME paths keep SVG paints, inline styles and other assets intact', () => {
  const pkg = makeTemplatePackage(source(`<link rel="stylesheet" href="main.CSS"><script src="boot.JS"></script>
    <script type="module" src="main.mjs"></script><svg><rect fill="url(paint.svg#color)" style="stroke:red"/></svg>
    <style>.sample{background:url(texture);color:blue}</style>`, [
    row('main.CSS', '@import "nested/colors.css"; .sample{background:url(texture)}'),
    row('nested/colors.css', '.sample{color:green}'),
    row('boot.JS', 'document.body.dataset.ready = "yes";'),
    row('main.mjs', 'import { label } from "./part.js"; document.body.dataset.label = label;'),
    row('part.js', 'export const label = "ready";'),
    row('paint.svg', '<svg><style>rect{fill:url(#color)}</style><linearGradient id="color"></linearGradient></svg>'),
    row('texture', 'opaque asset bytes'),
  ]));
  assert.equal(validateSourceClosure({ entry: pkg.entry, files: pkg.files }), true);
});
