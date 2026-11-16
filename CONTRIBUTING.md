# Contributing

Reproduce behavior with the local range or a minimal SDK fixture. Explain the
expected policy decision and the ledger state after failure. Keep runtime changes
consistent with the [policy specification](spec/policy/README.md) and both
language implementations.

From the repository root, install and run the applicable suites:

```sh
npm ci --prefix packages/x402-warden
npm test --prefix packages/x402-warden
python -m pip install -e "packages/x402-warden-py[test]"
cd packages/x402-warden-py
python -m pytest
cd ../..
npm ci --prefix gauntlet
npm test --prefix gauntlet
npm ci --prefix packages/x402-warden-compat
node examples/holds/run.mjs
node examples/quickstart/check.mjs
python tools/gen_reason_docs.py --check
python -m unittest discover -s tools -p test_gen_reason_docs.py
node tools/check_links.mjs
```

Set `PYTHON` to the Python executable for Node example runners when needed.
Regenerate [reason codes](docs/reason-codes.md) from the JSON catalogue rather
than editing its rendered table. Keep runnable documentation fences byte-identical
to their example files. Report suspected vulnerabilities through
[the reporting channel](SECURITY.md).
