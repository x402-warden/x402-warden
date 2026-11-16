import { argsAt, closeAt, lex, type Token } from './lexer.js';
import { finding, type Finding, type SourceFile } from './types.js';
import { upstreamIssues } from './knowledge.js';

const callNames = ['evaluate', 'guard', 'MemoryStore', 'captureRequestUrl', 'capture_request_url',
  'wrapFetchWithPayment', 'wrapFetchWithPaymentFromConfig'];
const present = (t: Token[], names: string[]) => t.some((x, i) => names.includes(x.value)
  && ((['{', ','].includes(t[i - 1]?.value) && ['}', ','].includes(t[i + 1]?.value))
  || [':', '='].includes(t[i + 1]?.value) && !!t[i + 2]
  && !['', 'false', 'False', 'null', 'None', 'undefined', '*'].includes(t[i + 2].value)
  && !(t[i + 2].value === '[' && t[i + 3]?.value === '*')
  && !(['[', '{'].includes(t[i + 2].value) && [']', '}'].includes(t[i + 3]?.value))));
const ipv4Loopback = (hostname: string) => /^127(?:\.\d{1,3}){3}$/.test(hostname)
  && hostname.split('.').every(octet => Number(octet) <= 255);
const loopback = (hostname: string) => hostname === 'localhost' || hostname.endsWith('.localhost')
  || hostname === '[::1]' || ipv4Loopback(hostname);
function loopbackUrl(value: string): boolean {
  // A dynamic port cannot change a literal loopback host. Dynamic hosts remain reviews.
  try {
    const hostname = new URL(value.replace(/:\$\{[^}]+\}(?=\/|$)/, ':1')).hostname;
    if (!ipv4Loopback(hostname)) return loopback(hostname);
    // URL parsing expands abbreviated IPv4 addresses; require an original dotted quad.
    const authority = value.match(/^[a-z][a-z\d+.-]*:\/\/([^/?#\\]*)/i)?.[1];
    return ipv4Loopback(authority?.split('@').pop()?.split(':')[0] ?? '');
  }
  catch { return false; }
}
const networkShape = (s: string) => /^[a-z0-9-]{3,8}:[A-Za-z0-9_-]{1,128}$/.test(s)
  && (!s.startsWith('eip155:') || /^eip155:[1-9]\d*$/.test(s));

/** Lexical review aids, intentionally no claim of whole-program reachability or provenance. */
export function scanReview(files: SourceFile[], active: boolean): Finding[] {
  const findings: Finding[] = [];
  const ledgers = new Map<string, Map<string, { file: string; line: number }>>();
  for (const f of files) {
    if (!/\.(?:[cm]?[jt]sx?|py|go)$/.test(f.file)) continue;
    const t = lex(f.text);
    const local = t.some(x => x.kind === 'string' && /x402|sign-in-with-x/i.test(x.value))
      || /\b(?:from|import)\s+x402/.test(f.text);
    if (!active && !local) continue;
    const names = new Map(callNames.map(n => [n, n]));
    for (let i = 0; i < t.length - 2; i++)
      if (t[i + 1].value === 'as' && names.has(t[i].value)) names.set(t[i + 2].value, names.get(t[i].value)!);
    const bindings = new Map<string, Token[]>();
    for (let i = 0; i < t.length - 2; i++) {
      if (t[i].kind !== 'id' || t[i + 1].value !== '=' || ['=', '>'].includes(t[i + 2].value)) continue;
      let end = i + 2;
      for (; end < t.length; end++) {
        if (t[end].kind !== 'string' && ['{', '[', '('].includes(t[end].value)) end = closeAt(t, end);
        else if ([';', ','].includes(t[end].value) || (end > i + 2 && t[end].line > t[end - 1].line)) break;
      }
      bindings.set(t[i].value, t.slice(i + 2, end));
    }
    function expand(expr: Token[], seen = new Set<string>(), budget = { left: 4000 }): Token[] {
      const result: Token[] = [];
      for (let i = 0; i < expr.length && budget.left-- > 0; i++) {
        const x = expr[i];
        // Expand value references only, never property names or member names.
        if (x.kind === 'id' && bindings.has(x.value) && !seen.has(x.value) && seen.size < 6
          && expr[i - 1]?.value !== '.' && ![':', '='].includes(expr[i + 1]?.value))
        {
          if (['{', ','].includes(expr[i - 1]?.value) && ['}', ','].includes(expr[i + 1]?.value))
            result.push(x, { ...x, kind: 'punct', value: ':' });
          result.push(...expand(bindings.get(x.value)!, new Set([...seen, x.value]), budget));
        }
        else result.push(x);
      }
      return result;
    }
    const add = (id: string, at: Token, message: string, fix: string, category: Finding['category'] = 'safety') => {
      const existing = findings.find(r => r.id === id && r.evidence.file === f.file && r.evidence.line === at.line);
      if (existing) return existing;
      const result = finding(id, category === 'safety' ? 'medium' : 'info', 'low', f.file, at.line, message, fix, 'review');
      result.category = category; findings.push(result); return result;
    };
    const calls = t.flatMap((x, i) => x.kind === 'id' && t[i + 1]?.value === '('
      && !['function', 'def', 'func'].includes(t[i - 1]?.value)
      ? [{ name: names.get(x.value) ?? x.value, at: x, index: i, args: argsAt(t, i + 1), end: closeAt(t, i + 1) }] : []);
    const paid = new Set(calls.filter(c => /wrapFetchWithPayment/.test(c.name)).flatMap(c =>
      t[c.index - 1]?.value === '=' ? [t[c.index - 2].value] : []));
    for (const c of calls) {
      if (['fetch', 'get', 'post', 'request', ...paid].includes(c.name)) {
        for (const x of expand(c.args[0] ?? [])) {
          if (x.kind !== 'string' || !/^http:/i.test(x.value)) continue;
          const isLoopback = loopbackUrl(x.value);
          if (!isLoopback) add('HTTP001', x, 'A buyer request target uses production HTTP without transport encryption (heuristic).',
            'Use an https: buyer target; reserve http: for explicit loopback development. Review redirect handling too.');
        }
      }
      if (c.name === 'evaluate' && local) {
        const args = c.args.flat();
        const urlArg = c.args[4] ?? [];
        const observed = present(args, ['observedUrl', 'observed_url'])
          || urlArg.length > 0 && !urlArg.some(x => ['undefined', 'null', 'None', ''].includes(x.value))
            && (urlArg.some(x => /^(?:observedUrl|observed_url|requestUrl|request_url|capturedUrl)$/.test(x.value))
              || urlArg.some((x, i) => ['request', 'response'].includes(x.value) && urlArg[i + 1]?.value === '.' && urlArg[i + 2]?.value === 'url'));
        if (!observed) add('URL001', c.at, 'Core evaluate has no visible transport-observed URL; guard wiring needs review (API freeze S1/S6).',
          'Capture the actual transport request URL with captureRequestUrl/capture_request_url and pass observedUrl/observed_url to evaluate; bind capture to the same client. Keep requireObservedUrl enabled.');
      }
      if (c.name === 'guard' && local && c.args.flat().some((x, i, a) =>
        ['requireObservedUrl', 'require_observed_url'].includes(x.value) && ['false', 'False'].includes(a[i + 2]?.value)))
        add('URL001', c.at, 'Guard explicitly disables the transport-observed URL requirement (API freeze S1/S6).',
          'Enable requireObservedUrl/require_observed_url and capture the request URL on the client making payment requests.');
      if (['guard', 'MemoryStore'].includes(c.name) && local) {
        const config = expand(c.args.flat());
        const payerAt = config.findIndex((x, i) => ['payer', 'wallet', 'signer', 'payerAddress', 'payer_address'].includes(x.value)
          && [':', '='].includes(config[i + 1]?.value));
        const payer = config[payerAt + 2];
        const storeAt = config.findIndex((x, i) => x.value === 'store' && [':', '='].includes(config[i + 1]?.value));
        const memory = config.find(x => x.value === 'MemoryStore');
        if (payerAt >= 0 && payer && !['null', 'None', 'undefined'].includes(payer.value)
          && (c.name === 'MemoryStore' || storeAt < 0 || !!memory)) {
          const key = `${payer.kind}:${/^0x[a-f0-9]+$/i.test(payer.value) ? payer.value.toLowerCase() : payer.value}`;
          const group = ledgers.get(key) ?? new Map();
          const identity = `${f.file}:${memory?.start ?? c.at.start}`;
          group.set(identity, { file: f.file, line: c.at.line }); ledgers.set(key, group);
        }
      }
      if (/siwx|sign.?in.?with.?x/i.test(c.name) && !/create.*payload/i.test(c.name)) {
        const config = expand(c.args.flat());
        if (!present(config, ['origin', 'allowedOrigins', 'allowed_origins', 'domain'])
          || !present(config, ['resource', 'resources', 'allowedResources', 'allowed_resources', 'uri']))
          add('SIWX002', c.at, 'SIWx handler has no visible nonempty origin and resource restriction; auth-only signatures need scope review.',
            'Restrict both the trusted origin/domain and the permitted resource/URI; enforce request-path entitlement independently of client-provided resource.');
      }
      if (/^(?:tool|registerTool|register_tool|addTool|add_tool)$/.test(c.name)) {
        const raw = expand(c.args.flat()).find(v => v.kind === 'id' && ['signTypedData', 'sign_typed_data', 'sendTransaction', 'send_transaction', 'approve'].includes(v.value));
        if (raw) add('TOOL001', raw, 'A raw approval/signing/transaction operation appears reachable through an agent tool (heuristic).',
          'Expose a constrained purchase tool with policy enforcement before key use; remove raw wallet methods from the agent tool registry.');
      }
    }
    // Config literals are bounded by the enclosing object, so a different handler cannot supply its restrictions.
    for (let i = 0; i < t.length; i++) {
      const x = t[i];
      if (/^(?:tools?|agentTools|agent_tools)$/.test(x.value) && [':', '='].includes(t[i + 1]?.value)) {
        const end = ['[', '{'].includes(t[i + 2]?.value) ? closeAt(t, i + 2) + 1 : i + 6;
        const raw = expand(bindings.get(x.value) ?? t.slice(i + 2, end)).find(v => v.kind === 'id'
          && ['signTypedData', 'sign_typed_data', 'sendTransaction', 'send_transaction', 'approve'].includes(v.value));
        if (raw) add('TOOL001', raw, 'A raw signing/approval method is directly exposed in an agent tool collection (heuristic).',
          'Replace raw signer tools with a constrained purchase tool that checks intent, amount, payee and network before key use.');
      }
      if (/^(?:siwx|sign-in-with-x)$/i.test(x.value) && t[i + 1]?.value === ':' && t[i + 2]?.value === '{') {
        const config = expand(t.slice(i + 2, closeAt(t, i + 2) + 1));
        if (!present(config, ['origin', 'allowedOrigins', 'allowed_origins', 'domain'])
          || !present(config, ['resource', 'resources', 'allowedResources', 'allowed_resources', 'uri']))
          add('SIWX002', x, 'SIWx configuration has no visible origin and resource restriction; auth-only signatures need scope review.',
            'Restrict the trusted origin/domain and resource/URI, and independently enforce entitlement against the actual server request path.');
      }
      if (x.kind === 'string' && /^http:/i.test(x.value) && ['url', 'baseURL', 'baseUrl', 'buyerUrl', 'target', 'endpoint'].includes(t[i - 2]?.value)) {
        if (!loopbackUrl(x.value) && !findings.some(r => r.id === 'HTTP001' && r.evidence.file === f.file && r.evidence.line === x.line))
          add('HTTP001', x, 'Buyer URL configuration uses non-loopback HTTP (heuristic).', 'Use an https: target in production and verify redirects preserve the expected origin.');
      }
      if (x.value === 'accepts' && t[i + 1]?.value === ':' && t[i + 2]?.value === '[' && t[i + 3]?.value === ']'
        && t.some(v => /siwx|sign-in-with-x/i.test(v.value))) {
        const r = add('SIWX003', x, 'SIWx accepts: [] is an auth-only schema-compatibility note, separate from signature safety; fix not established in the installed release (#4208).',
          'Check the installed schema against an auth-only challenge; do not add a dummy payment or weaken origin/resource restrictions to bypass validation.', 'compatibility');
        r.references = [upstreamIssues.find(v => v.number === 4208)!.source];
      }
      if (/^(?:facilitator(?:Url|URL|_url)?|facilitatorConfig)$/.test(x.value) && [':', '='].includes(t[i + 1]?.value)) {
        let config = expand(bindings.get(x.value) ?? [t[i + 2]].filter(Boolean));
        if (t[i + 2]?.value === '{') config = expand(t.slice(i + 2, closeAt(t, i + 2) + 1));
        const url = config[0]?.kind === 'string' ? config[0] : config.find((v, j) => ['url', 'baseURL', 'base_url'].includes(config[j - 2]?.value) && v.kind === 'string');
        let valid = false;
        if (url) try {
          const u = new URL(url.value);
          valid = (u.protocol === 'https:' || u.protocol === 'http:' && loopbackUrl(url.value))
            && !!u.hostname && !u.username && !u.password && !u.search && !u.hash
            && !/\/(?:verify|settle|supported)\/?$/.test(u.pathname);
        } catch { /* invalid */ }
        const networkAt = config.findIndex(v => ['network', 'networkId', 'network_id'].includes(v.value));
        const network = config[networkAt + 2];
        if (!valid || networkAt >= 0 && (!network || !networkShape(network.value)))
          add('FAC001', x, 'Facilitator base URL or configured network cannot be validated statically; capability coverage unknown.',
            'Configure an absolute HTTPS base URL without credentials/query/fragment or operation suffix, and a CAIP-2 network (for example eip155:8453). Check provider documentation for path/auth/network support; this offline scan does not establish reachability or capability.');
      }
      if (['network', 'networkId', 'network_id'].includes(x.value) && [':', '='].includes(t[i + 1]?.value)
        && t[i + 2]?.kind === 'string' && !networkShape(t[i + 2].value)
        && t.some(v => /^facilitator/i.test(v.value))
        && !findings.some(v => v.id === 'FAC001' && v.evidence.file === f.file && v.evidence.line === x.line))
        add('FAC001', x, 'Configured facilitator network does not have the expected CAIP-2 shape; capability coverage unknown.',
          'Use the documented CAIP-2 network identifier and confirm it is supported by this facilitator; the offline scan does not verify provider support.');
      if (x.value === '{' && x.kind !== 'string') {
        const end = closeAt(t, i), block = t.slice(i, end + 1);
        const raw = block.find(v => v.kind === 'id' && ['signTypedData', 'sign_typed_data', 'sendTransaction', 'send_transaction', 'approve'].includes(v.value));
        const tool = t.slice(Math.max(0, i - 5), i).some(v => /^(?:tools?|registerTool|register_tool|addTool|add_tool)$/.test(v.value))
          || block.some((v, j) => ['execute', 'handler', 'func', 'function'].includes(v.value) && [':', '='].includes(block[j + 1]?.value));
        if (raw && tool && !findings.some(v => v.id === 'TOOL001' && v.evidence.file === f.file && v.evidence.line === raw.line))
          add('TOOL001', raw, 'A raw approval/signing/transaction operation appears reachable through an agent tool (heuristic).',
            'Expose a constrained purchase tool that enforces intent, amount, payee, network and request binding before key use; keep raw wallet methods outside agent tools.');
      }
    }
  }
  for (const group of ledgers.values()) if (group.size > 1) {
    const entries = [...group.values()];
    findings.push(finding('LEDGER001', 'medium', 'low', entries[1].file, entries[1].line,
      'Multiple independent guard/MemoryStore ledgers reference the same payer/wallet in this repo (heuristic).',
      'Share one durable atomic ledger across all processes and guards for this payer; review whether identical wallet symbols actually identify the same account.', 'review'));
  }
  return findings;
}

export function issueFindings(files: SourceFile[], active: boolean): Finding[] {
  if (!active) return [];
  const f = files.find(f => /x402/.test(f.text));
  if (!f) return [];
  return upstreamIssues.filter(issue => ![4191, 4192].includes(issue.number)).map(issue => ({
    ...finding('UPSTREAM001', 'info', 'low', f.file, 1,
      `Upstream #${issue.number} (${issue.topic}) was ${issue.status} as of ${issue.checkedAt}; fix not established in the installed release.`,
      'Review the linked issue and installed release artifacts for relevance; do not infer a fixed version from an open proposal.', 'review'),
    category: 'knowledge' as const, references: [issue.source],
  }));
}
