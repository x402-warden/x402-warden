import { scanProject, shouldFail } from './index.js';
import { formatBadge, formatHuman, formatSarif } from './report.js';
import { severityRank, type Severity } from './types.js';
import { writeFile } from 'node:fs/promises';

const help = `Usage: x402-warden-doctor [directory] [--json | --sarif | --badge] [--output file] [--fail-on high] [--include-tests] [--ignore glob]

Scan local source and dependency files without executing project code or using the network.
Output goes to stdout; redirect --badge to a .svg file, --sarif to a .sarif file.
--output <file>  Write the report as UTF-8 directly (avoids PowerShell redirection encoding).
--fail-on <critical|high|medium|low|info>  Exit 1 on findings at/above threshold (default: high).
--include-tests  Include test/fixture directories and *.test.* / *.spec.* files.
--ignore <glob>  Exclude a root-relative path glob; repeat to add patterns. Also reads .x402doctorignore.
Exit 0: below threshold; 1: threshold reached; 2: invalid invocation, read error or incomplete scan.
`;
export interface CliOutput { stdout(text: string): void; stderr(text: string): void }
export async function main(argv: string[], output: CliOutput = {
  stdout: text => { process.stdout.write(text); }, stderr: text => { process.stderr.write(text); },
}): Promise<number> {
  let directory = '.', targetSet = false, mode = 'human', threshold: Severity = 'high', includeTests = false;
  let outputFile: string | undefined;
  const ignore: string[] = [];
  try {
    for (let i = 0; i < argv.length; i++) {
      const arg = argv[i];
      if (arg === '--help' || arg === '-h') { output.stdout(help); return 0; }
      if (arg === '--version') { output.stdout('0.9.1\n'); return 0; }
      if (['--json', '--sarif', '--badge'].includes(arg)) {
        if (mode !== 'human') throw new Error('Choose only one output format.');
        mode = arg.slice(2);
      } else if (arg === '--fail-on' || arg.startsWith('--fail-on=')) {
        const value = arg.includes('=') ? arg.split('=')[1] : argv[++i];
        if (!Object.hasOwn(severityRank, value ?? '')) throw new Error('Invalid --fail-on severity.');
        threshold = value as Severity;
      } else if (arg === '--output') {
        outputFile = argv[++i];
        if (!outputFile || outputFile.startsWith('-')) throw new Error('Missing output file.');
      } else if (arg === '--ignore' || arg.startsWith('--ignore=')) {
        const value = arg.startsWith('--ignore=') ? arg.slice('--ignore='.length) : argv[++i];
        if (!value || value.startsWith('-')) throw new Error('Missing ignore glob.');
        ignore.push(value);
      } else if (arg === '--include-tests') includeTests = true;
      else if (arg.startsWith('-')) throw new Error('Unknown CLI option. Use --help.');
      else {
        if (targetSet) throw new Error('Specify one scan directory.');
        directory = arg; targetSet = true;
      }
    }
    const report = await scanProject(directory, { includeTests, ignore });
    const rendered = mode === 'json' ? JSON.stringify(report, null, 2) + '\n' : mode === 'sarif'
      ? JSON.stringify(formatSarif(report), null, 2) + '\n' : mode === 'badge' ? formatBadge(report) : formatHuman(report);
    if (outputFile) await writeFile(outputFile, rendered, 'utf8');
    else output.stdout(rendered);
    return report.incomplete ? 2 : shouldFail(report, threshold) ? 1 : 0;
  } catch {
    // Never echo user input, source content, filesystem exceptions or secrets.
    output.stderr('x402-warden-doctor: unable to scan or invalid arguments. Use --help; verify the local directory and permissions.\n');
    return 2;
  }
}
