// Список чужих библиотек и их лицензий для окна «О программе». Берётся из самой сборки:
// что вошло в страницы — из отчёта esbuild, что вошло в программу — из графа зависимостей Cargo под Windows.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const json = (path) => JSON.parse(readFileSync(path, 'utf8'));
const LICENSE_FILE = /^(licen[cs]e|copying|notice|unlicense)/i;

/** Тексты лицензий из папки пакета. Где можно выбрать MIT, берём только её. */
function texts(dir, expression = '') {
  let files = readdirSync(dir).filter((f) => LICENSE_FILE.test(f) && !/\.spdx$/i.test(f)).sort();
  if (/\bMIT\b/.test(expression) && /( OR |\/)/.test(expression)) {
    const mit = files.filter((f) => /mit/i.test(f));
    const plain = files.filter((f) => !/apache|zlib|unlicense|0bsd|cc0/i.test(f));
    files = mit.length ? mit : plain.length ? plain : files;
  }
  return files.map((f) => readFileSync(join(dir, f), 'utf8').replace(/\r/g, '').trim());
}

// ---------- страницы ----------

function packages() {
  const found = new Map();
  for (const meta of ['app', 'quick']) {
    for (const input of Object.keys(json(join(here, `dist/${meta}.meta.json`)).inputs)) {
      const at = input.lastIndexOf('node_modules/');
      if (at < 0) continue;
      const [scope, name] = input.slice(at + 13).split('/');
      const full = scope.startsWith('@') ? `${scope}/${name}` : scope;
      found.set(full, join(here, input.slice(0, at + 13), full));
    }
  }
  return [...found].map(([name, dir]) => {
    const pkg = json(join(dir, 'package.json'));
    return { name: `${name} ${pkg.version}`, license: pkg.license, dir, author: pkg.author?.name || pkg.author };
  });
}

// ---------- программа ----------

function crates() {
  const meta = JSON.parse(execFileSync('cargo', ['metadata', '--format-version', '1', '--filter-platform', 'x86_64-pc-windows-gnu'],
    { cwd: join(here, '..'), maxBuffer: 64 << 20 }));
  const byId = new Map(meta.packages.map((p) => [p.id, p]));
  const nodes = new Map(meta.resolve.nodes.map((n) => [n.id, n]));
  const macro = (p) => p.targets.some((t) => t.kind.includes('proc-macro'));
  const seen = new Set();
  const walk = (id) => {
    // Только то, что попадает в exe: без зависимостей сборки, тестов и макросов.
    for (const dep of nodes.get(id).deps) {
      if (seen.has(dep.pkg) || macro(byId.get(dep.pkg)) || !dep.dep_kinds.some((k) => k.kind === null)) continue;
      seen.add(dep.pkg);
      walk(dep.pkg);
    }
  };
  walk(meta.resolve.root);
  return [...seen].map((id) => byId.get(id)).map((p) => ({
    name: `${p.name} ${p.version}`, license: p.license, dir: dirname(p.manifest_path), author: p.authors.join(', '),
  }));
}

// ---------- то, чего нет ни там, ни там ----------

const BODY_MIT = `Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.`;

function extra(found) {
  const read = (file) => readFileSync(join(here, 'licenses', file), 'utf8').trim();
  const unicode = found.find((c) => c.license === 'Unicode-3.0');
  return [
    { name: 'Rust standard library', license: 'MIT', text: `Copyright (c) The Rust Project Contributors\n\n${BODY_MIT}` },
    { name: 'Microsoft WebView2 Loader (WebView2Loader.dll)', license: 'BSD-3-Clause', text: read('webview2.txt') },
    { name: 'MinGW-w64 runtime', license: 'ZPL-2.1, Lucent', text: read('mingw-w64.txt') },
    { name: 'NSIS', license: 'Zlib', text: read('nsis.txt') },
    { name: 'Emojibase', license: 'MIT', text: readFileSync(join(here, 'node_modules/emojibase-data/LICENSE'), 'utf8').trim() },
    { name: 'Unicode CLDR (emoji names)', license: 'Unicode-3.0', text: texts(unicode.dir)[0] },
  ];
}

// ---------- сборка списка ----------

const missing = [];
function entry({ name, license, dir, author, text }) {
  if (!text) {
    text = texts(dir, license).join('\n\n');
    // Пакет без файла лицензии: стандартный текст с именами авторов из описания пакета.
    if (!text && /\bMIT\b/.test(license)) text = `Copyright (c) ${author || `the ${name.split(' ')[0]} authors`}\n\n${BODY_MIT}`;
    if (!text) missing.push(`${name} (${license})`);
  }
  return { name, license, text };
}

/** Два десятка пакетов одного семейства и версии — одной строкой: «@tiptap/* 3.35.3 (24)». */
function fold(names) {
  const families = new Map();
  for (const name of names) {
    const [, scope, version] = name.match(/^(@[^/]+)\/\S+ (\S+)$/) || [];
    const key = scope ? `${scope}/* ${version}` : name;
    families.set(key, [...(families.get(key) || []), name]);
  }
  return [...families].map(([key, list]) => (list.length > 3 ? `${key} (${list.length})` : list)).flat();
}

/** Одинаковые тексты показываем один раз с перечнем всех, к кому они относятся. */
function merge(list) {
  const groups = new Map();
  for (const item of list.map(entry)) {
    const key = `${item.license}\n${item.text.replace(/\s+/g, ' ')}`;
    if (!groups.has(key)) groups.set(key, { names: [], license: item.license, text: item.text });
    groups.get(key).names.push(item.name);
  }
  for (const g of groups.values()) g.names = fold(g.names.sort());
  return [...groups.values()].sort((a, b) => a.names[0].localeCompare(b.names[0]));
}

const rust = crates();
const out = { ui: merge(packages()), core: merge(rust), other: merge(extra(rust)) };
if (missing.length) throw new Error(`Нет текста лицензии: ${missing.join(', ')}`);
if (!existsSync(join(here, 'dist'))) throw new Error('Сначала соберите страницы');
writeFileSync(join(here, 'dist/licenses.json'), JSON.stringify(out));
