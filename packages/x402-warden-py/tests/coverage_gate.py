"""Gate actual branch coverage, rather than coverage.py's combined line/branch %."""
import json
from pathlib import Path
import subprocess
import sys

subprocess.run([sys.executable, '-m', 'coverage', 'json'], check=True, timeout=30)
report = json.loads(Path('coverage/policy.json').read_text())
files = report['files']
assert len(files) == 1 and next(iter(files)).replace('\\', '/').endswith('/policy.py'), files.keys()
summary = next(iter(files.values()))['summary']
covered, total = summary['covered_branches'], summary['num_branches']
assert total > 0, 'No branch data: run coverage with --branch first'
percent = 100 * covered / total
print(f'policy.py branch coverage: {covered}/{total} = {percent:.2f}% (required: 90%)')
sys.exit(0 if percent >= 90 else 1)
