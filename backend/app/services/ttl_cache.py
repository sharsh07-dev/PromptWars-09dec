import time
from collections.abc import Callable
from typing import Any


class TTLCache:
    """Bounded in-memory time-to-live cache with stale-entry pruning."""

    def __init__(
        self,
        max_entries: int = 256,
        default_stale_sec: float = 600.0,
        clock: Callable[[], float] | None = None,
    ) -> None:
        self._store: dict[str, tuple[float, Any]] = {}
        self._max_entries = max(1, max_entries)
        self._default_stale_sec = default_stale_sec
        self._clock = clock or time.monotonic

    def clear(self) -> None:
        """Remove all cached entries."""
        self._store.clear()

    def get(self, key: str, ttl_sec: float) -> Any | None:
        """Return cached value if present and within ttl_sec, otherwise None."""
        entry = self._store.get(key)
        if not entry:
            return None
        ts, val = entry
        if (self._clock() - ts) > ttl_sec:
            self._store.pop(key, None)
            return None
        return val

    def set(self, key: str, value: Any) -> Any:
        """Insert or update a cached entry while enforcing bounded capacity."""
        now = self._clock()
        if key not in self._store and len(self._store) >= self._max_entries:
            expired = [k for k, (ts, _) in self._store.items() if (now - ts) > self._default_stale_sec]
            for k in expired:
                self._store.pop(k, None)
            while len(self._store) >= self._max_entries:
                self._store.pop(next(iter(self._store)))
        self._store[key] = (now, value)
        return value
