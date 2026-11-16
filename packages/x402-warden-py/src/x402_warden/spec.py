"""Canonical provider protocol helpers."""
from .policy import canonical, requirement_digest, result_payload, effective_requirements

def personal_hash(text):
    from eth_hash.auto import keccak
    payload = text.encode('utf-8')
    return keccak(b"\x19Ethereum Signed Message:\n" + str(len(payload)).encode('ascii') + payload)

from .policy import authorization_error
