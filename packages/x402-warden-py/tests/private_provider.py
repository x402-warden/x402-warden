"""Signed provider audits. EIP-191 verification is lazily loaded, never trusted
from server-provided keys. Install the crypto extra for verification support or
inject an audited recover_signer(message, signature) implementation.
"""
import json
import re
import time
from urllib.parse import urlencode
from urllib.request import Request, build_opener, HTTPRedirectHandler
from urllib.error import HTTPError
import uuid

from x402_warden.guard import ProviderValidationError, audit_expiry
from x402_warden.policy import EVM, address, requirement_digest, result_payload


from x402_warden.provider import ProviderError


class _NoRedirects(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


class SignedAuditProvider:
    def __init__(self, base_url, signers, *, api_key=None, timeout=10, recover_signer=None, max_age_seconds=None):
        if not signers or not all(isinstance(s, str) and EVM.fullmatch(s) for s in signers):
            raise ValueError("explicit EVM signer pins required")
        if api_key is not None and not re.fullmatch(r"pk_[0-9a-f]{64}", api_key):
            raise ValueError("invalid provider api_key")
        self.base_url, self.signers = base_url.rstrip("/"), {address(s) for s in signers}
        self.api_key, self.timeout = api_key, timeout
        self.recover_signer, self.max_age_seconds = recover_signer, max_age_seconds

    def audit(self, url, requirements, challenge=None):
        challenge = challenge or {"nonce": str(uuid.uuid4()), "now": int(time.time()), "maxAgeSeconds": self.max_age_seconds}
        query = urlencode({"url": url, "nonce": challenge["nonce"], "terms_digest": requirement_digest(requirements)})
        headers = {"Authorization": "Bearer " + self.api_key} if self.api_key else {}
        request = Request(self.base_url + "/v1/x402-audit?" + query, headers=headers)
        try:
            with build_opener(_NoRedirects()).open(request, timeout=self.timeout) as response:
                body = response.read(2_000_001)
        except HTTPError as error:
            raise ProviderError(f"provider HTTP {error.code}") from error
        try:
            if len(body) > 2_000_000:
                raise ValueError("provider response too large")
            result = json.loads(body)
            if self.recover_signer is None:
                from eth_keys import keys
                from eth_hash.auto import keccak
                message = result_payload(result).encode("utf-8")
                digest = keccak(b"\x19Ethereum Signed Message:\n" + str(len(message)).encode("ascii") + message)
                signature = bytes.fromhex(result["signature"].removeprefix("0x"))
                if len(signature) != 65:
                    raise ValueError("invalid signature length")
                recovery = signature[64] - 27 if signature[64] >= 27 else signature[64]
                signer = keys.Signature(signature[:64] + bytes([recovery])).recover_public_key_from_msg_hash(digest).to_address()
            else:
                signer = self.recover_signer(result_payload(result), result["signature"])
            if address(signer) not in self.signers:
                raise ValueError("untrusted signer")
            audit_expiry(result, challenge, url, requirements)
            return result
        except ProviderValidationError:
            raise
        except Exception as error:
            raise ProviderValidationError("provider_error") from error
