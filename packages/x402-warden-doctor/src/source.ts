import { lex, argsAt, closeAt, property, positiveProperty, type Token } from './lexer.js';
import { finding, type Finding, type SourceFile } from './types.js';

const wrappers = ['wrapFetchWithPayment', 'wrapAxiosWithPayment', 'wrapFetchWithPaymentFromConfig', 'wrapAxiosWithPaymentFromConfig'];
const hooks = ['onBeforePaymentCreation', 'onAfterPaymentCreation', 'onPaymentCreationFailure', 'onPaymentResponse',
  'on_before_payment_creation', 'on_after_payment_creation', 'on_payment_creation_failure', 'on_payment_response',
  'OnBeforePaymentCreation', 'OnAfterPaymentCreation', 'OnPaymentCreationFailure', 'OnPaymentResponse'];
const caps = ['maxAmountPerPayment', 'maxPerCallUsd', 'max_amount_per_payment', 'MaxAmountPerPayment'];
const budgets = ['maxCumulativeSpend', 'maxDailyUsd', 'max_cumulative_spend', 'dailyBudget', 'totalBudget', 'MaxCumulativeSpend'];
const prices = ['expectedPrice', 'expected_price', 'maxExpectedPrice', 'expectedAmount', 'pricePins', 'maxPriceDriftPercent'];
const payees = ['allowedPayees', 'allowed_payees', 'payToPins', 'expectedPayee', 'expectedPayTo', 'payeeAllowlist'];
interface Call { name: string; at: number; args: Token[][]; end: number }
interface Binding { name: string; at: number; from: number; to: number; value: Token[] }

export function scanSource(f: SourceFile): { findings: Finding[]; applicable: boolean } {
  const t = lex(f.text), findings: Finding[] = [];
  const names = new Map([...wrappers, 'createSIWxPayload', 'create_siwx_payload', 'x402Client', 'x402ClientSync', 'x402HTTPClient', 'Newx402Client'].map(n => [n, n]));
  const warden = t.some(x => x.kind === 'string' && /^(?:@[^/]+\/)?x402-warden(?:\/|$)/.test(x.value));
  for (let i = 0; i < t.length; i++) {
    if (t[i].kind !== 'string' || !/^(?:@[^/]+\/)?x402-warden(?:\/|$)/.test(t[i].value)) continue;
    let start = i - 1;
    while (start >= 0 && ![';', 'import'].includes(t[start].value)) start--;
    if (t.slice(start + 1, i).some(x => x.value === 'guard')) names.set('guard', 'guard');
  }
  // Named import aliases (no import evaluation or module loading).
  for (let i = 0; i < t.length - 2; i++) {
    if (t[i + 1].value === 'as' && names.has(t[i].value)) names.set(t[i + 2].value, names.get(t[i].value)!);
  }
  const active = warden || t.some(x => x.kind === 'string' && /(?:^@x402\/|^x402(?:\/|$)|x402-foundation\/x402)/.test(x.value))
    || /\b(?:from|import)\s+x402\b/.test(f.text);
  const calls: Call[] = [];
  for (let i = 0; i < t.length - 1; i++) {
    if (t[i].kind !== 'id' || t[i + 1].value !== '(' || ['function', 'def', 'func'].includes(t[i - 1]?.value)) continue;
    if (!names.has(t[i].value) && !hooks.includes(t[i].value)) continue;
    calls.push({ name: names.get(t[i].value) ?? t[i].value, at: i, args: argsAt(t, i + 1), end: closeAt(t, i + 1) });
  }
  const custom = scanCustomPayment(f, t, calls);
  if (custom) findings.push(custom);
  const applicable = active || calls.some(c => wrappers.includes(c.name)) || !!custom;
  const braces: { from: number; to: number }[] = [];
  for (let i = 0; i < t.length; i++) if (t[i].value === '{' && t[i].kind !== 'string') braces.push({ from: i, to: closeAt(t, i) });
  const scope = (at: number) => braces.filter(b => b.from < at && b.to > at).at(-1) ?? { from: -1, to: t.length };
  const bindings: Binding[] = [];
  // Function/arrow parameters shadow outer variables even without a local assignment.
  for (let i = 0; i < t.length; i++) {
    let params: Token[][] = [], body = -1;
    if (t[i].value === 'function') {
      let open = i + 1;
      while (open < t.length && open < i + 5 && t[open].value !== '(') open++;
      if (t[open]?.value !== '(') continue;
      params = argsAt(t, open); body = closeAt(t, open) + 1;
    } else if (t[i].value === '(') {
      const close = closeAt(t, i);
      if (t[close + 1]?.value !== '=' || t[close + 2]?.value !== '>') continue;
      params = argsAt(t, i); body = close + 3;
    } else if (t[i].kind === 'id' && t[i + 1]?.value === '=' && t[i + 2]?.value === '>') {
      params = [[t[i]]]; body = i + 3;
    }
    if (body < 0 || t[body]?.value !== '{') continue;
    for (const param of params) {
      if (param[0]?.kind !== 'id') continue;
      bindings.push({ name: param[0].value, at: t.indexOf(param[0]), from: body, to: closeAt(t, body), value: [] });
    }
  }
  for (let i = 0; i < t.length - 2; i++) {
    if (t[i].kind !== 'id' || t[i - 1]?.value === '.' || !['=', ':'].includes(t[i + 1].value)) continue;
    const go = t[i + 1].value === ':' && t[i + 2].value === '=';
    if (t[i + 1].value === ':' && !go) continue;
    if (['=', '>'].includes(t[i + 2]?.value)) continue;
    const start = i + (go ? 3 : 2); let end = start;
    for (; end < t.length; end++) {
      if (t[end].kind !== 'string' && ['(', '{', '['].includes(t[end].value)) end = closeAt(t, end);
      else if ([';', ',', '}'].includes(t[end].value) || (end > start && t[end].line > t[end - 1].line)) break;
    }
    bindings.push({ name: t[i].value, at: i, ...scope(i), value: t.slice(start, end) });
  }
  bindings.sort((a, b) => a.at - b.at);
  function binding(name: string, at: number) {
    return bindings.filter(b => b.name === name && b.at < at && b.from < at && b.to > at).at(-1);
  }
  function identity(expr: Token[], at: number, depth = 0): string | undefined {
    if (depth > 8) return undefined;
    const http = expr.findIndex(x => names.get(x.value) === 'x402HTTPClient');
    if (http >= 0 && expr[http + 1]?.value === '(') return identity(argsAt(expr, http + 1)[0] ?? [], at, depth + 1);
    if (expr.length !== 1 || expr[0].kind !== 'id') return undefined;
    const b = binding(expr[0].value, at);
    if (b) return identity(b.value, b.at, depth + 1) ?? `binding:${b.at}`;
    return `external:${scope(at).from}:${expr[0].value}`;
  }
  function expand(expr: Token[], at: number, depth = 0): Token[] {
    if (depth > 6) return expr;
    if (expr.length === 1 && expr[0].kind === 'id') {
      const b = binding(expr[0].value, at);
      if (b) return expand(b.value, b.at, depth + 1);
    }
    const http = expr.findIndex(x => names.get(x.value) === 'x402HTTPClient');
    if (http >= 0 && expr[http + 1]?.value === '(') return expand(argsAt(expr, http + 1)[0] ?? [], at, depth + 1);
    return expr;
  }
  // Only configured, nonempty literal/object properties count as evidence.
  function configured(expr: Token[], keys: string[]): boolean {
    return expr.some((x, i) => keys.includes(x.value) && [':', '='].includes(expr[i + 1]?.value)
      && !!expr[i + 2] && !['false', 'False', 'null', 'None', 'undefined', '0', ''].includes(expr[i + 2].value)
      && !(['[', '{'].includes(expr[i + 2].value) && [']', '}'].includes(expr[i + 3]?.value)));
  }
  const registered = new Map<string, { at: number; policy: Token[]; guard: boolean }[]>();
  function register(key: string | undefined, entry: { at: number; policy: Token[]; guard: boolean }) {
    if (key) registered.set(key, [...(registered.get(key) ?? []), entry]);
  }
  for (const c of calls) {
    if (hooks.includes(c.name) && t[c.at - 1]?.value === '.') {
      register(identity([t[c.at - 2]], c.at), { at: c.at, policy: c.args.flat(), guard: false });
    }
    if (c.name === 'guard' && warden && c.args.length >= 2) {
      const policy = expand(c.args[1], c.at);
      const valid = positiveProperty(policy, ['maxPerCallUsd']) && positiveProperty(policy, ['maxDailyUsd']);
      if (valid) {
        register(identity(c.args[0], c.at), { at: c.at, policy, guard: true });
        // guard returns its supplied client; account for const guarded = guard(client, policy).
        for (const b of bindings.filter(b => b.value[0]?.start === t[c.at].start))
          register(`binding:${b.at}`, { at: c.at, policy, guard: true });
        if (!calls.some(w => wrappers.includes(w.name))) findings.push(finding('GUARD001', 'info', 'medium', f.file, t[c.at].line,
          'Warden guard has positive per-call and daily caps; no payment wrapper is present in this file.',
          'Pass this guarded client to the payment wrapper at the integration point and review runtime accounting.', 'pass'));
      } else findings.push(finding('GUARD001', 'low', 'low', f.file, t[c.at].line,
        'Warden guard configuration could not be verified.',
        "Pass guard(client, { maxPerCallUsd: '0.10', maxDailyUsd: '5' }) a positive policy before wrapping that same client; resolve dynamic policies manually.", 'review'));
    }
  }
  if (applicable) {
    const configs = calls.filter(c => /Client$|ClientSync$|FromConfig$/.test(c.name)).map(c => ({ c, tokens: c.args.flatMap(a => expand(a, c.at)) }));
    const flagged = new Set<number>();
    for (const { tokens } of configs) {
      for (let i = 0; i < tokens.length - 2; i++) {
        const x = tokens[i];
        if (![':', '='].includes(tokens[i + 1].value)) continue;
        if (['spendControls', 'spend_controls', 'SpendControls'].includes(x.value) && ['false', 'False', '0'].includes(tokens[i + 2].value)) {
          if (flagged.has(x.start)) continue; flagged.add(x.start);
          findings.push(finding('CFG001', 'high', 'high', f.file, x.line, 'Client spend controls are explicitly disabled.',
            'Remove spendControls: false (Python: spend_controls=False), or configure explicit per-payment caps and asset restrictions before enabling payment signing.'));
        }
        if (['allowedAssets', 'allowed_assets', 'AllowedAssets'].includes(x.value) && ['true', 'True'].includes(tokens[i + 2].value)
          && !positiveProperty(tokens, caps)) {
          if (flagged.has(x.start)) continue; flagged.add(x.start);
          findings.push(finding('CFG002', 'high', 'medium', f.file, x.line, 'All assets are enabled without a visible explicit per-payment cap in this configuration.',
            'Replace allowedAssets: true with an explicit asset allowlist and positive maxAmountPerPayment caps for each allowed asset; do not rely on the default USD cap for nondefault assets.'));
        }
      }
    }
    for (const c of calls.filter(c => wrappers.includes(c.name))) {
      const fromConfig = c.name.endsWith('FromConfig');
      const key = !fromConfig && c.args[1] ? identity(c.args[1], c.at) : undefined;
      const attached = key ? (registered.get(key) ?? []).filter(r => r.at < c.at) : [];
      const config = fromConfig ? c.args.flatMap(a => expand(a, c.at)) : expand(c.args[1] ?? [], c.at);
      const policy = [...config, ...attached.flatMap(r => r.policy)];
      const guarded = attached.some(r => r.guard);
      const knownClient = config.some(x => ['x402Client', 'x402ClientSync', 'Newx402Client'].includes(names.get(x.value) ?? ''));
      if (!attached.length) findings.push(finding('HOOK001', 'high', knownClient || fromConfig ? 'medium' : 'low', f.file, t[c.at].line,
        fromConfig ? 'The config wrapper creates its own client; hooks on another client do not protect it.'
          : 'No lifecycle hooks were found on the same client supplied to this payment wrapper before wrapping.',
        'Construct one x402Client, register onBeforePaymentCreation (and response/failure hooks for accounting) or guard(client, policy), then pass that exact client to wrapFetchWithPayment(fetch, client) / wrapAxiosWithPayment(axios, client).',
        knownClient || fromConfig ? 'fail' : 'review'));
      else findings.push(finding('HOOK001', 'info', 'medium', f.file, t[c.at].line,
        'Lifecycle registration was found on the supplied client before wrapping.',
        'Review hook behavior, execution order and transport failure accounting; static registration does not prove enforcement.', 'pass'));
      if (guarded) findings.push(finding('GUARD001', 'info', 'medium', f.file, t[c.at].line,
        'Warden guard is attached to the wrapped client with positive per-call and daily caps.',
        'Keep explicit merchant pins and a durable budget store appropriate to your deployment.', 'pass'));
      if (!configured(policy, prices)) findings.push(finding('PIN001', 'low', 'low', f.file, t[c.at].line,
        'No expected-price pin was visible for this payment client (heuristic).',
        'Compare the selected amount with an independently configured expectedPrice/pricePins value before signing, or configure warden maxPriceDriftPercent with a trusted baseline.', 'review'));
      if (!configured(policy, payees)) findings.push(finding('PIN001', 'low', 'low', f.file, t[c.at].line,
        'No payee allowlist or explicit pin was visible for this payment client (heuristic).',
        'Configure spendControls.allowedPayees or warden payToPins for the transport-observed origin; reject unexpected payTo changes before signing.', 'review'));
      if (!configured(policy, budgets)) findings.push(finding('BUDGET001', 'medium', 'low', f.file, t[c.at].line,
        'No cumulative budget was visible for this payment client (heuristic).',
        "Configure spendControls.maxCumulativeSpend with a window/store, or guard(client, { maxPerCallUsd: '0.10', maxDailyUsd: '5' }) with durable, atomic accounting for shared payers.", 'review'));
    }
    for (const c of calls.filter(c => ['createSIWxPayload', 'create_siwx_payload'].includes(c.name))) {
      // Patched helper takes (challenge, signer, responseUrl). Missing/empty URL
      // is actionable; a nonempty dynamic third argument is left to review.
      const url = c.args[2];
      if (!url?.length || (url.length === 1 && ['', 'undefined', 'null', 'None'].includes(url[0].value)))
        findings.push(finding('SIWX001', 'high', 'high', f.file, t[c.at].line,
          'Direct SIWx payload creation omits the 402 response URL.',
          'Pass the transport-observed 402 response URL as the third argument: createSIWxPayload(challenge, signer, response.url); abort on domain/URI mismatch before signing.'));
    }
    scanLoops(t, calls, bindings, f, findings);
  }
  scanSecrets(f, t, findings);
  return { findings, applicable };
}

/** Same-file heuristic only: does not claim to follow payment data through calls. */
function scanCustomPayment(f: SourceFile, t: Token[], calls: Call[]): Finding | undefined {
  if (!/\.(?:[cm]?[jt]sx?|py)$/i.test(f.file)) return;
  const official = t.some((x, i) => x.kind === 'string' && /^(?:@x402\/(?:core(?:\/client)?|fetch|axios)|x402(?:\/client|\/fetch|\/axios)?)$/.test(x.value)
    && ['from', '(', 'import'].includes(t[i - 1]?.value))
    || t.some((x, i) => x.kind === 'id' && x.value === 'x402' && ['from', 'import'].includes(t[i - 1]?.value));
  if (official || calls.some(c => hooks.includes(c.name)) || calls.some(c => c.name === 'guard')) return;
  const handles402 = t.some((x, i) => x.kind === 'number' && x.value === '402'
    && t.slice(Math.max(0, i - 6), i).some(v => v.kind === 'id' && /^(?:status|status_code|statusCode)$/.test(v.value)))
    || t.some((x, i) => x.kind === 'id' && /^(?:parsePaymentRequirements|parse_payment_requirements|parse_payment_request|payment_required)$/.test(x.value)
      && t[i + 1]?.value === '(' && !['def', 'function'].includes(t[i - 1]?.value));
  const header = t.some((x, i) => x.kind === 'string' && /^(?:x-payment(?:-authorization)?|payment-signature)$/i.test(x.value)
    && (t[i + 1]?.value === ':' || (t[i - 1]?.value === '[' && t[i + 1]?.value === ']' && t[i + 2]?.value === '=')
      || (t[i - 1]?.value === '(' && ['set', 'append'].includes(t[i - 2]?.value) && t[i + 1]?.value === ',')));
  const signing = t.find((x, i) => {
    if (x.kind !== 'id' || t[i + 1]?.value !== '(' || ['def', 'function'].includes(t[i - 1]?.value)) return false;
    if (['signTypedData', 'sign_typed_data'].includes(x.value)) return true;
    if (!['sign', 'signMessage', 'sign_message', 'sign_and_send_transaction'].includes(x.value)) return false;
    const context = [...t.slice(Math.max(0, i - 3), i), ...argsAt(t, i + 1).flat()];
    return context.some(v => v.kind === 'id' && /keypair/i.test(v.value));
  });
  if (!handles402 || !header || !signing) return;
  return finding('CUSTOM001', 'medium', 'medium', f.file, signing.line,
    "The payment path bypasses SDK hooks, so SDK spend controls and the warden guard don't see it; review limits manually.",
    'Use the official SDK client with the guard, or add your own per-call and daily caps before signing.', 'review');
}

function scanLoops(t: Token[], calls: Call[], bindings: Binding[], f: SourceFile, findings: Finding[]) {
  const paidNames = new Set(bindings.filter(b => calls.some(c => wrappers.includes(c.name) && b.value[0]?.start === t[c.at].start)).map(b => b.name));
  for (let i = 0; i < t.length; i++) {
    if (!['for', 'while', 'do'].includes(t[i].value) || t[i].kind !== 'id') continue;
    let headEnd = i, end = i;
    if (t[i + 1]?.value === '(') {
      headEnd = closeAt(t, i + 1);
      end = t[headEnd + 1]?.value === '{' ? closeAt(t, headEnd + 1) : t.findIndex((x, j) => j > headEnd && x.value === ';');
      if (end < 0) end = t.length - 1;
    } else if (t[i].value === 'do' && t[i + 1]?.value === '{') end = closeAt(t, i + 1);
    else {
      // Python indentation and Go's brace form, bounded to the lexical block.
      const startIndent = f.text.slice(f.text.lastIndexOf('\n', t[i].start) + 1, t[i].start).length;
      let j = i + 1;
      while (j < t.length && t[j].line === t[i].line && t[j].value !== '{') j++;
      headEnd = j;
      if (t[j]?.value === '{') end = closeAt(t, j);
      else {
        end = j;
        while (end < t.length) {
          const indent = f.text.slice(f.text.lastIndexOf('\n', t[end].start) + 1, t[end].start).length;
          if (t[end].line > t[i].line && indent <= startIndent) break;
          end++;
        }
      }
    }
    const header = t.slice(i, headEnd + 1);
    const body = t.slice(headEnd + 1, end + 1);
    const numericBound = header.some((x, j) => ['<', '>'].includes(x.value)
      && header.slice(j + 1, j + 3).some(v => v.kind === 'number' || /^(?:MAX_\w+|maxRetries|maxAttempts|retryLimit)$/.test(v.value)))
      || header.some((x, j) => x.value === 'range' && header[j + 2]?.kind === 'number');
    // A finite collection is a bounded loop. Budget enforcement is checked separately.
    const finiteCollection = header.some(x => ['of', 'in', 'range'].includes(x.value)) && !header.some(x => ['count', 'cycle', 'repeat'].includes(x.value));
    const hasExit = body.some(x => x.kind === 'id' && ['break', 'return'].includes(x.value));
    const paid = body.find((x, j) => paidNames.has(x.value) && body[j + 1]?.value === '(');
    if (paid && !numericBound && !finiteCollection && !hasExit)
      findings.push(finding('LOOP001', 'high', 'medium', f.file, paid.line,
        'A payment-wrapped call occurs in a loop with no visible attempt cap or exit.',
        'Bound the loop (for example attempt < 3), stop retries after payment authorization, and enforce one cumulative budget across all attempts. Reconcile uncertain settlements before retrying.'));
  }
  // Common retry combinators: do not assume an unrelated timeout is an attempt cap.
  for (let i = 0; i < t.length - 1; i++) {
    if (!['retry', 'pRetry', 'withRetry'].includes(t[i].value) || t[i + 1].value !== '(') continue;
    const args = argsAt(t, i + 1).flat();
    if (args.some((x, j) => paidNames.has(x.value) && args[j + 1]?.value === '(')
      && !positiveProperty(args, ['retries', 'maxRetries', 'maxAttempts', 'attempts']))
      findings.push(finding('LOOP001', 'high', 'low', f.file, t[i].line,
        'A retry helper encloses a payment-wrapped call without a visible attempt cap.',
        'Set an explicit retries/maxAttempts bound and share a cumulative budget across retries; verify the helper defaults manually.', 'review'));
  }
}

function scanSecrets(f: SourceFile, t: Token[], findings: Finding[]) {
  const lines = new Set<number>();
  const sensitiveName = /(?:private[_-]?key|secret[_-]?key|mnemonic|seed[_-]?phrase)/i;
  function secret(value: string, named: boolean): boolean {
    if (/\$\{|process\.env|os\.(?:environ|getenv)|getenv\(|YOUR_|REPLACE_|EXAMPLE|<[^>]+>/i.test(value)) return false;
    if (/-----BEGIN (?:EC |RSA |OPENSSH )?PRIVATE KEY-----/.test(value)) return true;
    if (/^(?:0x)?[a-f\d]{64}$/i.test(value)) return named; // avoid hashes/transaction IDs
    if (named && /^[1-9A-HJ-NP-Za-km-z]{80,100}$/.test(value)) return true;
    if (named && /^\s*(?:[a-z]+\s+){11,23}[a-z]+\s*$/.test(value) && [12, 15, 18, 21, 24].includes(value.trim().split(/\s+/).length)) return true;
    if (named && /^\[\s*\d+(?:\s*,\s*\d+){31,63}\s*\]$/.test(value)) return true;
    return false;
  }
  function add(line: number) {
    if (lines.has(line)) return; lines.add(line);
    findings.push(finding('SECRET001', 'critical', 'high', f.file, line,
      'Possible embedded signing key or mnemonic [REDACTED].',
      'Rotate/revoke the exposed signer immediately, remove the value from source and repository history, and load it from a secret manager or environment variable. No secret value is included in this report.'));
  }
  for (let i = 0; i < t.length; i++) {
    if (t[i].value === '[' && t[i].kind === 'punct') {
      const previous = t.slice(Math.max(0, i - 10), i);
      if (previous.some(x => sensitiveName.test(x.value) || ['fromSecretKey', 'fromSeed'].includes(x.value))) {
        const end = closeAt(t, i), values = t.slice(i + 1, end).filter(x => x.value !== ',');
        if ([32, 64].includes(values.length) && values.every(x => x.kind === 'number' && /^\d+$/.test(x.value) && +x.value <= 255)) add(t[i].line);
      }
    }
    if (t[i].kind !== 'string') continue;
    const previous = t.slice(Math.max(0, i - 4), i);
    const named = previous.some(x => sensitiveName.test(x.value) || ['privateKeyToAccount', 'fromSecretKey', 'fromSeed', 'mnemonicToAccount'].includes(x.value));
    if (secret(t[i].value, named)) add(t[i].line);
  }
  // .env is read as text, never sourced; presence does not prove git tracking.
  if (/^\.env(?:\.|$)/.test(f.file.split('/').at(-1)!)) {
    f.text.split(/\r?\n/).forEach((line, i) => {
      const m = line.match(/^\s*(?:export\s+)?([\w]+)\s*=\s*(.*?)\s*$/);
      if (m && sensitiveName.test(m[1]) && secret(m[2].replace(/\s+#.*$/, '').replace(/^["']|["']$/g, ''), true)) add(i + 1);
    });
  }
}
