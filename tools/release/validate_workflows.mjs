#!/usr/bin/env node
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// No YAML dependency is installed in this repository. This deliberately limited
// parser supports the block/flow collections, quoted/plain scalars and literal
// or folded blocks used by our workflows. Unsupported syntax fails closed;
// aliases, tags, merge keys, complex keys and multiline flow values are rejected.
function uncomment(text) {
  let quote = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote === '"' && c === '\\') { i++; continue; }
    if (quote === "'" && c === "'" && text[i + 1] === "'") { i++; continue; }
    if (quote) { if (c === quote) quote = ''; }
    else if ((c === '"' || c === "'") && (i === 0 || /[\s:[{,]/.test(text[i - 1]))) quote = c;
    else if (c === '#' && (i === 0 || /\s/.test(text[i - 1]))) return text.slice(0, i).trimEnd();
  }
  return text.trimEnd();
}

function parts(text, delimiter) {
  let quote = '', depth = 0, start = 0;
  const result = [];
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote === '"' && c === '\\') { i++; continue; }
    if (quote === "'" && c === "'" && text[i + 1] === "'") { i++; continue; }
    if (quote) { if (c === quote) quote = ''; continue; }
    if (c === '"' || c === "'") { quote = c; continue; }
    if (c === '[' || c === '{') depth++;
    if (c === ']' || c === '}') depth--;
    if (depth < 0) throw Error('unbalanced flow collection');
    if (!depth && c === delimiter) { result.push(text.slice(start, i)); start = i + 1; }
  }
  if (quote || depth) throw Error('unterminated quote or flow collection');
  result.push(text.slice(start));
  return result;
}

function key(text) {
  text = text.trim();
  const value = /^["']/.test(text) ? scalar(text) : text;
  if (typeof value !== 'string' || !/^[A-Za-z0-9_.-]+$/.test(value) || value === '<<') {
    throw Error(`unsupported mapping key: ${text}`);
  }
  return value;
}

function put(object, name, value) {
  if (Object.hasOwn(object, name)) throw Error(`duplicate key: ${name}`);
  Object.defineProperty(object, name, { value, enumerable: true, configurable: true, writable: true });
}

function scalar(text) {
  text = text.trim();
  if (!text) return null;
  if (/^[&*!?%@`>|]/.test(text) || /[\r\n]/.test(text)) throw Error(`unsupported scalar: ${text}`);
  if (text[0] === '"') return JSON.parse(text);
  if (text[0] === "'") {
    if (!/^'(?:[^']|'')*'$/.test(text)) throw Error('invalid single-quoted scalar');
    return text.slice(1, -1).replaceAll("''", "'");
  }
  if (text[0] === '[' || text[0] === '{') {
    const array = text[0] === '[';
    if (!text.endsWith(array ? ']' : '}')) throw Error('unclosed flow collection');
    const body = text.slice(1, -1).trim();
    const entries = body ? parts(body, ',') : [];
    if (entries.at(-1)?.trim() === '') entries.pop();
    if (array) return entries.map(scalar);
    const object = {};
    for (const entry of entries) {
      const pair = parts(entry, ':');
      if (pair.length !== 2) throw Error('invalid flow mapping');
      put(object, key(pair[0]), scalar(pair[1]));
    }
    return object;
  }
  if (/^(?:---|\.\.\.)$/.test(text) || /:\s|\s+#/.test(text)) throw Error(`unsupported plain scalar: ${text}`);
  if (text === 'true') return true;
  if (text === 'false') return false;
  if (text === 'null' || text === '~') return null;
  return text; // YAML 1.2: 'on' is a string, never a boolean.
}

export function parseWorkflow(source) {
  const rows = source.replace(/^\uFEFF/, '').split(/\r?\n/);
  const tokens = [];
  for (let line = 0; line < rows.length; line++) {
    const raw = rows[line];
    if (/^ *\t/.test(raw)) throw Error(`line ${line + 1}: tabs in indentation`);
    const indent = raw.length - raw.trimStart().length;
    const text = uncomment(raw.trimStart());
    if (!text) continue;
    const token = { indent, text, line: line + 1 };
    const block = /:\s*([|>][+-]?)$/.exec(text);
    if (block) {
      const content = [];
      const keyIndent = indent + (/^-\s+/.test(text) ? 2 : 0);
      while (line + 1 < rows.length && (!rows[line + 1].trim() || rows[line + 1].search(/\S/) > keyIndent)) {
        content.push(rows[++line]);
      }
      token.block = content.join('\n');
      token.text = text.slice(0, block.index + 1);
    }
    if (/^-\s+/.test(token.text)) {
      tokens.push({ indent, text: '-', line: token.line });
      tokens.push({ ...token, indent: indent + 2, text: token.text.replace(/^-\s+/, '') });
    } else tokens.push(token);
  }
  let index = 0;
  function node(indent) {
    if (tokens[index]?.indent !== indent) throw Error('invalid indentation');
    const sequence = tokens[index].text === '-';
    const result = sequence ? [] : {};
    const start = index;
    while (index < tokens.length && tokens[index].indent === indent) {
      const token = tokens[index++];
      if (sequence) {
        if (token.text !== '-') throw Error(`line ${token.line}: mixed collection`);
        result.push(tokens[index]?.indent > indent ? node(tokens[index].indent) : null);
      } else {
        const match = /^((?:"[^"\\]*"|'(?:[^']|'')*'|[A-Za-z0-9_.-]+)):(?:\s+(.*))?$/.exec(token.text);
        if (!match) {
          // A sequence may contain scalar entries, each represented by one token.
          if (index === start + 1 && (index === tokens.length || tokens[index].indent < indent)) return scalar(token.text);
          throw Error(`line ${token.line}: unsupported mapping syntax`);
        }
        const name = key(match[1]);
        const value = token.block !== undefined ? token.block : match[2] !== undefined
          ? scalar(match[2]) : tokens[index]?.indent > indent ? node(tokens[index].indent) : null;
        put(result, name, value);
      }
      if (tokens[index]?.indent > indent) throw Error(`line ${tokens[index].line}: unexpected indentation`);
    }
    return result;
  }
  if (!tokens.length || tokens[0].indent !== 0) throw Error('workflow must start at column one');
  const document = node(0);
  if (index !== tokens.length) throw Error('unparsed YAML content');
  return document;
}

const mapping = value => value !== null && typeof value === 'object' && !Array.isArray(value);
function permissionErrors(value, location, errors) {
  if (value === 'read-all' || value === 'write-all') return;
  if (!mapping(value) || Object.values(value).some(level => !['read', 'write', 'none'].includes(level))) {
    errors.push(`${location}: invalid permissions`);
  }
}

export function validateWorkflow(source) {
  const errors = [];
  let workflow;
  try { workflow = parseWorkflow(source); }
  catch (error) { return [`YAML: ${error.message}`]; }
  if (!mapping(workflow)) return ['workflow must be a mapping'];
  const events = workflow.on;
  if (events === 'pull_request_target' || (Array.isArray(events) && events.includes('pull_request_target')) ||
      (mapping(events) && Object.hasOwn(events, 'pull_request_target'))) errors.push('pull_request_target is forbidden');
  const globalPermissions = Object.hasOwn(workflow, 'permissions');
  if (globalPermissions) permissionErrors(workflow.permissions, 'workflow', errors);
  if (!mapping(workflow.jobs) || !Object.keys(workflow.jobs).length) errors.push('jobs mapping is required');
  for (const [name, job] of Object.entries(workflow.jobs ?? {})) {
    if (!mapping(job)) { errors.push(`job ${name}: must be a mapping`); continue; }
    if (Object.hasOwn(job, 'permissions')) permissionErrors(job.permissions, `job ${name}`, errors);
    else if (!globalPermissions) errors.push(`job ${name}: permissions missing at workflow or job level`);
  }
  function visit(value, path) {
    if (!value || typeof value !== 'object') return;
    for (const [name, child] of Object.entries(value)) {
      if (name === 'uses' && (typeof child !== 'string' ||
          (!/^\.\/.+/.test(child) && !/^[^\s@]+@[a-fA-F0-9]{40}$/.test(child)))) {
        errors.push(`${path}.uses: action must be pinned to a 40-hex SHA (or local ./ action)`);
      }
      visit(child, `${path}.${name}`);
    }
  }
  visit(workflow, 'workflow');
  return errors;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const files = process.argv.slice(2);
    if (!files.length) files.push(...readdirSync('.github/workflows').filter(name => /\.ya?ml$/i.test(name)).sort()
      .map(name => `.github/workflows/${name}`));
    for (const file of files) {
      const errors = validateWorkflow(readFileSync(file, 'utf8'));
      console.log(`${file}: ${errors.length ? 'FAIL\n  ' + errors.join('\n  ') : 'PASS'}`);
      if (errors.length) process.exitCode = 1;
    }
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
