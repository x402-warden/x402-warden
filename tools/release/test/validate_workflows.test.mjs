import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseWorkflow, validateWorkflow } from '../validate_workflows.mjs';
import { renderMarkdown } from '../build_docs.mjs';
import { checkReleaseVersions } from '../check_versions.mjs';

const pin = 'actions/checkout@' + 'a'.repeat(40);
const fixture = (action = pin, permissions = 'permissions: {contents: read}\n', event = 'pull_request') =>
  `name: Test\non: [${event}]\n${permissions}jobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: ${action}\n`;

test('SHA pins and local actions pass with inherited permissions', () => {
  assert.deepEqual(validateWorkflow(fixture()), []);
  assert.deepEqual(validateWorkflow(fixture('./.github/actions/test')), []);
  assert.equal(parseWorkflow(fixture()).on[0], 'pull_request');
});

test('rejects tags, short SHAs, expressions and unpinned reusable workflows', () => {
  for (const action of ['actions/checkout@v7', 'actions/checkout@abc123', 'actions/checkout',
    '${{ inputs.action }}', 'docker://alpine:latest', 'org/repo/.github/workflows/test.yml@main']) {
    assert.match(validateWorkflow(fixture(action)).join(), /40-hex SHA/, action);
  }
});

test('requires effective permissions on every job; job scopes and empty deny-all are valid', () => {
  assert.match(validateWorkflow(fixture(pin, '')).join(), /permissions missing/);
  const jobPermissions = fixture(pin, '').replace('    runs-on:', '    permissions: {contents: read}\n    runs-on:');
  assert.deepEqual(validateWorkflow(jobPermissions), []);
  assert.deepEqual(validateWorkflow(fixture(pin, 'permissions: {}\n')), []);
  assert.match(validateWorkflow(fixture(pin, 'permissions: null\n')).join(), /invalid permissions/);
  assert.match(validateWorkflow(jobPermissions + '  other:\n    runs-on: ubuntu-latest\n').join(), /job other: permissions missing/);
});

test('forbids target events in scalar, sequence and mapping forms', () => {
  for (const on of ['pull_request_target', '[push, pull_request_target]', '{pull_request_target: {}}',
    '\n  "pull_request_target":']) {
    const source = fixture().replace('on: [pull_request]', `on: ${on}`);
    assert.match(validateWorkflow(source).join(), /pull_request_target is forbidden/);
  }
});

test('duplicate keys fail at every mapping depth, including flow and quoted keys', () => {
  for (const source of [fixture() + 'name: Duplicate\n',
    fixture().replace('permissions: {contents: read}', 'permissions: {contents: read, "contents": write}'),
    fixture().replace('    runs-on: ubuntu-latest', '    runs-on: ubuntu-latest\n    "runs-on": windows-latest'),
    fixture().replace(`      - uses: ${pin}`, `      - uses: ${pin}\n        uses: ${pin}`)]) {
    assert.match(validateWorkflow(source).join(), /duplicate key/);
  }
});

test('literal scripts are scalars, and comments and quoted values are handled', () => {
  const source = fixture().replace(`      - uses: ${pin}`, `      - uses: '${pin}' # version\n      - run: |\n          uses: unpinned\n          on: pull_request_target\n          echo '# harmless'`);
  assert.deepEqual(validateWorkflow(source), []);
  assert.deepEqual(validateWorkflow(source.replace('run: |', 'run: >-')), []);
  const afterScript = fixture().replace(`      - uses: ${pin}`, '      - run: |\n          echo test\n        uses: actions/checkout@main');
  assert.match(validateWorkflow(afterScript).join(), /40-hex SHA/);
});

test('malformed and unsupported YAML fails closed', () => {
  for (const source of [fixture().replace('permissions: {contents: read}', 'permissions: {contents: read'),
    fixture().replace('permissions: {contents: read}', 'permissions: *shared'),
    fixture().replace('permissions: {contents: read}', 'permissions: &shared {}'),
    fixture().replace('    runs-on:', '\truns-on:'), fixture() + '---\n',
    fixture().replace('    runs-on: ubuntu-latest', '    runs-on: ubuntu-latest\n    malformed')]) {
    assert.match(validateWorkflow(source).join(), /YAML:/);
  }
});

test('site renderer escapes HTML and code, preserves anchors and rewrites links', () => {
  const pages = new Map([['docs/holds.md', ''], ['README.md', '']]);
  const markdown = '# Lost response\n\n[Holds](holds.md#lost-response) [Source](../examples/holds/run.mjs)\n\n<script>alert(1)</script>\n\n```js\nuses: ignored\n<img>\n```\n';
  const html = renderMarkdown(markdown, 'docs/index.md', 'index.html', pages);
  assert.match(html, /id="lost-response"/);
  assert.match(html, /href="docs\/holds.html#lost-response"/);
  assert.match(html, /\/blob\/main\/examples\/holds\/run.mjs/);
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /<pre><code>uses: ignored\n&lt;img&gt;<\/code><\/pre>/);
  assert.doesNotMatch(html, /<script>|<img>/);
  assert.match(renderMarkdown('[Unsafe](javascript:alert)', 'docs/index.md', 'index.html', pages), /href="#"/);
});

test('all new workflow files pass', () => {
  for (const name of ['release', 'docs-pages', 'secret-scan']) {
    const source = readFileSync(new URL(`../../../.github/workflows/${name}.yml`, import.meta.url), 'utf8');
    assert.deepEqual(validateWorkflow(source), [], name);
  }
});

test('prerelease dispatch isolates registry jobs and attaches checksummed private draft assets', () => {
  const workflow = parseWorkflow(readFileSync(new URL('../../../.github/workflows/release.yml', import.meta.url), 'utf8'));
  const inputs = workflow.on.workflow_dispatch.inputs;
  assert.equal(inputs.dry_run.default, true);
  assert.equal(inputs.prerelease.default, false);
  assert.equal(inputs.release_tag.default, 'v1.0.1-beta.1');
  for (const name of ['npm', 'pypi']) assert.equal(workflow.jobs[name].if, '${{ !inputs.prerelease }}');
  const job = workflow.jobs.prerelease;
  assert.equal(job.if, "${{ github.event_name == 'workflow_dispatch' && inputs.prerelease && inputs.dry_run }}");
  assert.equal(job.needs, 'verify');
  assert.deepEqual(job.permissions, { contents: 'write' });
  assert.equal(job.environment, undefined);
  const verify = workflow.jobs.verify.steps;
  const guard = verify.find(step => step.name === 'Require safe prerelease inputs');
  assert.equal(guard.if, '${{ inputs.prerelease }}');
  assert.match(guard.run, /\[\[ "\$DRY_RUN" = true \]\]/);
  const versions = verify.find(step => step.name === 'Verify release versions');
  assert.equal(versions.env.PRERELEASE, '${{ inputs.prerelease }}');
  assert.match(versions.run, /if \[\[ "\$PRERELEASE" = true \]\]; then args\+=\("\$RELEASE_TAG"\)/);
  assert.match(versions.run, /node tools\/release\/check_versions\.mjs/);
  const consumer = verify.find(step => step.run?.includes('consumer_install.mjs'));
  assert.equal(consumer.if, '${{ !inputs.prerelease }}');
  const scripts = job.steps.map(step => step.run || '').join('\n');
  assert.doesNotMatch(scripts, /npm publish|twine upload|gh-action-pypi-publish/);
  assert.match(scripts, /sha256sum .* > SHA256SUMS/);
  assert.match(scripts, /gh api "repos\/\$GH_REPO" --jq \.private/);
  assert.match(scripts, /gh release create .*dist\/\*.*--target "\$RELEASE_SHA" --draft --prerelease/);
});

const release = { npmGuard: '1.0.1', pythonGuard: '1.0.1', doctor: '0.9.1', ref: 'refs/tags/v1.0.1' };

test('release accepts a separately versioned doctor preview', () => {
  assert.doesNotThrow(() => checkReleaseVersions(release));
  assert.doesNotThrow(() => checkReleaseVersions({ ...release, doctor: '0.10.0-beta.1+build.2' }));
  assert.doesNotThrow(() => checkReleaseVersions({ ...release, ref: 'refs/heads/main' }));
});

test('release requires both guards to match the publishing tag', () => {
  for (const versions of [{ npmGuard: '1.0.2' }, { pythonGuard: '1.0.2' }]) {
    assert.throws(() => checkReleaseVersions({ ...release, ...versions }), /Guard versions differ/);
  }
  assert.throws(() => checkReleaseVersions({ ...release, ref: 'refs/tags/v1.0.2' }), /must match refs\/tags\/v1\.0\.1/);
  assert.throws(() => checkReleaseVersions({ ...release, ref: 'refs/tags/v1.0.1-beta.1' }), /must match/);
});

test('doctor version must be a zero-major semantic version', () => {
  for (const doctor of ['1.0.1', '0.9', '0.09.0', '00.9.0', '0.9.0-beta.01', '0.9.0\n', '0.9.0+build_2']) {
    assert.throws(() => checkReleaseVersions({ ...release, doctor }), /Doctor version.*must be a 0.x semantic version/s);
  }
});

test('private draft beta tags identify the version of both guard artifacts', () => {
  const ref = 'refs/heads/main';
  assert.doesNotThrow(() => checkReleaseVersions({ ...release, ref, draftTag: 'v1.0.1-beta.1' }));
  const historical = { ...release, npmGuard: '0.9.0', pythonGuard: '0.9.0', doctor: '0.9.0', draftTag: 'v0.9.0-beta.1' };
  assert.doesNotThrow(() => checkReleaseVersions({ ...historical, ref }));
  assert.doesNotThrow(() => checkReleaseVersions({ ...historical, ref: 'refs/tags/v0.9.0-beta.1' }));
  for (const draftTag of ['v0.9.0-beta.1', 'v1.0.1-beta.0', 'v1.0.1-beta.01', 'v1.0.1-beta.1\n', '']) {
    assert.throws(() => checkReleaseVersions({ ...release, ref, draftTag }), /Draft tag/);
  }
  assert.throws(() => checkReleaseVersions({ ...release, ref, draftTag: 'v1.0.1-beta.1', pythonGuard: '0.9.0' }), /Guard versions differ/);
});
