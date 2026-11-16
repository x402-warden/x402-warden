"""Separate Python process: read the exact serialized corpus from stdin."""
import json
from pathlib import Path
import sys
ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0,str(ROOT/'packages/x402-warden-py/src'))
sys.path.insert(0,str(ROOT/'packages/x402-warden-py/tests'))
from property_runner import run_case
if '--versions' in sys.argv:
    from importlib.metadata import version
    print(json.dumps(dict(hypothesis=version('hypothesis'),coverage=version('coverage'))))
    sys.exit(0)
cases=json.load(sys.stdin)
json.dump([run_case(c['group'],c['input']) for c in cases],sys.stdout,ensure_ascii=True)
print()
