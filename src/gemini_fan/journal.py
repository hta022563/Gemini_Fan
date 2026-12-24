"""Thread-safe JSONL activity journal for Gemini Fan."""

from __future__ import annotations

import json
import logging
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

_logger = logging.getLogger("gemini_fan.journal")


class ActivityJournal:
    """Persists one JSON record per MCP tool invocation."""

    def __init__(self, path: Path) -> None:
        self._path = path
        self._lock = threading.Lock()

    @property
    def path(self) -> Path:
        return self._path

    def write(
        self,
        action: str,
        target: str,
        elapsed_ms: float,
        outcome: str,
        meta: Any = None,
    ) -> None:
        entry: dict[str, Any] = {
            "ts": datetime.now(timezone.utc).isoformat(),
            "action": action,
            "target": target,
            "elapsed_ms": round(elapsed_ms, 2),
            "outcome": outcome,
        }
        if meta not in (None, ""):
            entry["meta"] = meta

        try:
            line = json.dumps(entry, ensure_ascii=False) + "\n"
            with self._lock:
                self._path.parent.mkdir(parents=True, exist_ok=True)
                with self._path.open("a", encoding="utf-8") as fh:
                    fh.write(line)
        except OSError as exc:
            _logger.warning("Could not write activity journal: %s", exc)

    def recent(self, limit: int = 120) -> list[dict[str, Any]]:
        if not self._path.is_file():
            return []
        records: list[dict[str, Any]] = []
        try:
            with self._lock:
                lines = self._path.read_text(encoding="utf-8", errors="replace").splitlines()
            for raw in reversed(lines[-limit:]):
                raw = raw.strip()
                if not raw:
                    continue
                try:
                    records.append(json.loads(raw))
                except json.JSONDecodeError:
                    continue
        except OSError:
            return []
        return records

    def clear(self) -> None:
        with self._lock:
            if self._path.is_file():
                self._path.write_text("", encoding="utf-8")
