"""Bind server challenges to request URLs observed by the official HTTP layer."""
import threading
import weakref
import inspect
import re
from functools import wraps


class ObservedUrls:
    def __init__(self):
        self._urls = {}
        self._responses = {}
        self._lock = threading.RLock()

    def capture(self, ctx):
        obj, url = ctx.payment_required, ctx.request_url
        identity = id(obj)
        with self._lock:
            previous = self._urls.get(identity)
            if previous and previous[0]() is obj and previous[1] != url:
                raise ValueError("ambiguous observed URL")

            def forget(ref):
                with self._lock:
                    if self._urls.get(identity, (None,))[0] is ref:
                        self._urls.pop(identity, None)

            self._urls[identity] = (weakref.ref(obj, forget), url)

    def get(self, ctx):
        obj = ctx.payment_required
        with self._lock:
            ref, url = self._urls.get(id(obj), (lambda: None, None))
            return url if ref() is obj else None

    def capture_response(self, payload, status, body_bytes=None):
        identity = id(payload)
        with self._lock:
            def forget(ref):
                with self._lock:
                    if self._responses.get(identity, (None,))[0] is ref:
                        self._responses.pop(identity, None)
            data = {"status": status}
            if body_bytes is not None:
                data["bodyBytes"] = body_bytes
            self._responses[identity] = (weakref.ref(payload, forget), data)

    def response(self, payload):
        with self._lock:
            ref, data = self._responses.get(id(payload), (lambda: None, {}))
            return dict(data) if ref() is payload else {}


def capture_request_url(http_client, observed=None):
    observed = observed if observed is not None else ObservedUrls()
    http_client.on_payment_required(observed.capture)
    process = getattr(http_client, "process_payment_result", None)
    if callable(process):
        def capture(payload, get_header, status):
            length = get_header("content-length")
            size = int(length) if isinstance(length, str) and re.fullmatch(r"[0-9]+", length) and len(length) <= 16 else None
            if size is not None and size > 2**53 - 1:
                size = None
            observed.capture_response(payload, status, size)

        @wraps(process)
        def wrapped(payment_payload, get_header, status):
            capture(payment_payload, get_header, status)
            return process(payment_payload, get_header, status)

        @wraps(process)
        async def wrapped_async(payment_payload, get_header, status):
            capture(payment_payload, get_header, status)
            return await process(payment_payload, get_header, status)

        try:
            http_client.process_payment_result = wrapped_async if inspect.iscoroutinefunction(process) else wrapped
        except (AttributeError, TypeError):
            pass  # Read-only transport requires explicit response observations.
    return observed
