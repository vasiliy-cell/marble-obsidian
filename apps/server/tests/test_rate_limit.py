from marble_server.rate_limit import SlidingWindowRateLimiter


class _FakeClock:
    def __init__(self, start: float = 0.0):
        self._now = start

    def __call__(self) -> float:
        return self._now

    def advance(self, seconds: float) -> None:
        self._now += seconds


def test_allows_requests_up_to_the_limit():
    limiter = SlidingWindowRateLimiter(max_requests=3, window_seconds=10.0, clock=_FakeClock())

    results = [limiter.allow(user_id=1) for _ in range(3)]

    assert results == [True, True, True]


def test_rejects_bursts_beyond_the_limit():
    limiter = SlidingWindowRateLimiter(max_requests=3, window_seconds=10.0, clock=_FakeClock())
    for _ in range(3):
        assert limiter.allow(user_id=1) is True

    assert limiter.allow(user_id=1) is False


def test_old_requests_fall_out_of_the_window_and_free_up_capacity():
    clock = _FakeClock()
    limiter = SlidingWindowRateLimiter(max_requests=2, window_seconds=10.0, clock=clock)
    assert limiter.allow(user_id=1) is True
    assert limiter.allow(user_id=1) is True
    assert limiter.allow(user_id=1) is False

    clock.advance(10.1)

    assert limiter.allow(user_id=1) is True


def test_each_user_is_tracked_independently():
    limiter = SlidingWindowRateLimiter(max_requests=1, window_seconds=10.0, clock=_FakeClock())

    assert limiter.allow(user_id=1) is True
    assert limiter.allow(user_id=2) is True
    assert limiter.allow(user_id=1) is False
    assert limiter.allow(user_id=2) is False
