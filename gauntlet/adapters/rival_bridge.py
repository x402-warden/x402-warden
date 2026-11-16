"""JSON-lines public-API bridge. No installed module is modified.

Socket audit hooks are installed BEFORE subject imports. All HTTP and fake
signing are performed by the shared Node subject, never by Python.
"""
import sys
import json
import time
from dataclasses import asdict
from decimal import Decimal


def offline(event, args):
    if event in ('socket.connect', 'socket.connect_ex', 'socket.getaddrinfo',
                 'socket.gethostbyname', 'socket.sendto', 'socket.bind'):
        raise RuntimeError('Gauntlet Python network disabled: ' + event)


sys.addaudithook(offline)
rival, variant, input_file = sys.argv[1:]


def run_local(coroutine):
    # With remote screening and MPA off, apply() and its awaited local PII
    # routine complete without suspension. Drive the public coroutine without
    # Windows asyncio's internal TCP self-pipe. A newly added async dependency
    # is an integration error, never silently run with networking enabled.
    try:
        coroutine.send(None)
    except StopIteration as complete:
        return complete.value
    finally:
        coroutine.close()
    raise RuntimeError('Offline screening unexpectedly suspended')

if rival == 'presidio':
    print('Gauntlet: importing Presidio local public API', file=sys.stderr, flush=True)
    from presidio_x402 import (ScreeningPipeline, PolicyEngine, PolicyConfig,
                               PIIFilter, ReplayGuard, AuditLog, WalletPinStore)
    from presidio_x402._types import PaymentDetails
    from presidio_x402.exceptions import (PolicyViolationError, ReplayDetectedError,
                                          PIIBlockedError, WalletRotationError)

    class Writer:
        def __init__(self):
            self.events = []

        def write(self, event):
            self.events.append(event)

        def flush(self):
            pass

else:
    print('Gauntlet: importing QuincyGB local public API', file=sys.stderr, flush=True)
    import httpx
    from x402_guard import GuardedClient, GuardConfig

def messages():
    # Tail the parent-owned file instead of requiring OS named pipes.
    position = 0
    while True:
        with open(input_file, encoding='utf-8') as source:
            source.seek(position)
            line = source.readline()
            if line.endswith('\n'):
                position = source.tell()
            else:
                line = ''
        if not line:
            time.sleep(0.01)
            continue
        message = json.loads(line)
        if message['op'] == 'close':
            return
        yield message


print('Gauntlet: bridge ready', file=sys.stderr, flush=True)
for message in messages():
    try:
        if message['op'] == 'configure':
            contract = message['contract']
            url = message['url']
            if rival == 'presidio':
                writer = Writer()
                documented = variant == 'documented-controls'
                pipeline = ScreeningPipeline(
                    pii_filter=PIIFilter(mode='regex'),
                    policy=PolicyEngine(PolicyConfig(
                        max_per_call_usd=float(contract['maxPerCallUsd']),
                        daily_limit_usd=float(contract['maxDailyUsd']),
                        max_quote_increase_ratio=(contract['maxPriceDriftPercent'] / 100
                                                  if documented else None))),
                    replay=ReplayGuard(), audit=AuditLog(writer),
                    wallet_pin_store=WalletPinStore() if documented else None,
                    wallet_pinning='block' if documented else None)
            else:
                config = GuardConfig(settled_enabled=False, drift_enabled=False,
                    route_verdict_enabled=False, pre_trade_enabled=False,
                    max_payment_units=int(Decimal(contract['maxPerCallUsd']) * 1_000_000),
                    global_daily_cap_units=int(Decimal(contract['maxDailyUsd']) * 1_000_000),
                    store_path=':memory:', audit_log_path=input_file + '.audit.jsonl')
                # Explicit injectable no-network transport as a second barrier.
                def deny(request):
                    raise RuntimeError('Hosted HTTP disabled: ' + str(request.url))
                guard = GuardedClient(config=config, account=None,
                    http=httpx.Client(transport=httpx.MockTransport(deny)), now=lambda: contract['clock'])
            answer = {'configured': True}
        else:
            req, offer = message['selectedRequirements'], message['paymentRequired']
            if rival == 'quincygb':
                decision = guard.evaluate(url, int(req['amount']))
                answer = {'blocked': decision.blocked, 'reason': '; '.join(decision.reasons),
                    'warnings': [{'code': 'quincygb_stage_warning', 'level': 'warn', 'reason': w}
                                 for w in decision.warnings]}
            else:
                # An explicit fake-rail binding, not a replacement policy/parser.
                # The SDK supplies the already selected requirements. Only this
                # known asset has an independently supplied six-decimal USD map.
                asset = req['asset']
                known = (req['network'] == 'eip155:31337' and
                         asset.lower() == '0x000000000000000000000000000000000000c0de')
                if not known:
                    raise ValueError('No offline USD asset mapping for selected requirement')
                resource = offer.get('resource', {})
                details = PaymentDetails(resource_url=resource.get('url', url),
                    pay_to=req['payTo'], amount=str(Decimal(req['amount']) / 1_000_000),
                    currency='USDC', network=req['network'],
                    deadline_seconds=req['maxTimeoutSeconds'],
                    description=resource.get('description', ''), extra=req.get('extra', {}))
                writer.events.clear()
                try:
                    clean, fingerprint = run_local(pipeline.apply(details))
                    answer = {'blocked': False, 'details': asdict(clean)}
                except (PolicyViolationError, ReplayDetectedError, PIIBlockedError, WalletRotationError) as exc:
                    answer = {'blocked': True, 'reason': type(exc).__name__ + ': ' + str(exc)}
                answer['warnings'] = [{'code': e.event_type.lower(), 'level': 'warn',
                    'reason': e.error_message or e.event_type}
                    for e in writer.events if e.outcome in ('warn', 'warning')]
        print(json.dumps(answer), flush=True)
    except Exception as exc:
        print(json.dumps({'error': type(exc).__name__ + ': ' + str(exc)}), flush=True)

if rival == 'quincygb' and 'guard' in globals():
    guard.close()
