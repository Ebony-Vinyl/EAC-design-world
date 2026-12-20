import { createHash } from 'node:crypto';
import { motionToHtml, validateMotionComposition } from './motion-composition.mjs';

export const TEMPLATE_PACKAGE_SCHEMA = 'eac-template-package/v1';
export const packageLimits = Object.freeze({ requestBytes: 6 * 1024 * 1024, totalBytes: 4 * 1024 * 1024, files: 128, metadataBytes: 128 * 1024 });
const roles = new Set(['entry', 'asset', 'guide', 'prompt', 'license', 'preview']);
const kinds = new Set(['website', 'motion', 'deck', 'document', 'image']);
const has = (object, key) => Object.hasOwn(object, key);
const fail = message => { throw new Error(`Template package: ${message}`); };
const object = (value, label) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(`${label} must be a JSON object`);
  return value;
};
const fields = (value, allowed, label) => {
  object(value, label);
  for (const key of Object.keys(value)) if (!allowed.includes(key)) fail(`${label} has unsupported field ${key}`);
};
const text = (value, label, { empty = false } = {}) => {
  if (typeof value !== 'string' || (!empty && !value.trim())) fail(`${label} must be ${empty ? 'a' : 'a nonempty'} string`);
  return value;
};
const utf8 = (value, label) => {
  text(value, label, { empty: true });
  const bytes = Buffer.from(value, 'utf8');
  if (bytes.toString('utf8') !== value) fail(`${label} must round-trip through UTF-8 (no lone surrogates)`);
  return bytes;
};

// Accept JSON data only, without invoking getters/toJSON or sharing mutable input.
function cloneJson(value, omitUndefined = false, ancestors = new Set(), depth = 0) {
  if (depth > 64) fail('JSON nesting exceeds 64 levels');
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    if (value.length > packageLimits.requestBytes) fail('JSON exceeds requestBytes (6 MiB)');
    return value;
  }
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (!value || typeof value !== 'object') fail('all values must be finite JSON data');
  if (ancestors.has(value)) fail('cyclic JSON is not supported');
  const array = Array.isArray(value);
  if (!array && ![Object.prototype, null].includes(Object.getPrototypeOf(value))) fail('only plain JSON objects are supported');
  if (Object.getOwnPropertySymbols(value).length) fail('symbol keys are not JSON');
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const result = array ? [] : {};
  ancestors.add(value);
  if (array && (Object.keys(value).length !== value.length || Object.keys(value).some((key, index) => key !== String(index)))) fail('sparse or extended arrays are not JSON arrays');
  for (const key of Object.keys(descriptors)) {
    if (array && key === 'length') continue;
    const descriptor = descriptors[key];
    if (!has(descriptor, 'value') || !descriptor.enumerable) fail('accessors and hidden properties are not JSON');
    if (omitUndefined && descriptor.value === undefined && !array) continue;
    Object.defineProperty(result, key, { value: cloneJson(descriptor.value, omitUndefined, ancestors, depth + 1), enumerable: true, writable: true, configurable: true });
  }
  ancestors.delete(value);
  return result;
}

export function validatePackagePath(value) {
  if (typeof value !== 'string' || !value.length || value.length > 240) fail('path must contain 1..240 characters');
  utf8(value, 'path');
  if (/[\\:\x00-\x1f\x7f-\x9f<>"|?*]/u.test(value) || value.startsWith('/')) fail(`unsafe path: ${value}`);
  for (const segment of value.split('/')) {
    if (!segment || segment === '.' || segment === '..' || /[ .]$/.test(segment)) fail(`unsafe path segment: ${value}`);
    const stem = segment.split('.')[0].replace(/[ .]+$/g, '');
    if (/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]|conin\$|conout\$)$/i.test(stem)) fail(`Windows reserved path: ${value}`);
  }
  return value;
}

function base64(value, label) {
  text(value, label, { empty: true });
  if (value.length % 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) fail(`${label} must be canonical base64`);
  const result = Buffer.from(value, 'base64');
  if (result.toString('base64') !== value) fail(`${label} has noncanonical base64 padding bits`);
  return result;
}
function decodeFile(row) {
  if (row.encoding === 'utf8') return utf8(row.content, `file ${row.path} content`);
  if (row.encoding === 'base64') return base64(row.content, `file ${row.path} content`);
  fail(`file ${row.path} encoding must be utf8 or base64`);
}
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const pathKey = value => value.normalize('NFC').toLowerCase();
const extension = value => /\.([^./]+)$/.exec(value)?.[1].toLowerCase() || '';
const byteLength = value => Buffer.byteLength(JSON.stringify(value), 'utf8');

function validateLicense(value, path) {
  fields(value, ['name', 'author', 'url', 'redistributable'], `license for ${path}`);
  const name = text(value.name, `license name for ${path}`).trim();
  if (/^(?:unknown\b|unspecified\b|unlicensed\b|noassertion$|none$|n\/a$|未知|不明|未授权|未声明|未指定|待确认)/i.test(name)) fail(`file ${path} has an unknown license`);
  if (value.redistributable !== true) fail(`file ${path} license must explicitly allow redistribution`);
  const result = { name, redistributable: true };
  for (const key of ['author', 'url']) if (has(value, key)) result[key] = text(value[key], `license ${key} for ${path}`, { empty: true }).trim();
  return result;
}
function notes(value, label) {
  if (!Array.isArray(value)) fail(`${label} must be an array`);
  return value.map(row => {
    fields(row, ['title', 'text'], label);
    return { title: text(row.title, `${label} title`).trim(), text: text(row.text, `${label} text`, { empty: true }) };
  });
}

export function validateTemplatePackage(value) {
  const input = cloneJson(value);
  if (byteLength(input) > packageLimits.requestBytes) fail('JSON exceeds requestBytes (6 MiB)');
  fields(input, ['schema', 'profile', 'title', 'kind', 'entry', 'files', 'provenance', 'guides', 'prompts', 'dependencies', 'composition'], 'package');
  if (input.schema !== TEMPLATE_PACKAGE_SCHEMA) fail('unsupported schema');
  if (!['native', 'source'].includes(input.profile)) fail('profile must be native or source');
  if (!kinds.has(input.kind)) fail('unsupported kind');
  if (!Array.isArray(input.dependencies) || input.dependencies.length) fail('runtime dependencies must be an empty array; source packages promise self-contained content');
  if (!Array.isArray(input.files) || !input.files.length || input.files.length > packageLimits.files) fail('files must contain 1..128 files');
  // Composition is native document content, not descriptive metadata. Its canonical
  // HTML is included in totalBytes; both copies count toward requestBytes. Measure
  // supplied metadata before normalization, so padding cannot bypass its ceiling.
  const { composition: document, ...metadata } = input;
  metadata.files = input.files.map(row => { object(row, 'file'); const { content, ...info } = row; return info; });
  if (byteLength(metadata) > packageLimits.metadataBytes) fail('metadata exceeds metadataBytes (128 KiB)');
  const entry = validatePackagePath(input.entry);
  if (!['html', 'svg', 'md'].includes(extension(entry))) fail('entry extension must be html, svg or md');
  const paths = new Map(), decoded = new Map();
  let total = 0;
  const files = input.files.map(row => {
    fields(row, ['path', 'encoding', 'content', 'bytes', 'sha256', 'role', 'license'], 'file');
    const path = validatePackagePath(row.path), key = pathKey(path);
    if (paths.has(key)) fail(`duplicate or case-conflicting file path: ${path}`);
    paths.set(key, path);
    if (!roles.has(row.role)) fail(`file ${path} has unsupported role`);
    const bytes = decodeFile(row);
    if (!Number.isSafeInteger(row.bytes) || row.bytes < 0 || row.bytes !== bytes.length) fail(`file ${path} bytes mismatch`);
    if (typeof row.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(row.sha256) || digest(bytes) !== row.sha256.toLowerCase()) fail(`file ${path} sha256 mismatch`);
    total += bytes.length;
    if (total > packageLimits.totalBytes) fail('decoded files exceed totalBytes (4 MiB)');
    decoded.set(path, bytes);
    return { path, encoding: row.encoding, content: row.content, bytes: row.bytes, sha256: row.sha256.toLowerCase(), role: row.role, license: validateLicense(row.license, path) };
  });
  for (const path of paths.keys()) {
    const segments = path.split('/');
    for (let end = 1; end < segments.length; end++) if (paths.has(segments.slice(0, end).join('/'))) fail(`file/directory path conflict: ${path}`);
  }
  const entryFile = files.find(row => row.path === entry);
  if (!entryFile || entryFile.role !== 'entry') fail('entry must exactly name an existing file with role entry');
  const result = { schema: TEMPLATE_PACKAGE_SCHEMA, profile: input.profile, title: text(input.title, 'title').trim(), kind: input.kind, entry, files, provenance: object(input.provenance, 'provenance') };
  for (const key of ['guides', 'prompts']) if (has(input, key)) result[key] = notes(input[key], key);
  result.dependencies = [];
  if (input.profile === 'native') {
    if (extension(entry) !== 'html') fail('native packages require an html entry');
    result.composition = validateMotionComposition(input.composition);
    if (!decoded.get(entry).equals(Buffer.from(motionToHtml(result.composition), 'utf8'))) fail('native entry bytes must exactly match canonical motionToHtml(composition)');
  } else if (has(input, 'composition')) fail('composition is only supported in native packages');
  if (result.profile === 'source') validateSourceClosure({ entry, files });
  else scanFiles(result, decoded);
  return result;
}

// Local copies do not imply redistribution rights. This entry point deliberately
// performs no license check; only package validation makes that separate promise.
export function validateSourceClosure(value) {
  const input = cloneJson(value);
  fields(input, ['entry', 'files'], 'source closure input');
  const entry = validatePackagePath(input.entry);
  if (!['html', 'svg', 'md'].includes(extension(entry))) fail('source entry extension must be html, svg or md');
  if (!Array.isArray(input.files) || !input.files.length || input.files.length > packageLimits.files) fail('source closure requires 1..128 files');
  const decoded = new Map(), keys = new Set();
  let total = 0;
  for (const row of input.files) {
    object(row, 'source file');
    const path = validatePackagePath(row.path), key = pathKey(path);
    if (keys.has(key)) fail(`duplicate or case-conflicting file path: ${path}`);
    keys.add(key);
    const bytes = decodeFile(row);
    total += bytes.length;
    if (total > packageLimits.totalBytes) fail('decoded files exceed totalBytes (4 MiB)');
    decoded.set(path, bytes);
  }
  if (!decoded.has(entry)) fail('source entry must name an existing file');
  for (const path of keys) {
    const segments = path.split('/');
    for (let end = 1; end < segments.length; end++) if (keys.has(segments.slice(0, end).join('/'))) fail(`file/directory path conflict: ${path}`);
  }
  scanFiles({ profile: 'source', entry, files: input.files }, decoded);
  return true;
}

export function makeTemplatePackage(value) {
  const input = cloneJson(value, true);
  object(input, 'package input');
  input.schema = TEMPLATE_PACKAGE_SCHEMA;
  if (!has(input, 'provenance')) input.provenance = {};
  if (!has(input, 'dependencies')) input.dependencies = [];
  if (Array.isArray(input.files)) input.files = input.files.map(row => {
    object(row, 'file');
    const bytes = decodeFile(row);
    return { ...row, bytes: has(row, 'bytes') ? row.bytes : bytes.length, sha256: has(row, 'sha256') ? row.sha256 : digest(bytes) };
  });
  return validateTemplatePackage(input);
}

// This is a conservative static-closure check, not a proof of arbitrary JavaScript
// behavior or an execution sandbox. Unresolved/dynamic loading is refused; callers
// must retain preview isolation. No content is executed, fetched or read from disk.
function scanFiles(pkg, decoded) {
  const pending = [], visited = new Set();
  const enqueue = (path, mode) => {
    if (pkg.profile === 'native' && path === pkg.entry) return;
    if (mode && mode !== 'asset' && !visited.has(`${path}\0${mode}`)) { visited.add(`${path}\0${mode}`); pending.push({ path, mode }); }
  };
  const resource = (from, raw, mode = 'asset') => {
    let reference = text(raw, `resource in ${from}`).trim();
    if (/[\x00-\x1f\x7f-\x9f\\]/u.test(reference)) fail(`unsafe or dynamic resource reference in ${from}: ${reference}`);
    if (/^data:/i.test(reference)) {
      const image = /^data:image\/(?:png|jpeg|webp|gif|avif);base64,([A-Za-z0-9+/=]+)$/i.exec(reference);
      if (mode !== 'asset' || !image || base64(image[1], `data image in ${from}`).length > packageLimits.totalBytes) fail(`only bounded base64 raster data images are allowed in ${from}`);
      return;
    }
    reference = reference.split(/[?#]/, 1)[0];
    if (!reference) return; // Local fragment identifiers do not load another file.
    try { reference = decodeURIComponent(reference); } catch { fail(`invalid URL encoding in ${from}`); }
    if (reference.startsWith('/') || /^[a-z][a-z0-9+.-]*:/i.test(reference) || /[\\:\x00-\x1f\x7f-\x9f]/u.test(reference)) fail(`remote or absolute resource is not self-contained in ${from}: ${reference}`);
    const segments = from.split('/').slice(0, -1);
    for (const part of reference.split('/')) {
      if (part === '.') continue;
      if (part === '..') { if (!segments.length) fail(`resource escapes package in ${from}: ${reference}`); segments.pop(); }
      else { if (!part) fail(`empty resource path segment in ${from}`); segments.push(part); }
    }
    const resolved = validatePackagePath(segments.join('/'));
    if (!decoded.has(resolved)) fail(`missing static dependency in ${from}: ${resolved}`);
    enqueue(resolved, mode);
  };
  for (const file of pkg.files) {
    const ext = extension(file.path);
    enqueue(file.path, ext === 'css' ? 'css' : ['js', 'mjs', 'cjs'].includes(ext) ? 'js' : ['html', 'htm', 'xhtml', 'svg', 'md'].includes(ext) ? ext === 'md' ? 'md' : 'markup' : null);
  }
  for (let cursor = 0; cursor < pending.length; cursor++) {
    const { path, mode } = pending[cursor];
    const bytes = decoded.get(path), source = bytes.toString('utf8');
    if (!Buffer.from(source, 'utf8').equals(bytes)) fail(`source file ${path} must contain valid UTF-8`);
    const check = (reference, dependencyMode) => resource(path, reference, dependencyMode);
    if (mode === 'css') scanCss(source, check, path);
    else if (mode === 'js') scanJs(source, check, path);
    else {
      scanMarkup(source, check, path);
      if (mode === 'md') scanMarkdown(source, check, path);
    }
  }
  // Keep dependency diagnostics first, then require a MIME the preview server
  // actually supplies. Other asset uses, including SVG paints, remain distinct.
  for (const { path, mode } of pending) {
    if (mode === 'js' && !['js', 'mjs'].includes(extension(path))) fail(`script ${path} requires a .js or .mjs path for its MIME type`);
    if (mode === 'css' && extension(path) !== 'css') fail(`stylesheet ${path} requires a .css path for its MIME type`);
  }
}

const entities = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', colon: ':', sol: '/', bsol: '\\', period: '.', Tab: '\t', NewLine: '\n', percnt: '%', num: '#', quest: '?', lpar: '(', rpar: ')' };
function htmlValue(value) {
  const result = value.replace(/&(#x[\da-f]+;?|#\d+;?|[a-z][\da-z]*;)/gi, (all, entity) => {
    const key = entity.replace(/;$/, '');
    if (key.startsWith('#')) {
      const code = key[1].toLowerCase() === 'x' ? parseInt(key.slice(2), 16) : parseInt(key.slice(1), 10);
      if (!code || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) fail('invalid HTML character reference');
      return String.fromCodePoint(code);
    }
    if (!has(entities, key)) fail(`unsupported HTML character reference: &${entity}`);
    return entities[key];
  });
  if (/&(?:amp|quot|lt|gt)(?![a-z0-9=])/i.test(result)) fail('ambiguous HTML character reference');
  return result;
}

function scanMarkup(source, check, from) {
  let cursor = 0;
  while ((cursor = source.indexOf('<', cursor)) !== -1) {
    if (source.startsWith('<!--', cursor)) {
      const rest = source.slice(cursor + 4), end = /^-?>|--!?>/.exec(rest);
      cursor = end ? cursor + 4 + end.index + end[0].length : source.length;
      continue;
    }
    if (/^<!doctype/i.test(source.slice(cursor, cursor + 10))) {
      const end = source.indexOf('>', cursor);
      if (end < 0 || /\b(?:system|public)\b|\[|<!entity/i.test(source.slice(cursor, end))) fail(`external/complex document declarations cannot be verified in ${from}`);
      cursor = end + 1; continue;
    }
    if (source.startsWith('<?', cursor)) {
      const end = source.indexOf('?>', cursor);
      if (end < 0 || !/^<\?xml\s/i.test(source.slice(cursor, end))) fail(`processing-instruction dependencies cannot be verified in ${from}`);
      cursor = end + 2; continue;
    }
    const tag = /^<([a-z][a-z0-9:-]*)/i.exec(source.slice(cursor));
    if (!tag) { cursor++; continue; }
    const name = tag[1].toLowerCase(), attrs = new Map();
    let index = cursor + tag[0].length, closed = false;
    while (index < source.length) {
      while (/\s/.test(source[index] || '') && index < source.length) index++;
      if (source[index] === '>' || source.slice(index, index + 2) === '/>') { index += source[index] === '>' ? 1 : 2; closed = true; break; }
      if (source[index] === '/') { index++; continue; }
      const attribute = /^[^\s=/>]+/.exec(source.slice(index));
      if (!attribute) fail(`unparseable HTML attributes in ${from}`);
      const key = attribute[0].toLowerCase();
      if (/[<"'`]/.test(key) || attrs.has(key)) fail(`ambiguous HTML attribute in ${from}: ${key}`);
      index += attribute[0].length;
      while (/\s/.test(source[index] || '') && index < source.length) index++;
      let value = '';
      if (source[index] === '=') {
        index++; while (/\s/.test(source[index] || '') && index < source.length) index++;
        const quote = source[index];
        if (quote === '"' || quote === "'") {
          const end = source.indexOf(quote, ++index);
          if (end < 0) fail(`unclosed HTML attribute in ${from}`);
          value = source.slice(index, end); index = end + 1;
        } else {
          const match = /^[^\s>]+/.exec(source.slice(index));
          if (!match || /[<"'`=]/.test(match[0])) fail(`ambiguous unquoted HTML attribute in ${from}`);
          value = match[0]; index += value.length;
        }
      }
      attrs.set(key, value);
    }
    if (!closed) fail(`unclosed HTML tag in ${from}`);
    if (name === 'base' || attrs.has('xml:base') || attrs.has('srcdoc') || (name === 'meta' && htmlValue(attrs.get('http-equiv') || '').trim().toLowerCase() === 'refresh')) fail(`dynamic document base/navigation cannot be verified in ${from}`);
    if (['applet', 'portal'].includes(name) || attrs.has('ping') || attrs.has('action') || attrs.has('formaction') || attrs.has('codebase') || attrs.has('archive')) fail(`runtime submission/plugin dependencies cannot be verified in ${from}`);
    if (['animate', 'set', 'animatemotion', 'animatetransform'].includes(name) && /^(?:href|xlink:href|src|srcset|poster|data|style)$/i.test(htmlValue(attrs.get('attributename') || ''))) fail(`dynamic SVG resource assignment cannot be verified in ${from}`);
    for (const [key, raw] of attrs) {
      if (key === 'manifest') check(htmlValue(raw));
      if (['src', 'poster', 'background'].includes(key) || (key === 'data' && name === 'object')) check(htmlValue(raw), key === 'src' && name === 'script' ? 'js' : (key === 'src' && ['iframe', 'frame', 'embed'].includes(name)) || (key === 'data' && name === 'object') ? 'markup' : 'asset');
      if (['href', 'xlink:href'].includes(key)) {
        const value = htmlValue(raw);
        if (['a', 'area'].includes(name)) { if (/^\s*(?:javascript|vbscript|data|file):/i.test(value) || /[\x00-\x1f\x7f-\x9f]/u.test(value)) fail(`active navigation cannot be verified in ${from}`); }
        else check(value, name === 'link' && /(?:^|\s)stylesheet(?:\s|$)/i.test(htmlValue(attrs.get('rel') || '')) ? 'css' : name === 'script' || (name === 'link' && /(?:^|\s)modulepreload(?:\s|$)/i.test(htmlValue(attrs.get('rel') || ''))) ? 'js' : 'asset');
      }
      if (['srcset', 'imagesrcset'].includes(key)) scanSrcset(htmlValue(raw), check, from);
      if (key === 'style') scanCss(htmlValue(raw), check, from);
      if (['fill', 'stroke', 'filter', 'clip-path', 'mask', 'cursor', 'marker', 'marker-start', 'marker-mid', 'marker-end', 'from', 'to', 'values'].includes(key) && /(?:url|image|image-set|src)\s*\(|\\/i.test(raw)) scanCss(htmlValue(raw), check, from);
      if (key.startsWith('on')) scanJs(htmlValue(raw), check, from);
    }
    cursor = index;
    if (['script', 'style', 'textarea', 'title', 'xmp'].includes(name)) {
      const closing = new RegExp(`</${name}(?=[\\t\\n\\f\\r />])`, 'ig'); closing.lastIndex = index;
      const end = closing.exec(source);
      if (!end) fail(`unclosed ${name} in ${from}`);
      const tail = /^\s*>/.exec(source.slice(closing.lastIndex));
      if (!tail) fail(`ambiguous ${name} closing tag cannot be verified in ${from}`);
      closing.lastIndex += tail[0].length;
      const body = source.slice(index, end.index);
      if (name === 'style') scanCss(body, check, from);
      if (name === 'script') {
        const type = htmlValue(attrs.get('type') || '').trim().toLowerCase();
        if (type === 'importmap' || type === 'speculationrules') fail(`dynamic script mapping/loading cannot be verified in ${from}`);
        if (!type || ['module', 'text/javascript', 'application/javascript', 'text/ecmascript', 'application/ecmascript'].includes(type)) {
          if (/<!--|-->/.test(body)) fail(`legacy HTML script escaping cannot be verified in ${from}`);
          scanJs(body, check, from);
        }
        else if (!/^(?:application|text)\/(?:[a-z0-9.+-]*\+)?json$/.test(type)) fail(`unsupported script type in ${from}: ${type}`);
      }
      cursor = closing.lastIndex;
    } else if (name === 'plaintext') cursor = source.length;
  }
}

function scanSrcset(source, check, from) {
  let cursor = 0;
  while (cursor < source.length) {
    while (/[\s,]/.test(source[cursor] || '') && cursor < source.length) cursor++;
    if (cursor === source.length) break;
    const start = cursor, data = source.slice(cursor, cursor + 5).toLowerCase() === 'data:';
    while (cursor < source.length && !/\s/.test(source[cursor]) && (data || source[cursor] !== ',')) cursor++;
    let url = source.slice(start, cursor);
    const separated = url.endsWith(',');
    url = url.replace(/,+$/, ''); check(url);
    if (separated) continue;
    const descriptorStart = cursor;
    while (cursor < source.length && source[cursor] !== ',') cursor++;
    const descriptor = source.slice(descriptorStart, cursor).trim();
    if (descriptor && !/^(?:[1-9]\d*w|(?:\d+(?:\.\d+)?|\.\d+)x)$/.test(descriptor)) fail(`unparseable srcset descriptor in ${from}`);
    if (cursor < source.length) cursor++;
  }
}

function scanCss(source, check, from) {
  let uncommented = '', cursor = 0, quote = null;
  while (cursor < source.length) {
    const char = source[cursor];
    if (char === '\\') { uncommented += source.slice(cursor, cursor + 2); cursor += 2; continue; }
    if (quote) { if (char === quote) quote = null; uncommented += char; cursor++; continue; }
    if (char === '"' || char === "'") quote = char;
    if (source.slice(cursor, cursor + 2) === '/*') {
      const end = source.indexOf('*/', cursor + 2);
      cursor = end < 0 ? source.length : end + 2;
    } else { uncommented += char; cursor++; }
  }
  if (quote) fail(`unclosed CSS string cannot be verified in ${from}`);
  const css = uncommented.replace(/\\(?:([a-f0-9]{1,6})(?:\r\n|[ \t\r\n\f])?|([^\r\n\f])|\r?\n)/gi, (_, hex, char) => {
    if (!hex) return char || '';
    const code = parseInt(hex, 16);
    if (!code || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) fail(`invalid CSS escape in ${from}`);
    return String.fromCodePoint(code);
  });
  if (/\b(?:expression|src|paint)\s*\(|(?:^|[;{])\s*(?:behavior|-moz-binding)\s*:/i.test(css)) fail(`dynamic or unsupported CSS dependencies cannot be verified in ${from}`);
  let count = 0;
  for (const match of css.matchAll(/\burl\s*\(\s*(?:"([^"\r\n]*)"|'([^'\r\n]*)'|([^()'"\s]*(?:\s+[^()'"\s]+)*))\s*\)/gi)) {
    count++; check(match[1] ?? match[2] ?? match[3]);
  }
  if (count !== [...css.matchAll(/\burl\s*\(/gi)].length) fail(`dynamic or unparseable CSS url() in ${from}`);
  for (const match of css.matchAll(/@import\b([^;{}]*)/gi)) {
    const argument = match[1].trim();
    const literal = /^(?:"([^"\r\n]+)"|'([^'\r\n]+)')/.exec(argument);
    if (literal) check(literal[1] ?? literal[2], 'css');
    else {
      const url = /^url\s*\(\s*(?:"([^"\r\n]*)"|'([^'\r\n]*)'|([^()'"\s]+))\s*\)/i.exec(argument);
      if (!url) fail(`dynamic or unparseable CSS @import in ${from}`);
      check(url[1] ?? url[2] ?? url[3], 'css');
    }
  }
  for (const match of css.matchAll(/(?:\bimage|(?:-webkit-)?image-set)\s*\(([^;{}]*)/gi)) {
    for (const literal of match[1].matchAll(/"([^"\r\n]+)"|'([^'\r\n]+)'/g)) check(literal[1] ?? literal[2]);
  }
}

function scanMarkdown(source, check, from) {
  const definitions = new Map();
  for (const match of source.matchAll(/^ {0,3}\[([^\]]+)\]:\s*(?:<([^>]+)>|(\S+))/gm)) definitions.set(match[1].trim().toLowerCase(), match[2] ?? match[3]);
  for (const match of source.matchAll(/!\[([^\]]*)\](?:\(\s*(?:<([^>]+)>|([^\s()]+))(?:\s+["'][^"']*["'])?\s*\)|\[([^\]]*)\])?/g)) {
    const reference = match[2] ?? match[3] ?? definitions.get((match[4] || match[1]).trim().toLowerCase());
    if (!reference) fail(`unresolved/dynamic Markdown image in ${from}`);
    check(htmlValue(reference));
  }
}

const jsLineTerminator = /[\r\n\u2028\u2029]/;
function jsTokens(source, from) {
  const tokens = [];
  let index = 0;
  while (index < source.length) {
    const char = source[index];
    if (/\s/.test(char)) { index++; continue; }
    if (source.slice(index, index + 2) === '//') {
      index += 2;
      while (index < source.length && !jsLineTerminator.test(source[index])) index++;
      continue;
    }
    if (source.slice(index, index + 2) === '/*') { const end = source.indexOf('*/', index + 2); if (end < 0) fail(`unclosed JS comment in ${from}`); index = end + 2; continue; }
    if (['"', "'", '`'].includes(char)) {
      const quote = char; let value = '', closed = false; index++;
      while (index < source.length) {
        let next = source[index++];
        if (next === quote) { closed = true; break; }
        if (quote === '`' && next === '$' && source[index] === '{') fail(`dynamic JavaScript template cannot be verified in ${from}`);
        if (next !== '\\') { if (quote !== '`' && /[\r\n]/.test(next)) fail(`unclosed JS string in ${from}`); value += next; continue; }
        next = source[index++];
        if (jsLineTerminator.test(next)) { if (next === '\r' && source[index] === '\n') index++; continue; }
        if (next === 'x' || next === 'u') {
          const braced = next === 'u' && source[index] === '{';
          const size = next === 'x' ? 2 : 4;
          const end = braced ? source.indexOf('}', index + 1) : index + size;
          const digits = source.slice(index + (braced ? 1 : 0), end);
          if (end < 0 || !/^[a-f0-9]+$/i.test(digits) || (!braced && digits.length !== size) || parseInt(digits, 16) > 0x10ffff) fail(`invalid JS string escape in ${from}`);
          value += String.fromCodePoint(parseInt(digits, 16)); index = end + (braced ? 1 : 0);
        } else {
          if (!next || /[1-9]/.test(next) || (next === '0' && /\d/.test(source[index] || ''))) fail(`unsupported JS escape in ${from}`);
          value += ({ n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', v: '\v', '0': '\0' })[next] ?? next;
        }
      }
      if (!closed) fail(`unclosed JS string in ${from}`);
      tokens.push({ type: 'string', value }); continue;
    }
    if (char === '\\') fail(`escaped JavaScript identifiers cannot be verified in ${from}`);
    const word = /^[\p{ID_Start}_$][\p{ID_Continue}$]*/u.exec(source.slice(index));
    if (word) { tokens.push({ type: 'word', value: word[0] }); index += word[0].length; continue; }
    const number = /^(?:\d+(?:\.\d*)?|\.\d+)/.exec(source.slice(index));
    if (number) { tokens.push({ type: 'number', value: number[0] }); index += number[0].length; continue; }
    if (char === '/' && (!tokens.length || /^(?:[({[=,:;!?&|+*%~<>-]|return|throw|case|yield|typeof|void|delete)$/.test(tokens.at(-1).value))) {
      index++; let bracket = false, closed = false;
      while (index < source.length) {
        const next = source[index++];
        if (next === '\\') {
          if (jsLineTerminator.test(source[index] || '')) fail(`unparseable JS regular expression in ${from}`);
          index++; continue;
        }
        if (jsLineTerminator.test(next)) fail(`unparseable JS regular expression in ${from}`);
        if (next === '[') bracket = true;
        if (next === ']') bracket = false;
        if (next === '/' && !bracket) { closed = true; break; }
      }
      if (!closed) fail(`unclosed JS regular expression in ${from}`);
      while (/[a-z]/i.test(source[index] || '') && index < source.length) index++;
      tokens.push({ type: 'regexp', value: 'regexp' }); continue;
    }
    const value = source.slice(index, index + 2) === '?.' ? '?.' : char;
    tokens.push({ type: 'punct', value }); index += value.length;
  }
  return tokens;
}

const dynamicJs = new Set(['fetch', 'XMLHttpRequest', 'WebSocket', 'WebSocketStream', 'WebTransport', 'RTCPeerConnection', 'webkitRTCPeerConnection', 'EventSource', 'Worker', 'SharedWorker', 'importScripts', 'require', 'eval', 'Function', 'AsyncFunction', 'GeneratorFunction', 'constructor', '__proto__', 'Reflect', 'Proxy', 'navigator', 'location', 'open', 'Image', 'Audio', 'URL', 'FontFace', 'addModule', 'createObjectURL', 'HTMLImageElement', 'HTMLScriptElement', 'createElement', 'createElementNS', 'DOMParser', 'parseFromString', 'createContextualFragment', 'innerHTML', 'outerHTML', 'insertAdjacentHTML', 'setAttribute', 'setAttributeNS', 'write', 'writeln', 'cssText', 'insertRule', 'replaceSync', 'CSSStyleSheet', 'defineProperty', 'defineProperties', 'getOwnPropertyDescriptor', 'getOwnPropertyDescriptors', 'getOwnPropertyNames', 'getPrototypeOf', 'setPrototypeOf', 'assign', 'fromEntries', 'entries', 'values', 'keys', 'click', 'dispatchEvent', 'submit', 'requestSubmit']);

// Only inspect binding patterns, not ordinary strings or quoted data properties.
// A quoted/computed key can alias an API without naming it as an identifier, so
// these bindings are refused rather than attempting to follow arbitrary aliases.
function rejectStringKeyBindings(tokens, from) {
  const punct = (index, value) => tokens[index]?.type === 'punct' && tokens[index].value === value;
  const pairs = new Map(), parents = new Map(), stack = [];
  const closers = { '(': ')', '[': ']', '{': '}' };
  for (let index = 0; index < tokens.length; index++) {
    if (tokens[index].type !== 'punct') continue;
    const value = tokens[index].value;
    if (has(closers, value)) { parents.set(index, stack.at(-1)); stack.push(index); }
    else if (stack.length && value === closers[tokens[stack.at(-1)].value]) pairs.set(stack.pop(), index);
  }
  const afterExpression = (index, end) => {
    while (index < end && !punct(index, ',')) index = pairs.has(index) ? pairs.get(index) + 1 : index + 1;
    return index + 1;
  };
  const inspected = new Set();
  const pattern = (start, depth = 0) => {
    if (depth > 64) fail(`JavaScript binding nesting cannot be verified in ${from}`);
    if (punct(start, '.') && punct(start + 1, '.') && punct(start + 2, '.')) start += 3;
    const end = pairs.get(start);
    if ((!punct(start, '{') && !punct(start, '[')) || end === undefined) return start + 1;
    if (inspected.has(start)) return end + 1;
    inspected.add(start);
    let index = start + 1;
    while (index < end) {
      if (punct(index, ',')) { index++; continue; }
      if (punct(start, '{')) {
        if (tokens[index].type === 'string' || punct(index, '[')) fail(`JavaScript string/computed property binding cannot be verified in ${from}`);
        if (punct(index, '.') && punct(index + 1, '.') && punct(index + 2, '.')) index += 3;
        index++;
        if (punct(index, ':')) index = pattern(index + 1, depth + 1);
      } else index = pattern(index, depth + 1);
      // Skip default-value expressions, whose quoted keys are ordinary data.
      index = afterExpression(index, end);
    }
    return end + 1;
  };
  for (const [start, end] of pairs) {
    const previous = tokens[start - 1], next = tokens[end + 1];
    if (punct(start, '{') || punct(start, '[')) {
      const assignment = punct(end + 1, '=') && !punct(end + 2, '=') && !punct(end + 2, '>');
      const parent = parents.get(start);
      const iteration = next?.type === 'word' && ['of', 'in'].includes(next.value) && punct(parent, '(') && tokens[parent - 1]?.value === 'for';
      if ((previous?.type === 'word' && ['const', 'let', 'var'].includes(previous.value)) || assignment || iteration) pattern(start);
    } else if (punct(start, '(')) {
      const arrow = punct(end + 1, '=') && punct(end + 2, '>');
      const parameterName = (previous?.type === 'word' && !['if', 'while', 'for', 'switch', 'with'].includes(previous.value))
        || previous?.type === 'string' || punct(start - 1, ']')
        || (punct(start - 1, '*') && tokens[start - 2]?.value === 'function');
      const parameters = punct(end + 1, '{') && parameterName;
      if (arrow || parameters) {
        let index = start + 1;
        while (index < end) index = afterExpression(pattern(index), end);
      }
    }
  }
}

function literalCallback(tokens, start) {
  if (tokens[start]?.type === 'word' && tokens[start].value === 'async') start++;
  if (tokens[start]?.type === 'word' && tokens[start].value === 'function') return true;
  let end = start;
  if (tokens[start]?.type === 'punct' && tokens[start].value === '(') {
    let depth = 0;
    for (; end < tokens.length; end++) {
      if (tokens[end].type !== 'punct') continue;
      if (tokens[end].value === '(') depth++;
      if (tokens[end].value === ')' && --depth === 0) break;
    }
  } else if (tokens[start]?.type !== 'word') return false;
  return tokens[end + 1]?.value === '=' && tokens[end + 2]?.value === '>';
}
function scanJs(source, check, from) {
  const tokens = jsTokens(source, from);
  rejectStringKeyBindings(tokens, from);
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index], previous = tokens[index - 1], next = tokens[index + 1];
    if (token.type === 'word' && dynamicJs.has(token.value)) fail(`dynamic JavaScript dependency/API ${token.value} cannot be verified in ${from}`);
    if (token.value === '[' && previous && (previous.type === 'string' || previous.type === 'number' || (previous.type === 'word' && !['const', 'let', 'var', 'return', 'yield', 'of', 'in', 'case', 'throw', 'delete', 'void', 'typeof'].includes(previous.value)) || [')', ']', '?.'].includes(previous.value))) fail(`computed JavaScript member access cannot be verified in ${from}`);
    if (token.type === 'word' && ['setTimeout', 'setInterval'].includes(token.value)) {
      if (next?.value !== '(' || !literalCallback(tokens, index + 2)) fail(`dynamic JavaScript timer callback cannot be verified in ${from}`);
    }
    if (token.type === 'word' && ['src', 'srcset', 'href', 'poster', 'srcdoc', 'data', 'action', 'formAction', 'style'].includes(token.value) && ['.', '?.'].includes(previous?.value)) fail(`JavaScript resource property ${token.value} cannot be verified in ${from}`);
    if (token.type === 'string' && /(?:url\s*\(|@import|image-set\s*\()/i.test(token.value)) fail(`JavaScript-created CSS dependencies cannot be verified in ${from}`);
    if (token.type !== 'word' || !['import', 'export'].includes(token.value)) continue;
    if (['.', '(', '?.'].includes(next?.value)) fail(`dynamic JavaScript import cannot be verified in ${from}`);
    if (token.value === 'import' && next?.type === 'string') { checkModule(next.value, check, from); continue; }
    let end = index + 1;
    while (end < tokens.length && tokens[end].value !== ';') {
      if (tokens[end].type === 'word' && tokens[end].value === 'from') break;
      end++;
    }
    if (tokens[end]?.value === 'from' && tokens[end + 1]?.type === 'string') checkModule(tokens[end + 1].value, check, from);
    else if (token.value === 'import') fail(`unparseable static JavaScript import in ${from}`);
  }
}
function checkModule(reference, check, from) {
  if (!reference.startsWith('./') && !reference.startsWith('../')) fail(`static import must use a packaged relative module in ${from}: ${reference}`);
  check(reference, 'js');
}
