// A non-executing, position-preserving lexer, shared by the source heuristics.
// Comments never become executable evidence; string contents never leave analysis.
export interface Token { value: string; kind: 'id' | 'string' | 'number' | 'punct'; line: number; start: number }
export interface Comment { text: string; line: number; endLine: number; start: number; end: number }
export function lex(text: string, onComment?: (comment: Comment) => void): Token[] {
  const tokens: Token[] = [];
  let i = 0, line = 1;
  while (i < text.length) {
    const c = text[i], start = i, firstLine = line;
    if (/\s/.test(c)) { if (c === '\n') line++; i++; continue; }
    if (text.startsWith('//', i) || c === '#') {
      const contentStart = i + (c === '#' ? 1 : 2);
      while (i < text.length && text[i] !== '\n') i++;
      onComment?.({ text: text.slice(contentStart, i), line: firstLine, endLine: line, start, end: i });
      continue;
    }
    if (text.startsWith('/*', i)) {
      i += 2;
      while (i < text.length && !text.startsWith('*/', i)) { if (text[i++] === '\n') line++; }
      onComment?.({ text: text.slice(start + 2, i), line: firstLine, endLine: line, start, end: i + 2 });
      i += 2; continue;
    }
    if (c === '"' || c === "'" || c === '`') {
      const triple = c !== '`' && text.startsWith(c.repeat(3), i);
      const end = triple ? c.repeat(3) : c;
      i += end.length;
      let value = '';
      while (i < text.length && !text.startsWith(end, i)) {
        if (text[i] === '\\') { value += text[i++]; if (i < text.length) value += text[i++]; }
        else { if (text[i] === '\n') line++; value += text[i++]; }
      }
      i += end.length;
      tokens.push({ value, kind: 'string', line: firstLine, start }); continue;
    }
    if (/[a-zA-Z_$]/.test(c)) {
      i++; while (i < text.length && /[\w$]/.test(text[i])) i++;
      tokens.push({ value: text.slice(start, i), kind: 'id', line, start }); continue;
    }
    if (/\d/.test(c)) {
      i++; while (i < text.length && /[\w.]/.test(text[i])) i++;
      tokens.push({ value: text.slice(start, i), kind: 'number', line, start }); continue;
    }
    tokens.push({ value: c, kind: 'punct', line, start }); i++;
  }
  return tokens;
}
export function closeAt(t: Token[], start: number): number {
  const pairs: Record<string, string> = { '(': ')', '[': ']', '{': '}' };
  const end = pairs[t[start]?.value];
  if (!end) return start;
  for (let i = start + 1; i < t.length; i++) {
    if (t[i].kind === 'string') continue;
    if (pairs[t[i].value]) i = closeAt(t, i);
    else if (t[i].value === end) return i;
  }
  return t.length - 1;
}
export function argsAt(t: Token[], open: number): Token[][] {
  const args: Token[][] = []; let start = open + 1;
  const end = closeAt(t, open);
  for (let i = start; i < end; i++) {
    if (t[i].kind !== 'string' && ['(', '[', '{'].includes(t[i].value)) i = closeAt(t, i);
    else if (t[i].value === ',') { args.push(t.slice(start, i)); start = i + 1; }
  }
  if (start < end) args.push(t.slice(start, end));
  return args;
}
export function property(t: Token[], names: string[]): number {
  return t.findIndex((x, i) => names.includes(x.value) && [':', '='].includes(t[i + 1]?.value));
}
export function positiveProperty(t: Token[], names: string[]): boolean {
  return t.some((x, i) => names.includes(x.value) && [':', '='].includes(t[i + 1]?.value)
    && /^(?:\d+(?:\.\d+)?)$/.test(t[i + 2]?.value ?? '') && Number(t[i + 2].value) > 0);
}
