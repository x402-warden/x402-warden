import { readFile, readdir, stat } from 'node:fs/promises';
import { resolve, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';

const args = process.argv.slice(2);
const built = args[0] === '--root';
const root = built ? resolve(args.splice(0, 2)[1]) : fileURLToPath(new URL('../', import.meta.url));
const logical = file => relative(root, file).replaceAll('\\', '/').startsWith('release/') ? resolve(root, relative(root, file).slice(8)) : file;
const physical = file => !built && dirname(file) === resolve(root) && existsSync(resolve(root, 'release', relative(root, file))) ? resolve(root, 'release', relative(root, file)) : file;
async function pages(directory) {
  const result = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.name === 'internal' || entry.name === '.git' || entry.name === 'node_modules') continue;
    const path = resolve(directory, entry.name);
    if (entry.isDirectory()) result.push(...await pages(path));
    else if (entry.name.endsWith('.md')) result.push(path);
  }
  return result;
}
function prose(text) {
  return text.replace(/^```[^\r\n]*\r?\n[\s\S]*?^```\s*$/gm, '').replace(/<!--[\s\S]*?-->/g, '');
}
function anchors(text) {
  const ids = new Set(), counts = new Map();
  for (const [, heading] of prose(text).matchAll(/^#{1,6}\s+(.+?)\s*#*$/gm)) {
    const base = heading.toLowerCase().replace(/<[^>]*>/g, '').replace(/[^\p{L}\p{N}_\-\s]/gu, '').replace(/ /g, '-');
    const count = counts.get(base) ?? 0;
    counts.set(base, count + 1);
    ids.add(count ? `${base}-${count}` : base);
  }
  for (const [, id] of text.matchAll(/\bid=["']([^"']+)["']/g)) ids.add(id);
  return ids;
}
const files = args.length ? args.map(path => resolve(root, path)) : built ? await pages(root) : [
  ...(existsSync(resolve(root, 'docs')) ? await pages(resolve(root, 'docs')) : []),
  ...await pages(resolve(root, 'release')),
  resolve(root, 'packages/x402-warden/README.md'),
  resolve(root, 'packages/x402-warden-py/README.md'),
].filter(existsSync);
const errors = [];
for (const file of files) {
  // Inline code can demonstrate Markdown syntax without creating an actual link.
  const text = prose(await readFile(file, 'utf8')).replace(/(`+)(?!`)[\s\S]*?\1(?!`)/g, '');
  for (const [, raw] of text.matchAll(/!?\[[^\]\n]+\]\(\s*(<[^>]+>|[^\s)]+)(?:\s+"[^"]*")?\s*\)/g)) {
    const link = raw.replace(/^<|>$/g, '');
    if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(link)) continue;
    const [path, fragment] = link.split('#');
    const target = physical(path ? resolve(dirname(logical(file)), decodeURIComponent(path.split('?')[0])) : logical(file));
    try {
      const info = await stat(target);
      if (fragment && info.isFile() && target.endsWith('.md')) {
        if (!anchors(await readFile(target, 'utf8')).has(decodeURIComponent(fragment))) throw Error('missing heading');
      }
    } catch (error) { errors.push(`${relative(root, file)}: ${link}: ${error.message}`); }
  }
}
if (errors.length) throw Error(errors.join('\n'));
console.log('Relative documentation links resolve');
