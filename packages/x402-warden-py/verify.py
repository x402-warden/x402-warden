"""Build and verify the floor/latest official SDK matrix using only PyPI installs.

Run with the project-local venv's Python. Tests forbid non-loopback connections.
"""
import json
import os
from pathlib import Path
import subprocess
import re
import sys
import tomllib
import uuid

ROOT = Path(__file__).resolve().parent
if sys.prefix == sys.base_prefix or not Path(sys.prefix).resolve().is_relative_to(ROOT):
    raise SystemExit("Run verify.py with a virtualenv inside this package (for example .venv).")
os.chdir(ROOT)
environment = os.environ.copy()
environment.update(HTTP_PROXY="", HTTPS_PROXY="", ALL_PROXY="", NO_PROXY="pypi.org,files.pythonhosted.org,127.0.0.1,localhost", PIP_NO_INDEX="0", TEMP=str(ROOT / ".tmp"), TMP=str(ROOT / ".tmp"))
(ROOT / ".tmp").mkdir(exist_ok=True)


def run(*arguments):
    completed = subprocess.run([sys.executable, "-I", *arguments], cwd=ROOT, env=environment, text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    print(completed.stdout, end="", flush=True)
    completed.check_returncode()
    return completed.stdout


def pip(*arguments):
    run("pip_local.py", *arguments, "--isolated", "--disable-pip-version-check", "--index-url", "https://pypi.org/simple", "--cache-dir", str(ROOT / ".pip-cache"))


# Check generated fixtures without regenerating or writing outside this lane.
run("-B", str(ROOT.parent.parent / "tools" / "gen_policy_vectors.py"), "--check")
run("build_local.py")
package_version = tomllib.loads((ROOT / "pyproject.toml").read_text(encoding="utf-8"))["project"]["version"]
pip("install", "--force-reinstall", "--no-deps", str(ROOT / "dist" / f"x402_warden-{package_version}-py3-none-any.whl"))
results = []
for requirement in ("x402[httpx,requests]==2.20.0", "x402[httpx,requests]==2.27.0"):
    pip("install", "--upgrade", requirement)
    # A fresh interpreter is intentional: SDK imports must not survive upgrades.
    version = subprocess.check_output([sys.executable, "-I", "-c", "from importlib.metadata import version; print(version('x402'))"], text=True).strip()
    print(f"Verifying official x402 {version}", flush=True)
    tests = run("-m", "pytest", "-q", "--basetemp=" + str(ROOT / ".tmp" / ("pytest-" + uuid.uuid4().hex)))
    report_path = ROOT / ".tmp" / f"vectors-{version}.json"
    run("-m", "x402_warden.vectors", str(ROOT.parent.parent / "spec" / "policy" / "vectors"), "--report", str(report_path))
    vector_report = json.loads(report_path.read_text(encoding="utf-8"))
    results.append({"sdk": version, "python": sys.version, "pytest_passed": int(re.search(r"(\d+) passed", tests)[1]), **vector_report})
(ROOT / "verification.json").write_text(json.dumps(results, indent=2) + "\n", encoding="utf-8")
