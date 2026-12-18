"""Per-user burst rate limiting (`docs/backend/API.md`'s "Rate limiting":
"Per-user, enforced by Billing" + `docs/backend/Backend.md`'s Billing module
row) — SEC-004.

This is deliberately **not** `billing.UsageGate` (BILLING-001). The usage
gate answers "has this user burned through their flat daily cap of
requests?" (a slow, day-scale question, backed by `UsageRecord` rows so it
survives process restarts). This module answers a different, faster
question: "is this user firing requests faster than a short window allows,
right now?" A user can be nowhere near their 50/day cap and still hammer
`/ai/*` in a tight loop; both gates are checked independently
(`ai_router.py`), and either one alone can produce the `429` `backend/
API.md`'s "Error codes" documents.

No canonical doc in this task's refs pins exact request-count/window
numbers (API.md's "Rate limiting" section only lists "requests/hour,
tokens/day, subscription tier" as *future* dimensions, not MVP ones) — the
constants below are this task's own scoped defaults, sized to stop a
tight retry/loop burst without tripping on normal interactive use (a human
clicking "generate" a few times in a row).

In-memory, per-process sliding window: sufficient for MVP's single-process
deployment (`limits.py`'s `RequestSizeLimitMiddleware` makes the same
in-process-state choice). A multi-process/horizontally-scaled deployment
would need a shared store (e.g. Redis, `Billing.md`'s own suggestion for the
usage counter) — out of scope until that's a real deployment shape.

SEC-007 reuses this same class for `/auth/login` and `/auth/register`, which
run before a user id exists -- `default_auth_rate_limiter` below keys its
window by client identity (a string, e.g. IP) instead of a user id (an int).
`user_id`'s type hint is widened to `int | str` for that reuse; the
parameter name is left as-is so the existing keyword-argument call sites
(`allow(user_id=1)` in `test_rate_limit.py`) keep working unchanged.
"""
from __future__ import annotations

import threading
import time
from abc import ABC, abstractmethod
from collections import defaultdict, deque
from collections.abc import Callable

# Burst window: at most this many requests per user within this many
# seconds. Independent of `billing.DAILY_LIMIT` (50/day) — a much shorter,
# tighter window aimed at catching bursts, not daily volume.
RATE_LIMIT_MAX_REQUESTS = 5
RATE_LIMIT_WINDOW_SECONDS = 10.0

# SEC-007: burst window for the unauthenticated /auth/login and
# /auth/register endpoints, keyed by client identity rather than user id.
# Tighter and longer than the AI burst window above -- these guard against
# password/account-enumeration brute-forcing, not against a chatty UI, so a
# lower ceiling over a longer window is the right shape.
AUTH_RATE_LIMIT_MAX_REQUESTS = 5
AUTH_RATE_LIMIT_WINDOW_SECONDS = 60.0


class RateLimiter(ABC):
    """Stable interface the AI Service depends on, mirroring `billing.
    UsageGate`'s shape so both gates are checked the same way at the call
    site."""

    @abstractmethod
    def allow(self, user_id: int | str) -> bool:
        """True if this request may proceed; False if the caller is
        bursting past the per-key limit. `user_id` is a user id (int) for
        authenticated call sites or a client identity (str) for
        unauthenticated ones (SEC-007)."""


class SlidingWindowRateLimiter(RateLimiter):
    """Tracks each key's request timestamps in a deque, evicting anything
    older than `window_seconds` before counting. Thread-safe (a single
    process can serve sync FastAPI routes from a thread pool).
    """

    def __init__(
        self,
        max_requests: int = RATE_LIMIT_MAX_REQUESTS,
        window_seconds: float = RATE_LIMIT_WINDOW_SECONDS,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._max_requests = max_requests
        self._window_seconds = window_seconds
        self._clock = clock
        self._lock = threading.Lock()
        self._requests: dict[int | str, deque[float]] = defaultdict(deque)

    def allow(self, user_id: int | str) -> bool:
        now = self._clock()
        cutoff = now - self._window_seconds
        with self._lock:
            window = self._requests[user_id]
            while window and window[0] <= cutoff:
                window.popleft()
            if len(window) >= self._max_requests:
                return False
            window.append(now)
            return True


# Shared singleton: `get_rate_limiter` (ai_router.py) always returns this
# same instance so request history actually accumulates across requests --
# unlike `get_usage_gate`, which can hand out a fresh `DailyCounterUsageGate`
# per call because that gate's state lives in Postgres, not in the instance.
default_rate_limiter = SlidingWindowRateLimiter()

# SEC-007: separate singleton (own instance, own constants) for the
# unauthenticated auth endpoints -- keeping it distinct from
# `default_rate_limiter` means a burst of AI requests from a logged-in user
# can never eat into their own login/register budget, and vice versa.
default_auth_rate_limiter = SlidingWindowRateLimiter(
    max_requests=AUTH_RATE_LIMIT_MAX_REQUESTS,
    window_seconds=AUTH_RATE_LIMIT_WINDOW_SECONDS,
)
