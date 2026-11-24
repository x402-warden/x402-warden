import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const stable = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;

export function checkDoctorVersion(version) {
  const preview = /^0\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.exec(version);
  if (!preview || preview[0] !== version ||
      preview[1]?.split('.').some(identifier => /^0\d+$/.test(identifier))) {
    throw new Error(`Doctor version ${version} must be a 0.x semantic version`);
  }
}

export function checkReleaseVersions({ npmGuard, pythonGuard, doctor, ref, draftTag }) {
  if (npmGuard !== pythonGuard) {
    throw new Error(`Guard versions differ (npm ${npmGuard}, Python ${pythonGuard})`);
  }
  if (typeof npmGuard !== 'string' || stable.exec(npmGuard)?.[0] !== npmGuard) {
    throw new Error(`Guard version ${npmGuard} must be a stable semantic version`);
  }
  checkDoctorVersion(doctor);

  const expectedRef = `refs/tags/v${npmGuard}`;
  if (draftTag !== undefined) {
    const beta = /^v([0-9.]+)-beta\.[1-9]\d*$/.exec(draftTag);
    if (!beta || beta[0] !== draftTag || beta[1] !== npmGuard) {
      throw new Error(`Draft tag ${draftTag} must be v${npmGuard}-beta.N (N >= 1)`);
    }
    if (ref === `refs/tags/${draftTag}`) return;
  }
  if (ref.startsWith('refs/tags/') && ref !== expectedRef) {
    throw new Error(`Release ref ${ref} must match ${expectedRef}`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [pythonGuard, ref, draftTag] = process.argv.slice(2);
    if (!pythonGuard || !ref || process.argv.length > 5) {
      throw new Error('Usage: node check_versions.mjs PYTHON_GUARD_VERSION RELEASE_REF [DRAFT_TAG]');
    }
    const npmVersion = name =>
      JSON.parse(readFileSync(new URL(`../../packages/${name}/package.json`, import.meta.url), 'utf8')).version;
    checkReleaseVersions({
      npmGuard: npmVersion('x402-warden'),
      pythonGuard,
      doctor: npmVersion('x402-warden-doctor'),
      ref,
      draftTag,
    });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
