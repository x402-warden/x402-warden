"""Run with each rival venv: python -I -B test/rival-offline.py RIVAL.

Imports the actual bridge, then proves that its audit barrier rejects DNS and
TCP operations before any socket can connect. No package installation needed.
"""
import sys
import json
import runpy
import socket
from pathlib import Path

root = Path(__file__).resolve().parents[1]
rival = sys.argv[1]
mailbox = root / '.tmp' / ('p405-safety-' + rival + '.jsonl')
mailbox.parent.mkdir(exist_ok=True)
mailbox.write_text(json.dumps({'op': 'close'}) + '\n', encoding='utf-8')
sys.argv = [str(root / 'adapters' / 'rival_bridge.py'), rival, 'defaults', str(mailbox)]
runpy.run_path(sys.argv[0], run_name='__main__')
for operation in [lambda: socket.getaddrinfo('localhost', 1),
                  lambda: socket.socket().connect(('127.0.0.1', 1))]:
    try:
        operation()
    except RuntimeError as exc:
        assert 'Gauntlet Python network disabled' in str(exc), str(exc)
    else:
        raise AssertionError('Network audit barrier did not refuse operation')
print('PASS: ' + rival + ' imports offline; DNS and TCP rejected before networking')
