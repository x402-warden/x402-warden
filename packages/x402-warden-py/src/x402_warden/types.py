"""Public structural typing; importing these definitions does not import the SDK."""
from __future__ import annotations
from typing import Any, Awaitable, Callable, ContextManager, Literal, Protocol, TypedDict, NotRequired

Tofu = Literal['settlement', 'allowed', 'off']
Outcome = Literal['debited', 'not_debited']

class Policy(TypedDict, total=False):
    maxPerCallUsd: str | int | float
    maxDailyUsd: str | int | float
    allowedNetworks: list[str]
    allowedAssets: dict[str, list[str]]
    payToPins: dict[str, str]
    expectedPriceUsd: dict[str, str | int | float]
    maxPriceDriftPercent: int | float
    maxPriceDriftMultiple: int | float
    maxAuthorizationSeconds: int
    authorizationClockSkewSeconds: int
    releaseUnresolvedAfterExpiry: bool
    tofu: Tofu
    sanctionedAddresses: list[str]

class ResolutionEvidence(TypedDict):
    source: Literal['operator', 'chain', 'facilitator']
    note: str
    transaction: NotRequired[str]
    resolvedBy: NotRequired[str]
    evidenceSource: NotRequired[str]
    observedAt: NotRequired[int]

class Resolution(ResolutionEvidence):
    outcome: Outcome
    at: int

class Reservation(TypedDict):
    key: str
    quoteId: str
    amount: str
    expiresAt: int
    status: Literal['reserved','spent','released','uncertain','unresolved']
    url: str
    payTo: str
    reservedAt: NotRequired[int]
    approvedTerms: NotRequired[dict[str,Any]]
    authorizationLimitSeconds: NotRequired[int]
    authorizationError: NotRequired[str]
    duplicateOf: NotRequired[str]
    legacyAuthorizationId: NotRequired[str]
    identityObserved: NotRequired[bool]
    intentId: NotRequired[str]
    cancelUnknown: NotRequired[bool]
    authorizationId: NotRequired[str]
    settlementId: NotRequired[str]
    upstreamError: NotRequired[dict[str, Any]]
    signatureState: NotRequired[Literal['unsigned','possible','signed']]
    releaseUnresolvedAfterExpiry: NotRequired[bool]
    tofu: NotRequired[Tofu]
    reason: NotRequired[str]
    resolution: NotRequired[Resolution]
    resolutions: NotRequired[list[Resolution]]

    observationKey: NotRequired[str]
    priceKey: NotRequired[str]

class State(TypedDict, total=False):
    schemaVersion: int
    day: str
    spentAtomic: str
    pendingAtomic: str
    unresolvedAtomic: str
    payToPins: dict[str,str]
    prices: dict[str,str]
    reservations: dict[str,Reservation]
    providerNonces: dict[str,int]

class Decision(TypedDict):
    decision: Literal['allow','block']
    reasons: list[str]

class Diagnostic(TypedDict):
    code: str
    outcome: Literal['warn','uncertain']
    message: str
    reservationKey: NotRequired[str]

class AuditChallenge(TypedDict):
    nonce: str
    now: int
    maxAgeSeconds: NotRequired[int]

class AuditResult(TypedDict):
    verdict: Literal['allow','caution','block']
    terms_digests: list[str]
    url: str
    issuedAt: int
    expiresAt: NotRequired[int]
    nonce: str

class Provider(Protocol):
    def audit(self, url: str, requirements: dict[str,Any], challenge: AuditChallenge) -> AuditResult | Awaitable[AuditResult]: ...

class Store(Protocol):
    def get(self) -> State: ...
    def set(self, state: State) -> None: ...
    def transaction(self) -> ContextManager[State]: ...
    def reserve(self, key: str, amount: str, ttl: int, *, reservation: dict[str,Any], check: Callable[[State],Decision], commit: Callable[[State],None] | None = None, now: int | Callable[[],int] | None = None) -> Decision: ...

class Options(TypedDict, total=False):
    url_binding: Literal["origin", "path", "exact"]
    provider: Provider
    store: Store
    on_provider_error: Literal['block','allow']
    request_url: Any
    observed_urls: Any
    require_observed_url: bool
    provider_max_age_seconds: int
    now: Callable[[],int]
    on_diagnostic: Callable[[Diagnostic],None]
    settlement_evidence: Any

class CreationContext(Protocol):
    payment_required: Any
    selected_requirements: Any

class ResponseContext(Protocol):
    requirements: Any
    payment_payload: Any
    settle_response: Any
