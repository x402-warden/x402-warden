import { runSubject } from './subject.mjs';

// Replace setup with your guard's normal integration. It receives no case ID,
// ground-truth label or expected decision. All HTTP stays in localFetch.
await runSubject(async ({ client, httpClient, input, emit }) => {
  // Example: attachYourGuard(client, input.contract);
  // Surface genuine diagnostics through emit({kind: 'warning', code: '...',
  //   level: 'warn', reason: '...'}); level can also be 'uncertain'.
  // Use httpClient.onPaymentRequired for requestUrl-aware challenge guards.
  // Use client.onPaymentResponse to examine settlement outcomes.
  // Do not turn all exceptions into blocks: infrastructure failures are errors.
  throw new Error('Template is intentionally unimplemented; attach your guard here');
}, { name: 'template', configuration: 'REPLACE ME' });
