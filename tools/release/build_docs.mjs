#!/usr/bin/env node
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Small, dependency-free Markdown renderer: headings, paragraphs, lists, tables,
// fenced code, inline code/emphasis and links. Raw HTML is displayed as text.
const escape = text => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const repository = process.env.GITHUB_REPOSITORY || 'x402-warden/x402-warden';

function linkTarget(href, source, output, pages) {
  if (/^(https?:|mailto:)/i.test(href) || href.startsWith('#')) return href;
  if (/^[a-z][a-z0-9+.-]*:|^\/\//i.test(href)) return '#';
  const [, path, suffix = ''] = /^([^?#]*)(.*)$/.exec(href);
  const target = posix.normalize(posix.join(posix.dirname(source), path));
  if (target.split('/').includes('internal') || target.startsWith('../')) return '#';
  if (pages.has(target)) return posix.relative(posix.dirname(output), target.replace(/\.md$/, '.html')) + suffix;
  // Code and examples remain in the source repository instead of broken site URLs.
  return `https://github.com/${repository}/blob/main/${target}${suffix}`;
}

export function renderMarkdown(markdown, source, output, pages) {
  function inline(text) {
    const pieces = [];
    const stash = html => { pieces.push(html); return `\u0000${pieces.length - 1}\u0000`; };
    text = text.replace(/`([^`]+)`/g, (_, code) => stash(`<code>${escape(code)}</code>`));
    text = text.replace(/\[([^\]\n]+)\]\(([^\s)]+)\)/g, (_, label, href) =>
      stash(`<a href="${escape(linkTarget(href, source, output, pages))}">${escape(label)}</a>`));
    return escape(text).replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/\*([^*]+)\*/g, '<em>$1</em>')
      .replace(/\u0000(\d+)\u0000/g, (_, index) => pieces[Number(index)]);
  }
  const lines = markdown.split(/\r?\n/), html = [], headings = new Map();
  const cells = line => line.trim().replace(/^\||\|$/g, '').split('|').map(cell => cell.trim());
  for (let i = 0; i < lines.length;) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    const fence = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fence) {
      const code = []; i++;
      while (i < lines.length && !lines[i].trimStart().startsWith(fence[1])) code.push(lines[i++]);
      i++;
      html.push(`<pre><code>${escape(code.join('\n'))}</code></pre>`); continue;
    }
    const heading = /^(#{1,6})\s+(.+?)\s*#*$/.exec(line);
    if (heading) {
      const base = heading[2].toLowerCase().replace(/<[^>]*>/g, '').replace(/[^\p{L}\p{N}_\-\s]/gu, '').replace(/ /g, '-');
      const count = headings.get(base) || 0;
      headings.set(base, count + 1);
      html.push(`<h${heading[1].length} id="${escape(base + (count ? `-${count}` : ''))}">${inline(heading[2])}</h${heading[1].length}>`);
      i++; continue;
    }
    if (line.includes('|') && /^\s*\|?\s*:?-{3,}/.test(lines[i + 1] || '')) {
      html.push('<table><thead><tr>' + cells(line).map(cell => `<th>${inline(cell)}</th>`).join('') + '</tr></thead><tbody>');
      i += 2;
      while (i < lines.length && lines[i].includes('|')) html.push('<tr>' + cells(lines[i++]).map(cell => `<td>${inline(cell)}</td>`).join('') + '</tr>');
      html.push('</tbody></table>'); continue;
    }
    const list = /^\s*(?:[-*+] |\d+\. )/.exec(line);
    if (list) {
      const type = /^\s*\d/.test(line) ? 'ol' : 'ul';
      html.push(`<${type}>`);
      while (i < lines.length && /^\s*(?:[-*+] |\d+\. )/.test(lines[i])) {
        let item = lines[i++].replace(/^\s*(?:[-*+] |\d+\. )/, '');
        while (i < lines.length && /^\s+\S/.test(lines[i]) && !/^\s*(?:[-*+] |\d+\. )/.test(lines[i])) item += ' ' + lines[i++].trim();
        html.push(`<li>${inline(item)}</li>`);
      }
      html.push(`</${type}>`); continue;
    }
    const paragraph = [line]; i++;
    while (i < lines.length && lines[i].trim() && !/^(?:#{1,6}\s|\s*[-*+] |\s*\d+\. |\s*```|\s*~~~)/.test(lines[i])) paragraph.push(lines[i++]);
    html.push(`<p>${inline(paragraph.join(' '))}</p>`);
  }
  return html.join('\n');
}

export function buildDocs(out) {
  out = resolve(out);
  if (existsSync(out)) throw Error('Output must be a new directory');
  const pages = new Map();
  function collect(directory, prefix) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.name === 'internal' || entry.name.startsWith('.')) continue;
      const file = join(directory, entry.name), path = `${prefix}/${entry.name}`;
      if (entry.isSymbolicLink()) throw Error(`Symlinks are unsupported: ${path}`);
      if (entry.isDirectory()) collect(file, path);
      else if (entry.name.endsWith('.md')) pages.set(path, file);
    }
  }
  collect(join(root, 'docs'), 'docs');
  const readme = existsSync(join(root, 'release/README.md')) ? 'release/README.md' : 'README.md';
  if (!lstatSync(join(root, readme)).isFile()) throw Error('README must be a regular file');
  pages.set('README.md', join(root, readme));
  if (!pages.has('docs/index.md')) throw Error('Missing documentation landing page');
  const outputs = [...pages.keys()].map(source => [source, source.replace(/\.md$/, '.html')]);
  outputs.push(['docs/index.md', 'index.html']);
  for (const [source, output] of outputs) {
    const body = renderMarkdown(readFileSync(pages.get(source), 'utf8'), source, output, pages);
    const home = posix.relative(posix.dirname(output), 'index.html');
    const overview = posix.relative(posix.dirname(output), 'README.html');
    const page = `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>x402-warden</title><style>body{font:16px/1.6 system-ui;max-width:76rem;margin:2rem auto;padding:0 1rem}pre,table{overflow:auto;display:block}pre,code{background:#f1f3f5}pre,td,th{padding:.5rem}td,th{border:1px solid #ddd}a{color:#1456a0}</style></head><body><nav><a href="${home}">Documentation</a> · <a href="${overview}">Overview</a></nav><main>${body}</main></body></html>\n`;
    mkdirSync(dirname(join(out, output)), { recursive: true });
    writeFileSync(join(out, output), page);
  }
  const llms = existsSync(join(root, 'release/llms.txt')) ? 'release/llms.txt' : 'llms.txt';
  writeFileSync(join(out, 'llms.txt'), readFileSync(join(root, llms), 'utf8'));
  console.log(`Built ${outputs.length} HTML pages and llms.txt`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 4 || process.argv[2] !== '--out') throw Error('Usage: node tools/release/build_docs.mjs --out DIRECTORY');
    buildDocs(process.argv[3]);
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
