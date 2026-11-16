import { runSubject } from './subject.mjs';
await runSubject(async () => {}, { name: 'baseline', core: '2.30.0', fetch: '2.30.0', spendControls: 'official defaults', scheme: 'local fake exact; not EVM' });
