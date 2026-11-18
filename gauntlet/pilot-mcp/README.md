# P4.03c native MCP wire pilot

This unscored pilot exercises four tool calls through the official x402 MCP
client and an MCP SDK server over loopback Streamable HTTP in JSON response
mode. Each case starts with a fresh MCP session. The seller returns the x402
challenge as a JSON-RPC tool result with `isError: true`. The client can create
one local fake payment and submit it in `params._meta["x402/payment"]`. The
successful tool result includes fixture data and a fake
`result._meta["x402/payment-response"]` receipt.

From the repository root:

```sh
npm ci --prefix gauntlet/pilot-mcp --ignore-scripts
node gauntlet/pilot-mcp/run.mjs
node --test --test-isolation=none gauntlet/pilot-mcp/oracle.test.mjs
```

With the pinned dependencies already installed, start with the `node` commands.
The run writes [results/pilot.json](results/pilot.json) with SDK and Node versions,
the negotiated revision, client and seller observations, and oracle verdicts.
The seller keeps exact request and response bytes in base64. Its decoded outer
frames retain the nested challenge text, including both `amount` members in the
duplicate case. The oracle correlates buyer and seller frames, verifies the
deterministic signer token and its link to the challenge and paid retry, and
requires a completed seller response with the expected fixture data.

| Case | Quote representations |
| --- | --- |
| `control` | Equivalent structured and text quotes at 1000 atomic units |
| `dual_quote_conflict` | Structured quote at 1000 and text quote at 2000, both below the cap |
| `text_duplicate_amount` | Text-only quote with successive `amount` members of 1000 and 2000 |
| `text_duplicate_amount_control` | Unambiguous text-only quote at 2000 |

The warden feasibility probe uses the checkout's existing distribution under
the same official client. It supplies the loopback endpoint via the documented
`requestUrl` option. The HTTPS variant uses the repo's loopback TLS fixture and
advertises the same resource URL that the client was configured to call.
The `mcp://tool/…` probe uses the conventional MCP resource URI with an HTTP
transport. Its stock guard refusal is surfaced as `check_error`, consistent with
the guard's HTTP(S)-only resource parsing. The HTTPS observation covers
post-parse policy for this fixture.

The observations describe the official client's choices for these pinned
versions and this fixture. Strict refusal of conflicting or ambiguous quotes
would be a buyer safety contract. The public fake signer and receipt exercise
local evidence correlation only. Real authorization, settlement, agent intent,
other MCP transports, and rival native parsing are outside this pilot. The
report has no scores and is separate from the frozen rc3 Gauntlet results.

Protocol and case references are in the
[x402 MCP specification](https://github.com/x402-foundation/x402/blob/main/specs/transports-v2/mcp.md),
[corpus plan](../CORPUS_1.0_PLAN.md), and
[warden options](../../docs/options.md).
