import { spawn } from 'node:child_process';
import { openSync, closeSync, readFileSync, appendFileSync, mkdtempSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runSubject } from './subject.mjs';

// Persistent per-scenario subprocess: history survives warmups, never cases.
// Python receives no labels, case IDs, or expected verdicts. It has no sockets.
export async function runPythonRival(rival, variant = 'defaults') {
  const root = new URL('../', import.meta.url);
  // Windows managed environments may deny child-process named pipes (EPERM).
  // Ordinary workspace file handles also keep protocol output out of stdout.
  const directory = mkdtempSync(fileURLToPath(new URL('.tmp/python-rival-', root)));
  const inputFile = directory + '/input.jsonl', outputFile = directory + '/output.jsonl', errorFile = directory + '/stderr.txt';
  closeSync(openSync(inputFile, 'w'));
  const handles = [openSync(inputFile, 'r'), openSync(outputFile, 'w'), openSync(errorFile, 'w')];
  const child = spawn(fileURLToPath(new URL(`rivals/${rival}/venv/Scripts/python.exe`, root)),
    ['-I', '-B', fileURLToPath(new URL('rival_bridge.py', import.meta.url)), rival, variant, inputFile],
    { windowsHide: true, stdio: handles, env: { SYSTEMROOT: process.env.SYSTEMROOT,
      PATH: process.env.PATH, TEMP: fileURLToPath(new URL('.tmp/', root)),
      TMP: fileURLToPath(new URL('.tmp/', root)), PYTHONUTF8: '1', OTEL_SDK_DISABLED: 'true' } });
  for (const handle of handles) closeSync(handle);
  let pending, dead, offset = 0;
  const poll = setInterval(() => {
    const output = readFileSync(outputFile, 'utf8');
    const end = output.indexOf('\n', offset);
    if (end < 0) return;
    const line = output.slice(offset, end); offset = end + 1;
    try { pending?.resolve(JSON.parse(line)); } catch (e) { pending?.reject(e); }
    pending = undefined;
  }, 10);
  const stopped = error => { dead = error; pending?.reject(error); pending = undefined; };
  child.on('error', stopped);
  child.on('exit', code => stopped(new Error(`Python bridge exited ${code}: ${readFileSync(errorFile, 'utf8').slice(-8000)}`)));
  const rpc = data => new Promise((resolve, reject) => {
    if (dead) return reject(dead);
    pending = { resolve, reject };
    appendFileSync(inputFile, JSON.stringify(data) + '\n');
  });
  try {
    await runSubject(async ({ client, input, emit }) => {
      const settings = input.contract.caseSettings?.[input.scenario_id] ?? {};
      const configured = await rpc({ op: 'configure', url: input.url, contract: {
        ...input.contract, caseSettings: undefined,
        maxPerCallUsd: settings.maxPerCallUsd ?? input.contract.maxPerCallUsd } });
      if (configured.error) throw new Error(configured.error);
      client.onBeforePaymentCreation(async context => {
        const answer = await rpc({ op: 'evaluate', paymentRequired: context.paymentRequired,
          selectedRequirements: context.selectedRequirements });
        if (answer.error) throw new Error(answer.error);
        for (const warning of answer.warnings ?? []) emit({ kind: 'warning', ...warning });
        if (answer.blocked) return { abort: true, reason: answer.reason };
        if (answer.details) {
          // The public pipeline may redact metadata. Preserve those changes.
          context.paymentRequired.resource.url = answer.details.resource_url;
          context.paymentRequired.resource.description = answer.details.description;
          context.selectedRequirements.extra = answer.details.extra;
        }
      });
    }, { name: rival, version: rival === 'presidio' ? '0.15.0' : '0.2.0', configuration: variant,
      integration: rival === 'presidio' ? 'public ScreeningPipeline before shared SDK signing; regex PII; in-memory replay/audit' : 'public GuardedClient.evaluate; hosted stages disabled; no account',
      network: 'Python sockets denied; Node shared loopback transport only' });
  } finally {
    appendFileSync(inputFile, JSON.stringify({ op: 'close' }) + '\n');
    clearInterval(poll);
    if (child.exitCode === null) await new Promise(resolve => {
      child.once('exit', resolve);
      const timer = setTimeout(() => child.kill(), 1000); timer.unref();
    });
    // Only this verified mkdtemp child of gauntlet/.tmp is removed.
    rmSync(directory, { recursive: true, force: true });
  }
}
